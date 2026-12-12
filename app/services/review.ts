import {
  addMonths,
  applySelfTransferMatch,
  categoryId,
  cents,
  coveredBillShare,
  explain,
  expectedChargeCents,
  giftCategoryId,
  inPaybackWindow,
  isoDate,
  isIncoming,
  isSelfTransferVerdict,
  matchBills,
  matchSelfTransfers,
  outflowCandidates,
  paidForSomeoneParts,
  paybackView,
  remainingOf,
  replacePaidPartWithGift,
  repaymentCandidates,
  selfTransferVerdict,
  evenShareCents,
  suggest,
  txId,
  yearMonth,
  type CoveredBillShare,
  type Decision,
  type FixedAck,
  type FixedFlagKind,
  type IsoDate,
  type PaybackView,
  type Suggestion,
  type TransferMatch,
  type Verdict,
  type YearMonth,
  isReviewed,
  needsAttention
} from '../domain/index.js';
import { addManualEntry, type FxPort, type ManualEntry } from '../ingest/index.js';
import {
  assertMonthOpen,
  deleteDecision,
  deletePaybackLink,
  getActiveLinkForTx,
  getDecision,
  getPaybackLink,
  getRawTransaction,
  isMonthClosed,
  listAcks,
  listBillVersions,
  listCategories,
  listCategorisationRules,
  listDecisions,
  listExcludeRules,
  listMerchantMemory,
  listPaybackLinks,
  listRawTransactions,
  listSuppressedPairKeys,
  MonthClosedError,
  paybackLinkId,
  pruneOutflowPaybacks,
  remainingOutflowPart,
  remainingRepayment,
  saveAck,
  saveDecision,
  savePaybackLink,
  StaleRevisionError,
  suppressLinkForTx,
  toCategorisationRules,
  toDomainCategories,
  toDomainPaybacks,
  toExcludeRules,
  toFixedAcks,
  toFixedBills,
  upsertActiveLink,
  type Db,
  type Decision as StoredDecision,
  type RawTransaction,
  type StoredPaybackLink,
  type Verdict as StoredVerdict
} from '../store/index.js';

export { MonthClosedError, StaleRevisionError };
export type { Decision, Verdict, Suggestion, FixedAck, RawTransaction, ManualEntry, FxPort };

export type QueueMode = 'full' | 'open';

export type DecideOpts = {
  note?: string;
  remember?: boolean;
  expectedRev?: number;
  by: 'ui' | 'agent';
};

export type SelfTransferCounterpart = {
  id: string;
  source: string;
  account: string;
  bookedOn: string;
  merchantRaw: string;
  amount: number;
};

export type TxCard = {
  kind: 'tx';
  tx: RawTransaction;
  suggestion: Suggestion;
  decision: Decision | null;
  explanation: string;
  payback: PaybackView | null;
  selfTransfer: { linked: boolean; counterpart: SelfTransferCounterpart } | null;
  billShare: CoveredBillShare | null;
};

export type FlagCard = {
  kind: 'fixed_flag';
  month: YearMonth;
  billId: string;
  flagKind: FixedFlagKind;
  ack: FixedAck | null;
  category?: string;
  label?: string;
  matchedAmountCents?: number;
};

export type Card = TxCard | FlagCard;

export type Progress = { decided: number; total: number; needs_attention: number };

export function evenSplit(
  amount: number,
  a: string,
  b: string,
  people = 2
): Extract<Verdict, { type: 'split' }> {
  const shares = evenShareCents(cents(amount), people);
  return {
    type: 'split',
    parts: shares.map((share, i) => ({
      category: categoryId(i === 0 ? a : b),
      amount: share
    }))
  };
}

export function utcToday(): IsoDate {
  return isoDate(new Date().toISOString().slice(0, 10));
}

