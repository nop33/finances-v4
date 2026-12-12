import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  billNetCents,
  billShareOf,
  buildLedger,
  categoryId,
  cents,
  expectedChargeCents,
  groupTotals,
  isSharedBill,
  ledgerHash,
  needsAttention,
  yearMonth,
  type Decision,
  type LedgerLine,
  type Reason,
  type Suggestion,
  type SuggestionVerdict,
  type Verdict
} from '../domain/index.js';
import { ingestFiles, type FxPort, type IngestFileResult } from '../ingest/index.js';
import { combinedReport, listAggregates, putAggregate } from '../services/aggregate.js';
import { close, preflight, reopen } from '../services/close.js';
import { expencesRowForMonth, resolveStoredMonth } from '../services/resolve.js';
import {
  cancelBill,
  createBill,
  endBill,
  listBillsForUi,
  newBillVersion,
  undoCancelBill,
  updateBillAmountFromMonth,
  utcToday as billsToday,
  type BillListRow
} from '../services/bills.js';
import {
  ackBill,
  addManual,
  convertPaidToGift,
  decide,
  evenSplit,
  linkPayback,
  listPaybackCandidates,
  progress,
  queue,
  undo,
  unlinkPayback,
  unlinkSelfTransfer,
  type Card
} from '../services/review.js';
import { exportAgentSnapshot } from '../snapshot/export.js';
import {
  SCHEMA_VERSION,
  createUserLeaf,
  getLatestMonthClose,
  getMonth,
  getRawTransaction,
  listCategories,
  listMonths,
  listRawTransactions,
  putMirrorAck,
  putSnapshotAck,
  runInTransaction,
  toFixedBills,
  updateCategoryTiers,
  type Db,
  type RawTransaction,
  type StoredCategory,
  type StoredFixedBill
} from '../store/index.js';
import { buildInfo } from './build.js';
import { HttpError, sendError } from './errors.js';
import { tryServeUi } from './static.js';
import {
  parseAckBody,
  parseAggregateBody,
  parseBillVersionBody,
  parseCancelBillBody,
  parseCreateBillBody,
  parseEndBillBody,
  parseUpdateBillFromMonthBody,
  parseCloseBody,
  parseCreateCategoryBody,
  parseDecisionBatch,
  parseUpdateCategoryTiersBody,
  parseGiftBody,
  parseIngestBody,
  parseManualEntryBody,
  parseMirrorAckBody,
  parsePaybackLinkBody,
  parseReopenBody,
  parseSnapshotAckBody,
  parseUiDecision,
  parseUndoBody,
  parseUnlinkBody,
  type ParsedBillWrite,
  type ParsedDecision,
  type ParsedVerdict
} from './schemas.js';

export const APP_VERSION = '0.1.0';
export { SCHEMA_VERSION };
export const MIN_AGENT_TOKEN_LENGTH = 32;
const MAX_BODY_BYTES = 20 * 1024 * 1024;

export type HttpServerOpts = {
  db: Db;
  token: string;
  host: string;
  port: number;
  fx: FxPort;
  snapshotDir?: string;
};

export function requireAgentToken(token: string | undefined): string {
  if (!token || token.length < MIN_AGENT_TOKEN_LENGTH) {
    throw new Error('AGENT_TOKEN is required and must be at least 32 characters');
  }
  return token;
}

function tokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1];
}

function authorize(req: IncomingMessage, expected: string): void {
  const provided = bearerToken(req);
  if (!provided || !tokenEquals(provided, expected)) {
    throw new HttpError(401, 'unauthorized', 'unauthorized');
  }
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function sendCsv(res: ServerResponse, csv: string, ledgerHashValue: string): void {
  const payload = csv.endsWith('\n') ? csv : `${csv}\n`;
  res.writeHead(200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'ledger-hash': ledgerHashValue
  });
  res.end(payload);
}