export function queue(db: Db, ym: string, mode: QueueMode = 'full', asOf: IsoDate = utcToday()): Card[] {
  const month = yearMonth(ym);
  const matches = applySelfTransferPairs(db);
  const { txs, bills, acks, matched } = snapshot(db, ym);
  const covered = new Set(matched.coverage.map((row) => row.txId as string));
  const ackByKey = new Map(acks.map((ack) => [`${ack.billId}:${ack.kind}`, ack]));
  const paybacks = toDomainPaybacks(listPaybackLinks(db));
  const ctx = {
    memory: listMerchantMemory(db),
    excludeRules: toExcludeRules(listExcludeRules(db)),
    categorisationRules: toCategorisationRules(listCategorisationRules(db))
  };
  const allTxs = listRawTransactions(db);

  const cards: Card[] = [];
  for (const tx of txs) {
    const decision = toDomainDecision(getDecision(db, tx.id));
    const cover = matched.coverage.find((row) => row.txId === tx.id);
    const bill = cover ? bills.find((b) => b.billId === cover.billId) : undefined;
    const changed = Boolean(
      cover &&
        !cover.paidLate &&
        matched.flags.some((flag) => flag.billId === cover.billId && flag.kind === 'fixed_changed') &&
        !ackByKey.has(`${cover.billId}:fixed_changed`)
    );
    let suggestion = applySelfTransferMatch(
      suggest(
        {
          merchantRaw: tx.merchantRaw,
          description: tx.description,
          fxStatus: tx.chf.status,
          ...(bill && cover
            ? {
                fixed: {
                  billId: cover.billId,
                  expected: expectedChargeCents(bill),
                  changed,
                  ...(cover.paidLate && cover.coversMonth
                    ? { coversMonth: cover.coversMonth, paidLate: true as const }
                    : {})
                }
              }
            : {})
        },
        ctx
      ),
      matches.get(tx.id)
    );
    const payback = paybackView(tx, decision, paybacks, asOf);
    if (payback?.overdue && !suggestion.flags.includes('payback_overdue')) {
      suggestion = { ...suggestion, flags: [...suggestion.flags, 'payback_overdue'] };
    }
    cards.push({
      kind: 'tx',
      tx,
      suggestion,
      decision,
      explanation: explain(suggestion.reasons),
      payback,
      selfTransfer: counterpartFor(db, tx.id, allTxs, matches.get(tx.id)),
      billShare: bill && cover ? coveredBillShare(bill, cents(tx.chf.amount)) : null
    });
  }

  for (const flag of matched.flags) {
    const ack = ackByKey.get(`${flag.billId}:${flag.kind}`) ?? null;
    const bill = bills.find((row) => row.billId === flag.billId);
    const cover = matched.coverage.find((row) => row.billId === flag.billId);
    const coveredTx = cover ? txs.find((tx) => tx.id === cover.txId) : undefined;
    cards.push({
      kind: 'fixed_flag',
      month,
      billId: flag.billId,
      flagKind: flag.kind,
      ack,
      ...(bill ? { category: bill.category, label: bill.label } : {}),
      ...(coveredTx ? { matchedAmountCents: coveredTx.chf.amount } : {})
    });
  }
  if (mode === 'open') return cards.filter(needsAttention);
  return cards;
}

export function progress(db: Db, ym: string): Progress {
  const full = queue(db, ym, 'full');
  const needs = full.filter(needsAttention).length;
  const decided = full.filter((card) =>
    card.kind === 'tx' ? isReviewed(card.decision) : card.ack != null
  ).length;
  return { decided, total: full.length, needs_attention: needs };
}

function monthOfTx(tx: RawTransaction): string {
  return yearMonth(tx.bookedOn.slice(0, 7));
}

export function decide(db: Db, txIdValue: string, verdict: Verdict, opts: DecideOpts): Decision {
  const id = txId(txIdValue);
  const tx = getRawTransaction(db, id);
  if (!tx) throw new Error(`raw_transaction not found: ${id}`);
  assertMonthOpen(db, monthOfTx(tx));

  const resolved = normalizeVerdict(verdict);
  if (resolved.type === 'split') {
    const sum = resolved.parts.reduce((s, part) => s + part.amount, 0);
    if (sum !== tx.chf.amount) {
      throw new Error('split parts must sum to transaction CHF cents');
    }
  }

  const remember = opts.remember ?? true;
  const existing = getDecision(db, id);
  assertExpectedRev(id, existing, opts.expectedRev);

  if (existing && samePayload(existing, resolved, remember, opts.note)) {
    return toDomainDecision(existing)!;
  }

  if (!isSelfTransferVerdict(resolved)) suppressLinkForTx(db, id);

  const saved = saveDecision(db, {
    txId: id,
    verdict: resolved,
    ...(opts.note !== undefined ? { note: opts.note } : {}),
    rememberMerchant: remember,
    decidedAt: new Date().toISOString(),
    decidedBy: opts.by,
    ...(existing ? { rev: opts.expectedRev ?? existing.rev } : {})
  });
  pruneOutflowPaybacks(
    db,
    id,
    new Set(paidForSomeoneParts(tx, toDomainDecision(saved)).map((part) => part.part))
  );
  applySelfTransferPairs(db);
  return toDomainDecision(getDecision(db, id) ?? saved)!;
}

export function undo(db: Db, txIdValue: string, expectedRev: number): void {
  const id = txId(txIdValue);
  const tx = getRawTransaction(db, id);
  if (tx) assertMonthOpen(db, monthOfTx(tx));
  const existing = getDecision(db, id);
  if (!existing || existing.rev !== expectedRev) {
    throw new StaleRevisionError(id, expectedRev);
  }
  pruneOutflowPaybacks(db, id, new Set());
  suppressLinkForTx(db, id);
  deleteDecision(db, id);
}

export function unlinkSelfTransfer(db: Db, txIdValue: string): void {
  const id = txId(txIdValue);
  const tx = getRawTransaction(db, id);
  if (tx) assertMonthOpen(db, monthOfTx(tx));
  suppressLinkForTx(db, id);
}

export function ackBill(db: Db, ym: string, billId: string, kind: FixedFlagKind): FixedAck {
  yearMonth(ym);
  assertMonthOpen(db, ym);
  if (kind !== 'missing' && kind !== 'fixed_changed') {
    throw new Error(`invalid ack kind: ${kind}`);
  }
  const existing = listAcks(db, ym).find((row) => row.billId === billId && row.kind === kind);
  if (existing) return toFixedAcks([existing])[0]!;
  const decidedAt = new Date().toISOString();
  saveAck(db, { month: ym, billId, kind, decidedAt });
  return { month: yearMonth(ym), billId, kind, decidedAt };
}

export async function addManual(
  db: Db,
  input: ManualEntry,
  fx: FxPort,
  by: 'ui' | 'agent' = 'ui'
): Promise<RawTransaction> {
  const tx = await addManualEntry(db, input, fx);
  if (input.category) {
    decide(db, tx.id, { type: 'category', category: categoryId(input.category) }, {
      by,
      remember: false,
      ...(input.note ? { note: input.note } : {})
    });
  }
  return tx;
}

export type LinkPaybackInput = {
  repaymentTxId: string;
  outflowTxId: string;
  outflowPart?: number;
  amountCents?: number;
};

export function linkPayback(db: Db, input: LinkPaybackInput): StoredPaybackLink {
  const repayment = getRawTransaction(db, input.repaymentTxId);
  const outflow = getRawTransaction(db, input.outflowTxId);
  if (!repayment) throw new Error(`raw_transaction not found: ${input.repaymentTxId}`);
  if (!outflow) throw new Error(`raw_transaction not found: ${input.outflowTxId}`);
  assertMonthOpen(db, monthOfTx(repayment));
  assertMonthOpen(db, monthOfTx(outflow));
  if (!isIncoming(repayment.chf.amount)) throw new Error('invalid payback: repayment must be incoming');
  const outflowDecision = toDomainDecision(getDecision(db, outflow.id));
  const parts = paidForSomeoneParts(outflow, outflowDecision);
  const partIndex = input.outflowPart ?? parts[0]?.part ?? 0;
  const part = parts.find((row) => row.part === partIndex);
  if (!part) throw new Error('invalid payback: outflow is not paid for someone');
  if (!inPaybackWindow(isoDate(outflow.bookedOn), isoDate(repayment.bookedOn))) {
    throw new Error('invalid payback: outside window');
  }
  const existing = getPaybackLink(db, paybackLinkId(repayment.id, outflow.id, part.part));
  if (existing) return existing;
  const owedLeft = remainingOutflowPart(db, outflow.id, part.part, part.amount);
  const repayLeft = remainingRepayment(db, repayment.id, repayment.chf.amount);
  const amount = input.amountCents ?? Math.min(owedLeft, repayLeft);
  if (amount <= 0) throw new Error('invalid payback: nothing remaining');
  if (amount > owedLeft || amount > repayLeft) throw new Error('invalid payback: amount exceeds remaining');
  const saved = savePaybackLink(db, {
    repaymentTxId: repayment.id,
    outflowTxId: outflow.id,
    outflowPart: part.part,
    amount
  });
  return saved.link;
}