function csvCell(value: string | number | boolean | null): string {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

function money(amount: number, currency: string): { amount_cents: number; currency: string } {
  return { amount_cents: amount, currency };
}

function categoryJson(row: StoredCategory) {
  return {
    id: row.id,
    group: row.group,
    leaf: row.leaf,
    tier: row.tier,
    kind: row.kind ?? 'expense',
    active: row.active,
    sheet_column: row.sheetColumn,
    user_created: Boolean(row.userCreated)
  };
}

function verdictJson(verdict: Verdict | SuggestionVerdict): unknown {
  if (verdict.type === 'none') return { type: 'none' };
  if (verdict.type === 'category') return { type: 'category', category: verdict.category };
  if (verdict.type === 'exclude') return { type: 'exclude', reason: verdict.reason };
  return {
    type: 'split',
    parts: verdict.parts.map((part) => ({
      category: part.category,
      ...money(part.amount, 'CHF')
    }))
  };
}

function reasonJson(reason: Reason): unknown {
  switch (reason.t) {
    case 'memory':
      return 'exclude' in reason
        ? {
            t: 'memory',
            merchant_key: reason.merchantKey,
            uses: reason.uses,
            exclude: reason.exclude
          }
        : {
            t: 'memory',
            merchant_key: reason.merchantKey,
            uses: reason.uses,
            category: reason.category
          };
    case 'rule':
      return { t: 'rule', pattern: reason.pattern, category: reason.category };
    case 'exclude_rule':
      return { t: 'exclude_rule', label: reason.label };
    case 'own_account':
      return { t: 'own_account', payee: reason.payee };
    case 'self_transfer_pair':
      return {
        t: 'self_transfer_pair',
        counterpart_id: reason.counterpartId,
        source: reason.source,
        date: reason.date,
        ...money(reason.amount, 'CHF')
      };
    case 'fixed_bill':
      return {
        t: 'fixed_bill',
        bill_id: reason.billId,
        ...money(reason.expected, 'CHF'),
        ...(reason.paidLate && reason.coversMonth
          ? { covers_month: reason.coversMonth, paid_late: true }
          : {})
      };
    case 'splitwise_link':
      return { t: 'splitwise_link', tx_id: reason.txId };
    case 'none':
      return { t: 'none' };
  }
}

function suggestionJson(suggestion: Suggestion): unknown {
  return {
    verdict: verdictJson(suggestion.verdict),
    confidence: suggestion.confidence,
    reasons: suggestion.reasons.map(reasonJson),
    flags: suggestion.flags
  };
}

function txJson(tx: RawTransaction): unknown {
  return {
    id: tx.id,
    source: tx.source,
    account: tx.account,
    booked_on: tx.bookedOn,
    merchant_raw: tx.merchantRaw,
    merchant_key: tx.merchantKey,
    merchant_key_version: tx.merchantKeyVersion,
    description: tx.description ?? null,
    original: money(tx.original.amount, tx.original.currency),
    chf: {
      ...money(tx.chf.amount, 'CHF'),
      fx: tx.chf.fx,
      status: tx.chf.status
    },
    kind_hint: tx.kindHint ?? null,
    pending: tx.pending,
    entered_by: tx.enteredBy,
    batch_id: tx.batchId
  };
}

function decisionJson(decision: Decision): unknown {
  return {
    tx_id: decision.txId,
    verdict: verdictJson(decision.verdict),
    note: decision.note ?? null,
    remember_merchant: decision.rememberMerchant,
    decided_at: decision.decidedAt,
    decided_by: decision.decidedBy,
    rev: decision.rev
  };
}

function cardJson(card: Card): unknown {
  if (card.kind === 'fixed_flag') {
    return {
      kind: 'fixed_flag',
      month: card.month,
      bill_id: card.billId,
      flag_kind: card.flagKind,
      category: card.category ?? null,
      label: card.label ?? null,
      matched_amount_cents: card.matchedAmountCents ?? null,
      needs_attention: needsAttention(card),
      ack: card.ack
        ? {
            month: card.ack.month,
            bill_id: card.ack.billId,
            kind: card.ack.kind,
            decided_at: card.ack.decidedAt ?? null
          }
        : null
    };
  }
  return {
    kind: 'tx',
    tx: txJson(card.tx),
    suggestion: suggestionJson(card.suggestion),
    decision: card.decision ? decisionJson(card.decision) : null,
    needs_attention: needsAttention(card),
    explanation: card.explanation,
    payback: card.payback
      ? {
          role: card.payback.role,
          status: card.payback.status,
          owed_cents: card.payback.owed,
          linked_cents: card.payback.linked,
          overdue: card.payback.overdue,
          links: card.payback.links.map((link) => ({
            id: link.id,
            repayment_tx_id: link.repaymentTxId,
            outflow_tx_id: link.outflowTxId,
            outflow_part: link.outflowPart,
            amount_cents: link.amount
          }))
        }
      : null,
    self_transfer: card.selfTransfer
      ? {
          linked: card.selfTransfer.linked,
          counterpart: {
            id: card.selfTransfer.counterpart.id,
            source: card.selfTransfer.counterpart.source,
            account: card.selfTransfer.counterpart.account,
            booked_on: card.selfTransfer.counterpart.bookedOn,
            merchant_raw: card.selfTransfer.counterpart.merchantRaw,
            amount_cents: card.selfTransfer.counterpart.amount
          }
        }
      : null,
    bill_share: card.billShare
      ? {
          share_cents: card.billShare.shareCents,
          charge_cents: card.billShare.chargeCents,
          bill_label: card.billShare.billLabel
        }
      : null
  };
}

function shareJson(row: StoredFixedBill): { numerator: number; denominator: number } | null {
  if (row.shareNumerator !== 1 || row.shareDenominator !== 1) {
    return { numerator: row.shareNumerator, denominator: row.shareDenominator };
  }
  return row.shareOf ? { numerator: 1, denominator: 1 } : null;
}

function billJson(
  row: StoredFixedBill,
  extra?: { status?: BillListRow['status']; versions?: StoredFixedBill[] }
): Record<string, unknown> {
  const domain = toFixedBills([row])[0]!;
  const share = shareJson(row);
  return {
    bill_id: row.billId,
    version: row.version,
    effective_from: row.effectiveFrom,
    amount_cents: row.amount,
    charge_cents: expectedChargeCents(domain),
    paid_back_cents: row.paidBackCents,
    net_cents: billNetCents(domain),
    category: row.category,
    label: row.label,
    period_months: row.periodMonths,
    renewal_month: row.renewalMonth ?? null,
    next_renewal: row.nextRenewal ?? null,
    group: row.group,
    merchant_patterns: row.merchantPatterns,
    cover_any_amount: row.coverAnyAmount,
    share_of: share,
    shared: isSharedBill(domain),
    share_numerator: billShareOf(domain).numerator,
    share_denominator: billShareOf(domain).denominator,
    cancelled_on: row.cancelledOn ?? null,
    ends_on: row.endsOn ?? null,
    ended: row.ended,
    ...(extra?.status ? { status: extra.status } : {}),
    ...(extra?.versions ? { versions: extra.versions.map((ver) => billJson(ver)) } : {})
  };
}

function writeFromParsed(parsed: ParsedBillWrite): Partial<Parameters<typeof createBill>[1]> {
  const write: Partial<Parameters<typeof createBill>[1]> = {};
  if (parsed.billId) write.billId = parsed.billId;
  if (parsed.effectiveFrom) write.effectiveFrom = parsed.effectiveFrom;
  if (parsed.amount !== undefined) write.amount = parsed.amount;
  if (parsed.category) write.category = parsed.category;
  if (parsed.label) write.label = parsed.label;
  if (parsed.periodMonths !== undefined) write.periodMonths = parsed.periodMonths;
  if (parsed.renewalMonth !== undefined) write.renewalMonth = parsed.renewalMonth;
  if (parsed.nextRenewal !== undefined) write.nextRenewal = parsed.nextRenewal;
  if (parsed.group) write.group = parsed.group;
  if (parsed.merchantPatterns) write.merchantPatterns = parsed.merchantPatterns;
  if (parsed.coverAnyAmount !== undefined) write.coverAnyAmount = parsed.coverAnyAmount;
  if (parsed.shareOf !== undefined) write.shareOf = parsed.shareOf;
  if (parsed.paidBackCents !== undefined) write.paidBackCents = parsed.paidBackCents;
  if (parsed.cancelledOn !== undefined) write.cancelledOn = parsed.cancelledOn;
  if (parsed.endsOn !== undefined) write.endsOn = parsed.endsOn;
  if (parsed.ended !== undefined) write.ended = parsed.ended;
  return write;
}

function billsPayload(db: Db) {
  const today = billsToday();
  const rows = listBillsForUi(db, today);
  const totals = groupTotals(
    toFixedBills(rows.map((row) => row.current)),
    today
  );
  return {
    as_of: today,
    totals: {
      bills_cents: totals.bills,
      apps_cents: totals.apps,
      commitments_cents: totals.commitments,
      total_cents: totals.total
    },
    bills: rows.map((row) => billJson(row.current, { status: row.status, versions: row.versions }))
  };
}

function ledgerLineJson(line: LedgerLine): unknown {
  return {
    line_id: line.lineId,
    month: line.month,
    date: line.date,
    source: line.source,
    merchant: line.merchant,
    category: line.category,
    ...money(line.amount, 'CHF'),
    tx_id: line.txId,
    reviewed: line.reviewed,
    splitwise_adjustment: line.splitwiseAdjustment
  };
}

function ledgerCsv(lines: readonly LedgerLine[]): string {
  const header = [
    'line_id',
    'month',
    'date',
    'source',
    'merchant',
    'category',
    'amount_cents',
    'currency',
    'tx_id',
    'reviewed',
    'splitwise_adjustment'
  ].join(',');
  const rows = lines.map((line) =>
    [
      csvCell(line.lineId),
      csvCell(line.month),
      csvCell(line.date),
      csvCell(line.source),
      csvCell(line.merchant),
      csvCell(line.category),
      csvCell(line.amount),
      csvCell('CHF'),
      csvCell(line.txId),
      csvCell(line.reviewed),
      csvCell(line.splitwiseAdjustment)
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

function ingestResultJson(result: IngestFileResult): unknown {
  if (result.status === 'duplicate_batch') {
    return { file_name: result.fileName, status: result.status, sha256: result.sha256 };
  }
  if (result.status === 'rejected') {
    return {
      file_name: result.fileName,
      status: result.status,
      error: result.error
    };
  }
  return {
    file_name: result.fileName,
    status: result.status,
    sha256: result.sha256,
    batch_id: result.batchId,
    new: result.new,
    unchanged: result.unchanged,
    updated: result.updated,
    rejected_closed_month: result.rejected_closed_month,
    disappeared: result.disappeared,
    skipped_before_history: result.skipped_before_history
  };
}

function knownMonths(db: Db): string[] {
  const found = new Set<string>();
  for (const month of listMonths(db)) found.add(month.ym);
  for (const tx of listRawTransactions(db)) found.add(tx.bookedOn.slice(0, 7));
  return [...found].sort();
}

function toVerdict(db: Db, txIdValue: string, parsed: ParsedVerdict): Verdict {
  if (parsed.type === 'category') {
    return { type: 'category', category: categoryId(parsed.category) };
  }
  if (parsed.type === 'exclude') return parsed;
  if ('even' in parsed) {
    const tx = getRawTransaction(db, txIdValue);
    if (!tx) throw new HttpError(404, 'not_found', `raw_transaction not found: ${txIdValue}`);
    return evenSplit(tx.chf.amount, parsed.even.a, parsed.even.b, parsed.even.n ?? 2);
  }
  return {
    type: 'split',
    parts: parsed.parts.map((part) => ({
      category: categoryId(part.category),
      amount: cents(part.amount)
    }))
  };
}

function decideOpts(item: ParsedDecision, by: 'ui' | 'agent') {
  return {
    by,
    expectedRev: item.expectedRev,
    ...(item.remember !== undefined ? { remember: item.remember } : {}),
    ...(item.note !== undefined ? { note: item.note } : {})
  };
}

function applyDecision(db: Db, item: ParsedDecision, by: 'ui' | 'agent'): Decision {
  return decide(db, item.txId, toVerdict(db, item.txId, item.verdict), decideOpts(item, by));
}

function pathnameOf(req: IncomingMessage): { pathname: string; url: URL } {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
  return { pathname: url.pathname, url };
}

function isAgentPath(pathname: string): boolean {
  return pathname === '/agent/v1' || pathname.startsWith('/agent/v1/');
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(new HttpError(413, 'payload_too_large', 'payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const text = await readBody(req);
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json', 'invalid json');
  }
}

type Route = {
  method: string;
  pattern: RegExp;
  handle: (ctx: {
    req: IncomingMessage;
    res: ServerResponse;
    url: URL;
    params: string[];
    opts: HttpServerOpts;
  }) => Promise<void>;
};

const YM = '(\\d{4}-\\d{2})';
const TX = '([^/]+)';

const ROUTES: Route[] = [
  {
    method: 'GET',
    pattern: /^\/healthz$/,
    async handle({ res }) {
      sendJson(res, 200, { ok: true });
    }
  },
  {
    method: 'GET',
    pattern: /^\/version$/,
    async handle({ res }) {
      sendJson(res, 200, buildInfo());
    }
  },
  {
    method: 'GET',
    pattern: /^\/agent\/v1\/status$/,
    async handle({ res, url, opts }) {
      const monthParam = url.searchParams.get('month');
      if (!monthParam) throw new HttpError(400, 'invalid_request', 'month is required');
      const ym = yearMonth(monthParam);
      const month = getMonth(opts.db, ym);
      const prog = progress(opts.db, ym);
      const pf = preflight(opts.db, ym);
      const latest = getLatestMonthClose(opts.db, ym);
      sendJson(res, 200, {
        app_version: APP_VERSION,
        schema_version: SCHEMA_VERSION,
        month: ym,
        state: month?.state ?? 'open',
        kind: month?.kind ?? null,
        current_version: month?.currentVersion ?? 0,
        counts: {
          cards: prog.total,
          decided: prog.decided,
          undecided: prog.total - prog.decided,
          needs_attention: prog.needs_attention,
          blockers: pf.blockers.length
        },
        last_close:
          month?.state === 'closed' && latest
            ? { version: latest.version, ledger_hash: latest.ledgerHash }
            : null
      });
    }
  },
  {
    method: 'POST',
    pattern: /^\/agent\/v1\/ingest$/,
    async handle({ req, res, opts }) {
      const files = parseIngestBody(await readJson(req));
      const prepared = files.map((file) => {
        const computed = sha256Hex(file.bytes);
        if (file.sha256.toLowerCase() !== computed) {
          throw new HttpError(400, 'sha256_mismatch', 'sha256 mismatch', {
            name: file.name,
            provided: file.sha256.toLowerCase(),
            computed
          });
        }
        return {
          name: file.name,
          bytes: file.bytes,
          ...(file.me ? { me: file.me } : {})
        };
      });
      const results = await ingestFiles(opts.db, prepared, opts.fx);
      sendJson(res, 200, { files: results.map(ingestResultJson) });
    }
  },
  {
    method: 'POST',
    pattern: /^\/agent\/v1\/manual-entries$/,
    async handle({ req, res, opts }) {
      const input = parseManualEntryBody(await readJson(req));
      const tx = await addManual(opts.db, input, opts.fx, 'agent');
      sendJson(res, 200, { transaction: txJson(tx) });
    }
  },
  {
    method: 'POST',
    pattern: /^\/agent\/v1\/decisions$/,
    async handle({ req, res, opts }) {
      const items = parseDecisionBatch(await readJson(req));
      const decisions = runInTransaction(opts.db, () =>
        items.map((item) => applyDecision(opts.db, item, 'agent'))
      );
      sendJson(res, 200, { decisions: decisions.map(decisionJson) });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/agent/v1/months/${YM}/preflight$`),
    async handle({ res, params, opts }) {
      const ym = yearMonth(params[0]!);
      const pf = preflight(opts.db, ym);
      sendJson(res, 200, {
        blockers: pf.blockers.map((blocker) => {
          if (blocker.kind === 'no_coverage') {
            return { kind: blocker.kind, source: blocker.source, account: blocker.account };
          }
          if (blocker.kind === 'fixed_flag') {
            return { kind: blocker.kind, bill_id: blocker.billId, flag_kind: blocker.flagKind };
          }
          return { kind: blocker.kind, tx_id: blocker.txId };
        }),
        warnings: pf.warnings
      });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/agent/v1/months/${YM}/queue$`),
    async handle({ res, url, params, opts }) {
      const ym = yearMonth(params[0]!);
      const mode = url.searchParams.get('mode') ?? 'full';
      if (mode !== 'full' && mode !== 'open') {
        throw new HttpError(400, 'invalid_request', 'mode must be full or open');
      }
      sendJson(res, 200, { cards: queue(opts.db, ym, mode).map(cardJson) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/agent/v1/months/${YM}/close$`),
    async handle({ req, res, params, opts }) {
      const ym = yearMonth(params[0]!);
      const body = parseCloseBody(await readJson(req));
      const result = await close(
        opts.db,
        ym,
        body.expectVersion !== undefined ? { expectVersion: body.expectVersion } : undefined
      );
      sendJson(res, 200, {
        status: result.status,
        version: result.version,
        ledger_hash: result.ledgerHash
      });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/agent/v1/months/${YM}/reopen$`),
    async handle({ req, res, params, opts }) {
      const ym = yearMonth(params[0]!);
      const body = parseReopenBody(await readJson(req));
      reopen(opts.db, ym, body.reason);
      sendJson(res, 200, { ok: true });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/agent/v1/months/${YM}/ledger$`),
    async handle({ res, url, params, opts }) {
      const ym = yearMonth(params[0]!);
      const format = url.searchParams.get('format') ?? 'json';
      if (format !== 'json' && format !== 'csv') {
        throw new HttpError(400, 'invalid_request', 'format must be json or csv');
      }
      const lines = buildLedger(resolveStoredMonth(opts.db, ym));
      const hash = await ledgerHash({ lines });
      if (format === 'csv') {
        sendCsv(res, ledgerCsv(lines), hash);
        return;
      }
      sendJson(res, 200, {
        ledger_hash: hash,
        lines: lines.map(ledgerLineJson)
      });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/agent/v1/months/${YM}/mirror$`),
    async handle({ res, params, opts }) {
      const ym = yearMonth(params[0]!);
      const view = resolveStoredMonth(opts.db, ym);
      const lines = buildLedger(view);
      const hash = await ledgerHash({ lines });
      const exp = expencesRowForMonth(opts.db, ym);
      const ledgerRows: Record<string, unknown> = {};
      for (const line of lines) ledgerRows[line.lineId] = ledgerLineJson(line);
      sendJson(res, 200, {
        hash,
        ledger_rows: ledgerRows,
        expences_row: exp.cells,
        unmapped: exp.unmapped.map((row) => ({
          category: row.category,
          ...money(row.amount, 'CHF')
        }))
      });
    }
  },
  {
    method: 'PUT',
    pattern: new RegExp(`^/agent/v1/months/${YM}/mirror-ack$`),
    async handle({ req, res, params, opts }) {
      const ym = yearMonth(params[0]!);
      const body = parseMirrorAckBody(await readJson(req));
      const result = putMirrorAck(opts.db, ym, body.version, body.hash);
      sendJson(res, 200, {
        status: result.noop ? 'noop' : 'acked',
        version: result.ack.version,
        hash: result.ack.hash
      });
    }
  },
  {
    method: 'GET',
    pattern: /^\/agent\/v1\/snapshot$/,
    async handle({ res, opts }) {
      const dir = opts.snapshotDir ?? join(tmpdir(), 'finances-snapshots');
      const snap = await exportAgentSnapshot(opts.db, dir);
      res.writeHead(200, {
        'content-type': 'application/vnd.sqlite3',
        'content-length': snap.size,
        'x-snapshot-sha256': snap.sha256,
        'content-disposition': 'attachment; filename="finances.sqlite"'
      });
      try {
        await pipeline(createReadStream(snap.path), res);
      } finally {
        if (existsSync(snap.path)) unlinkSync(snap.path);
      }
    }
  },
  {
    method: 'PUT',
    pattern: /^\/agent\/v1\/snapshot\/ack$/,
    async handle({ req, res, opts }) {
      const body = parseSnapshotAckBody(await readJson(req));
      const result = putSnapshotAck(opts.db, body.sha256, body.driveRef);
      sendJson(res, 200, {
        status: result.noop ? 'noop' : 'acked',
        sha256: result.ack.sha256,
        drive_ref: result.ack.driveRef
      });
    }
  },
  {
    method: 'GET',
    pattern: /^\/agent\/v1\/categories$/,
    async handle({ res, opts }) {
      sendJson(res, 200, { categories: listCategories(opts.db).map(categoryJson) });
    }
  },
  {
    method: 'POST',
    pattern: /^\/agent\/v1\/categories$/,
    async handle({ req, res, opts }) {
      const body = parseCreateCategoryBody(await readJson(req));
      const category = createUserLeaf(opts.db, body);
      sendJson(res, 200, { category: categoryJson(category) });
    }
  },
  {
    method: 'PATCH',
    pattern: /^\/agent\/v1\/categories\/tiers$/,
    async handle({ req, res, opts }) {
      const body = parseUpdateCategoryTiersBody(await readJson(req));
      const categories = updateCategoryTiers(opts.db, body.tiers);
      sendJson(res, 200, {
        updated: Object.keys(body.tiers).length,
        categories: categories.map(categoryJson)
      });
    }
  },
  {
    method: 'PUT',
    pattern: new RegExp(`^/agent/v1/aggregate/${YM}$`),
    async handle({ req, res, params, opts }) {
      const ym = yearMonth(params[0]!);
      const body = parseAggregateBody(await readJson(req));
      const result = putAggregate(opts.db, ym, body);
      sendJson(res, 200, {
        status: result.status,
        ym: result.ym,
        total_cents: result.total_cents,
        updated_at: result.updated_at,
        note: result.note,
        categories: result.categories,
        unmapped: result.unmapped
      });
    }
  },
  {
    method: 'GET',
    pattern: /^\/agent\/v1\/aggregate$/,
    async handle({ res, opts }) {
      sendJson(res, 200, {
        months: listAggregates(opts.db).map((row) => ({
          ym: row.ym,
          total_cents: row.total_cents,
          updated_at: row.updated_at,
          note: row.note,
          categories: row.categories,
          unmapped: row.unmapped
        }))
      });
    }
  },
  {
    method: 'GET',
    pattern: /^\/agent\/v1\/report$/,
    async handle({ res, url, opts }) {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!from || !to) throw new HttpError(400, 'invalid_request', 'from and to are required');
      sendJson(res, 200, combinedReport(opts.db, from, to));
    }
  },
  {
    method: 'GET',
    pattern: /^\/ui\/v1\/months$/,
    async handle({ res, opts }) {
      sendJson(res, 200, {
        months: knownMonths(opts.db).map((ym) => {
          const month = getMonth(opts.db, ym);
          const prog = progress(opts.db, ym);
          return {
            ym,
            state: month?.state ?? 'open',
            kind: month?.kind ?? null,
            decided: prog.decided,
            total: prog.total,
            needs_attention: prog.needs_attention
          };
        })
      });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/ui/v1/months/${YM}/queue$`),
    async handle({ res, url, params, opts }) {
      const ym = yearMonth(params[0]!);
      const mode = url.searchParams.get('mode') ?? 'full';
      if (mode !== 'full' && mode !== 'open') {
        throw new HttpError(400, 'invalid_request', 'mode must be full or open');
      }
      sendJson(res, 200, { cards: queue(opts.db, ym, mode).map(cardJson) });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/ui/v1/months/${YM}/ledger$`),
    async handle({ res, params, opts }) {
      const ym = yearMonth(params[0]!);
      const view = resolveStoredMonth(opts.db, ym);
      const lines = [...view.lines, ...view.incomeLines];
      sendJson(res, 200, { lines: lines.map(ledgerLineJson) });
    }
  },
  {
    method: 'GET',
    pattern: /^\/ui\/v1\/report$/,
    async handle({ res, url, opts }) {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!from || !to) throw new HttpError(400, 'invalid_request', 'from and to are required');
      sendJson(res, 200, combinedReport(opts.db, from, to));
    }
  },
  {
    method: 'GET',
    pattern: /^\/ui\/v1\/categories$/,
    async handle({ res, opts }) {
      sendJson(res, 200, { categories: listCategories(opts.db).map(categoryJson) });
    }
  },
  {
    method: 'POST',
    pattern: /^\/ui\/v1\/categories$/,
    async handle({ req, res, opts }) {
      const body = parseCreateCategoryBody(await readJson(req));
      const category = createUserLeaf(opts.db, body);
      sendJson(res, 200, { category: categoryJson(category) });
    }
  },
  {
    method: 'POST',
    pattern: /^\/ui\/v1\/decisions$/,
    async handle({ req, res, opts }) {
      const item = parseUiDecision(await readJson(req));
      const decision = applyDecision(opts.db, item, 'ui');
      sendJson(res, 200, { decision: decisionJson(decision) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/ui/v1/decisions/${TX}/undo$`),
    async handle({ req, res, params, opts }) {
      const body = parseUndoBody(await readJson(req));
      undo(opts.db, decodeURIComponent(params[0]!), body.expectedRev);
      sendJson(res, 200, { ok: true });
    }
  },
  {
    method: 'POST',
    pattern: /^\/ui\/v1\/self-transfers\/unlink$/,
    async handle({ req, res, opts }) {
      const body = parseUnlinkBody(await readJson(req));
      unlinkSelfTransfer(opts.db, body.txId);
      sendJson(res, 200, { ok: true });
    }
  },
  {
    method: 'POST',
    pattern: /^\/ui\/v1\/manual-entries$/,
    async handle({ req, res, opts }) {
      const input = parseManualEntryBody(await readJson(req));
      const tx = await addManual(opts.db, input, opts.fx, 'ui');
      sendJson(res, 200, { transaction: txJson(tx) });
    }
  },
  {
    method: 'POST',
    pattern: /^\/ui\/v1\/paybacks$/,
    async handle({ req, res, opts }) {
      const body = parsePaybackLinkBody(await readJson(req));
      const link = linkPayback(opts.db, body);
      sendJson(res, 200, {
        link: {
          id: link.id,
          repayment_tx_id: link.repaymentTxId,
          outflow_tx_id: link.outflowTxId,
          outflow_part: link.outflowPart,
          amount_cents: link.amount
        }
      });
    }
  },
  {
    method: 'DELETE',
    pattern: new RegExp(`^/ui/v1/paybacks/${TX}$`),
    async handle({ res, params, opts }) {
      unlinkPayback(opts.db, decodeURIComponent(params[0]!));
      sendJson(res, 200, { ok: true });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/ui/v1/paybacks/candidates/${TX}$`),
    async handle({ res, params, opts }) {
      const result = listPaybackCandidates(opts.db, decodeURIComponent(params[0]!));
      sendJson(res, 200, {
        role: result.role,
        candidates: result.candidates.map((row) => ({
          tx: txJson(row.tx),
          remaining_cents: row.remaining_cents,
          ...(row.outflow_part !== undefined ? { outflow_part: row.outflow_part } : {})
        }))
      });
    }
  },
  {
    method: 'POST',
    pattern: /^\/ui\/v1\/gift$/,
    async handle({ req, res, opts }) {
      const body = parseGiftBody(await readJson(req));
      const decision = convertPaidToGift(opts.db, body.txId, {
        by: 'ui',
        expectedRev: body.expectedRev,
        remember: false,
        ...(body.part !== undefined ? { part: body.part } : {})
      });
      sendJson(res, 200, { decision: decisionJson(decision) });
    }
  },
  {
    method: 'POST',
    pattern: /^\/ui\/v1\/acks$/,
    async handle({ req, res, opts }) {
      const body = parseAckBody(await readJson(req));
      const ack = ackBill(opts.db, body.month, body.billId, body.kind);
      sendJson(res, 200, {
        ack: {
          month: ack.month,
          bill_id: ack.billId,
          kind: ack.kind,
          decided_at: ack.decidedAt ?? null
        }
      });
    }
  },
  {
    method: 'GET',
    pattern: /^\/agent\/v1\/bills$/,
    async handle({ res, opts }) {
      sendJson(res, 200, billsPayload(opts.db));
    }
  },
  {
    method: 'POST',
    pattern: /^\/agent\/v1\/bills$/,
    async handle({ req, res, opts }) {
      const body = parseCreateBillBody(await readJson(req));
      const stored = createBill(opts.db, {
        effectiveFrom: body.effectiveFrom!,
        amount: body.amount!,
        category: body.category!,
        label: body.label!,
        ...writeFromParsed(body)
      });
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/agent/v1/bills/${TX}$`),
    async handle({ res, params, opts }) {
      const today = billsToday();
      const row = listBillsForUi(opts.db, today).find((item) => item.current.billId === decodeURIComponent(params[0]!));
      if (!row) throw new HttpError(404, 'not_found', `bill not found: ${params[0]}`);
      sendJson(res, 200, { bill: billJson(row.current, { status: row.status, versions: row.versions }) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/agent/v1/bills/${TX}/versions$`),
    async handle({ req, res, params, opts }) {
      const body = parseBillVersionBody(await readJson(req));
      const stored = newBillVersion(opts.db, decodeURIComponent(params[0]!), writeFromParsed(body));
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/agent/v1/bills/${TX}/cancel$`),
    async handle({ req, res, params, opts }) {
      const body = parseCancelBillBody(await readJson(req));
      const stored = cancelBill(opts.db, decodeURIComponent(params[0]!), {
        endsOn: body.endsOn,
        cancelledOn: body.cancelledOn ?? billsToday()
      });
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/agent/v1/bills/${TX}/cancel/undo$`),
    async handle({ res, params, opts }) {
      const stored = undoCancelBill(opts.db, decodeURIComponent(params[0]!), yearMonth(billsToday().slice(0, 7)));
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/agent/v1/bills/${TX}/end$`),
    async handle({ req, res, params, opts }) {
      const body = parseEndBillBody(await readJson(req));
      const stored = endBill(opts.db, decodeURIComponent(params[0]!), body);
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'GET',
    pattern: /^\/ui\/v1\/bills$/,
    async handle({ res, opts }) {
      sendJson(res, 200, billsPayload(opts.db));
    }
  },
  {
    method: 'POST',
    pattern: /^\/ui\/v1\/bills$/,
    async handle({ req, res, opts }) {
      const body = parseCreateBillBody(await readJson(req));
      const stored = createBill(opts.db, {
        effectiveFrom: body.effectiveFrom!,
        amount: body.amount!,
        category: body.category!,
        label: body.label!,
        ...writeFromParsed(body)
      });
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/ui/v1/bills/${TX}$`),
    async handle({ res, params, opts }) {
      const today = billsToday();
      const row = listBillsForUi(opts.db, today).find((item) => item.current.billId === decodeURIComponent(params[0]!));
      if (!row) throw new HttpError(404, 'not_found', `bill not found: ${params[0]}`);
      sendJson(res, 200, { bill: billJson(row.current, { status: row.status, versions: row.versions }) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/ui/v1/bills/${TX}/versions$`),
    async handle({ req, res, params, opts }) {
      const body = parseBillVersionBody(await readJson(req));
      const stored = newBillVersion(opts.db, decodeURIComponent(params[0]!), writeFromParsed(body));
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/ui/v1/bills/${TX}/cancel$`),
    async handle({ req, res, params, opts }) {
      const body = parseCancelBillBody(await readJson(req));
      const stored = cancelBill(opts.db, decodeURIComponent(params[0]!), {
        endsOn: body.endsOn,
        cancelledOn: body.cancelledOn ?? billsToday()
      });
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/ui/v1/bills/${TX}/cancel/undo$`),
    async handle({ res, params, opts }) {
      const stored = undoCancelBill(opts.db, decodeURIComponent(params[0]!), yearMonth(billsToday().slice(0, 7)));
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/ui/v1/bills/${TX}/end$`),
    async handle({ req, res, params, opts }) {
      const body = parseEndBillBody(await readJson(req));
      const stored = endBill(opts.db, decodeURIComponent(params[0]!), body);
      sendJson(res, 200, { bill: billJson(stored) });
    }
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/ui/v1/bills/${TX}/update-from-month$`),
    async handle({ req, res, params, opts }) {
      const body = parseUpdateBillFromMonthBody(await readJson(req));
      const billId = decodeURIComponent(params[0]!);
      if (body.chargeCents === undefined) {
        throw new HttpError(400, 'invalid_request', 'charge_cents is required');
      }
      const stored = runInTransaction(opts.db, () => {
        const next = updateBillAmountFromMonth(opts.db, billId, body.month, body.chargeCents!);
        ackBill(opts.db, body.month, billId, 'fixed_changed');
        return next;
      });
      sendJson(res, 200, { bill: billJson(stored) });
    }
  }
];

async function dispatch(req: IncomingMessage, res: ServerResponse, opts: HttpServerOpts): Promise<void> {
  const method = req.method ?? 'GET';
  const { pathname, url } = pathnameOf(req);
  if (isAgentPath(pathname)) authorize(req, opts.token);

  const pathMatches = ROUTES.filter((route) => route.pattern.test(pathname));
  if (pathMatches.length > 0 && !pathMatches.some((route) => route.method === method)) {
    throw new HttpError(405, 'method_not_allowed', 'method not allowed');
  }
  const route = ROUTES.find((row) => row.method === method && row.pattern.test(pathname));
  if (!route) {
    if (tryServeUi(req, res)) return;
    throw new HttpError(404, 'not_found', 'not found');
  }
  const match = route.pattern.exec(pathname);
  await route.handle({ req, res, url, params: match?.slice(1) ?? [], opts });
}

export function createFinancesServer(opts: HttpServerOpts): Server {
  const token = requireAgentToken(opts.token);
  const resolved = { ...opts, token };
  return createServer((req, res) => {
    dispatch(req, res, resolved).catch((err) => sendError(res, err));
  });
}

export function startServer(opts: HttpServerOpts): Promise<Server> {
  const server = createFinancesServer(opts);
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    server.once('error', onError);
    server.listen(opts.port, opts.host, () => {
      server.off('error', onError);
      resolve(server);
    });
  });
}