export function unlinkPayback(db: Db, id: string): void {
  const existing = getPaybackLink(db, id);
  if (!existing) throw new Error(`payback_link not found: ${id}`);
  const repayment = getRawTransaction(db, existing.repaymentTxId);
  const outflow = getRawTransaction(db, existing.outflowTxId);
  if (repayment) assertMonthOpen(db, monthOfTx(repayment));
  if (outflow) assertMonthOpen(db, monthOfTx(outflow));
  deletePaybackLink(db, id);
}

export type PaybackCandidateRow = {
  tx: RawTransaction;
  remaining_cents: number;
  outflow_part?: number;
};

export function listPaybackCandidates(db: Db, txIdValue: string): {
  role: 'outflow' | 'repayment';
  candidates: PaybackCandidateRow[];
} {
  const tx = getRawTransaction(db, txIdValue);
  if (!tx) throw new Error(`raw_transaction not found: ${txIdValue}`);
  const all = listRawTransactions(db);
  const links = toDomainPaybacks(listPaybackLinks(db));
  const decision = toDomainDecision(getDecision(db, tx.id));
  const parts = paidForSomeoneParts(tx, decision);

  if (parts.length > 0) {
    const remainingOwed = remainingOf(
      cents(parts.reduce((sum, part) => sum + part.amount, 0)),
      cents(links.filter((link) => link.outflowTxId === tx.id).reduce((sum, link) => sum + link.amount, 0))
    );
    const remainingByTx = new Map(
      all.map((row) => [row.id, remainingRepayment(db, row.id, row.chf.amount)] as const)
    );
    return {
      role: 'outflow',
      candidates: repaymentCandidates(tx, remainingOwed, all, remainingByTx).map((row) => ({
        tx: getRawTransaction(db, row.txId)!,
        remaining_cents: row.remaining
      }))
    };
  }

  if (!isIncoming(tx.chf.amount)) throw new Error('invalid payback: no paid-for-someone amount');
  const remainingByPart = new Map<string, ReturnType<typeof remainingOutflowPart>>();
  const paidParts = all.flatMap((row) => {
    const found = paidForSomeoneParts(row, toDomainDecision(getDecision(db, row.id)));
    for (const part of found) {
      remainingByPart.set(`${part.txId}:${part.part}`, remainingOutflowPart(db, part.txId, part.part, part.amount));
    }
    return found;
  });
  const remainingRepay = remainingRepayment(db, tx.id, tx.chf.amount);
  return {
    role: 'repayment',
    candidates: outflowCandidates(tx, remainingRepay, paidParts, remainingByPart).map((row) => ({
      tx: getRawTransaction(db, row.part.txId)!,
      remaining_cents: row.remaining,
      outflow_part: row.part.part
    }))
  };
}

export function convertPaidToGift(
  db: Db,
  txIdValue: string,
  opts: DecideOpts & { part?: number }
): Decision {
  const id = txId(txIdValue);
  const tx = getRawTransaction(db, id);
  if (!tx) throw new Error(`raw_transaction not found: ${id}`);
  const existing = getDecision(db, id);
  const decision = toDomainDecision(existing);
  if (!decision) throw new Error('invalid gift conversion: transaction is undecided');
  const gift = giftCategoryId(toDomainCategories(listCategories(db)));
  if (!gift) throw new Error('invalid gift category: none configured');
  const next = replacePaidPartWithGift(decision.verdict, gift, opts.part);
  if (!next) throw new Error('invalid gift conversion: not paid for someone');
  return decide(db, id, next, {
    by: opts.by,
    expectedRev: opts.expectedRev ?? existing?.rev,
    remember: opts.remember ?? false,
    ...(decision.note !== undefined ? { note: decision.note } : {})
  });
}

function snapshot(db: Db, ym: string) {
  const month = yearMonth(ym);
  const prev = addMonths(month, -1);
  const next = addMonths(month, 1);
  const all = listRawTransactions(db);
  const txs = all
    .filter((tx) => tx.bookedOn.startsWith(ym))
    .sort((a, b) => a.bookedOn.localeCompare(b.bookedOn) || a.id.localeCompare(b.id));
  const bills = toFixedBills(listBillVersions(db));
  const acks = toFixedAcks(listAcks(db, ym));
  const matched = matchBills(
    month,
    bills,
    all
      .filter((tx) => {
        const booked = tx.bookedOn.slice(0, 7);
        return booked === prev || booked === ym || booked === next;
      })
      .map((tx) => ({
        id: txId(tx.id),
        merchant: tx.merchantRaw,
        amount: cents(tx.chf.amount),
        bookedOn: isoDate(tx.bookedOn)
      })),
    []
  );
  return { txs, bills, acks, matched };
}

function applySelfTransferPairs(db: Db): Map<string, TransferMatch> {
  const txs = listRawTransactions(db);
  const decisions = new Map<string, Decision>();
  for (const row of listDecisions(db)) {
    const mapped = toDomainDecision(row);
    if (mapped) decisions.set(row.txId, mapped);
  }
  const { unique, matches } = matchSelfTransfers({
    txs,
    decisions,
    suppressed: listSuppressedPairKeys(db)
  });
  for (const pair of unique) {
    upsertActiveLink(db, pair.a, pair.b);
    for (const id of [pair.a, pair.b]) {
      const existing = getDecision(db, id);
      if (existing) continue;
      const tx = txs.find((row) => row.id === id);
      if (!tx || isMonthClosed(db, monthOfTx(tx))) continue;
      saveDecision(db, {
        txId: id,
        verdict: selfTransferVerdict(),
        rememberMerchant: false,
        decidedAt: new Date().toISOString(),
        decidedBy: 'agent'
      });
    }
  }
  return matches;
}

function counterpartFor(
  db: Db,
  txIdValue: string,
  txs: readonly RawTransaction[],
  match: TransferMatch | undefined
): TxCard['selfTransfer'] {
  const link = getActiveLinkForTx(db, txIdValue);
  const counterpartId = link
    ? link.a === txIdValue
      ? link.b
      : link.a
    : match?.unique
      ? match.counterpartId
      : undefined;
  if (!counterpartId) return null;
  const tx = txs.find((row) => row.id === counterpartId);
  if (!tx) return null;
  return {
    linked: Boolean(link),
    counterpart: {
      id: tx.id,
      source: tx.source,
      account: tx.account,
      bookedOn: tx.bookedOn,
      merchantRaw: tx.merchantRaw,
      amount: tx.chf.amount
    }
  };
}

function normalizeVerdict(verdict: Verdict): Verdict {
  if (verdict.type === 'category') {
    return { type: 'category', category: categoryId(verdict.category) };
  }
  if (verdict.type === 'exclude') {
    return { type: 'exclude', reason: verdict.reason };
  }
  return {
    type: 'split',
    parts: verdict.parts.map((part) => ({
      category: categoryId(part.category),
      amount: cents(part.amount)
    }))
  };
}

function samePayload(
  existing: StoredDecision,
  verdict: Verdict,
  remember: boolean,
  note: string | undefined
): boolean {
  return (
    JSON.stringify(existing.verdict) === JSON.stringify(verdict) &&
    existing.rememberMerchant === remember &&
    (existing.note ?? null) === (note ?? null)
  );
}

function assertExpectedRev(
  id: string,
  existing: StoredDecision | undefined,
  expectedRev: number | undefined
): void {
  if (expectedRev === undefined) return;
  if (!existing) {
    if (expectedRev !== 0) throw new StaleRevisionError(id, expectedRev);
    return;
  }
  if (existing.rev !== expectedRev) throw new StaleRevisionError(id, expectedRev);
}

function toDomainVerdict(verdict: StoredVerdict): Verdict {
  if (verdict.type === 'category') {
    return { type: 'category', category: categoryId(verdict.category) };
  }
  if (verdict.type === 'exclude') {
    return { type: 'exclude', reason: verdict.reason };
  }
  return {
    type: 'split',
    parts: verdict.parts.map((part) => ({
      category: categoryId(part.category),
      amount: cents(part.amount)
    }))
  };
}

function toDomainDecision(row: StoredDecision | undefined): Decision | null {
  if (!row) return null;
  const decision: Decision = {
    txId: txId(row.txId),
    verdict: toDomainVerdict(row.verdict),
    rememberMerchant: row.rememberMerchant,
    decidedAt: row.decidedAt,
    decidedBy: row.decidedBy,
    rev: row.rev
  };
  if (row.note != null) decision.note = row.note;
  return decision;
}
