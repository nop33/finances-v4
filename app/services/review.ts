import {
  categoryId,
  cents,
  explain,
  expectedChargeCents,
  matchBills,
  splitCents,
  suggest,
  txId,
  yearMonth,
  type Decision,
  type FixedAck,
  type FixedFlagKind,
  type Suggestion,
  type Verdict,
  type YearMonth
} from '../domain/index.js';
import { addManualEntry, type FxPort, type ManualEntry } from '../ingest/index.js';
import {
  assertMonthOpen,
  deleteDecision,
  getDecision,
  getRawTransaction,
  listAcks,
  listBillsAsOf,
  listCategorisationRules,
  listExcludeRules,
  listMerchantMemory,
  listRawTransactions,
  MonthClosedError,
  saveAck,
  saveDecision,
  StaleRevisionError,
  toCategorisationRules,
  toExcludeRules,
  toFixedAcks,
  toFixedBills,
  type Db,
  type Decision as StoredDecision,
  type RawTransaction,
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

export type TxCard = {
  kind: 'tx';
  tx: RawTransaction;
  suggestion: Suggestion;
  decision: Decision | null;
  explanation: string;
};

export type FlagCard = {
  kind: 'fixed_flag';
  month: YearMonth;
  billId: string;
  flagKind: FixedFlagKind;
  ack: FixedAck | null;
  category?: string;
};

export type Card = TxCard | FlagCard;

export type Progress = { decided: number; total: number };

export function evenSplit(amount: number, a: string, b: string): Extract<Verdict, { type: 'split' }> {
  const [left, right] = splitCents(cents(amount), [1, 1]);
  return {
    type: 'split',
    parts: [
      { category: categoryId(a), amount: left },
      { category: categoryId(b), amount: right }
    ]
  };
}

export function queue(db: Db, ym: string, mode: QueueMode = 'full'): Card[] {
  const month = yearMonth(ym);
  const { txs, bills, acks, matched } = snapshot(db, ym);
  const covered = new Set(matched.coverage.map((row) => row.txId as string));
  const ackByKey = new Map(acks.map((ack) => [`${ack.billId}:${ack.kind}`, ack]));
  const ctx = {
    memory: listMerchantMemory(db),
    excludeRules: toExcludeRules(listExcludeRules(db)),
    categorisationRules: toCategorisationRules(listCategorisationRules(db))
  };

  const cards: Card[] = [];
  for (const tx of txs) {
    const decision = toDomainDecision(getDecision(db, tx.id));
    if (mode === 'open') {
      if (decision) continue;
      if (covered.has(tx.id)) continue;
    }
    const cover = matched.coverage.find((row) => row.txId === tx.id);
    const bill = cover ? bills.find((b) => b.billId === cover.billId) : undefined;
    const changed = Boolean(
      cover && matched.flags.some((flag) => flag.billId === cover.billId && flag.kind === 'fixed_changed')
    );
    const suggestion = suggest(
      {
        merchantRaw: tx.merchantRaw,
        description: tx.description,
        fxStatus: tx.chf.status,
        ...(bill && cover
          ? { fixed: { billId: cover.billId, expected: expectedChargeCents(bill), changed } }
          : {})
      },
      ctx
    );
    cards.push({
      kind: 'tx',
      tx,
      suggestion,
      decision,
      explanation: explain(suggestion.reasons)
    });
  }

  for (const flag of matched.flags) {
    const ack = ackByKey.get(`${flag.billId}:${flag.kind}`) ?? null;
    if (mode === 'open' && ack) continue;
    const bill = bills.find((row) => row.billId === flag.billId);
    cards.push({
      kind: 'fixed_flag',
      month,
      billId: flag.billId,
      flagKind: flag.kind,
      ack,
      ...(bill ? { category: bill.category } : {})
    });
  }
  return cards;
}

export function progress(db: Db, ym: string): Progress {
  const full = queue(db, ym, 'full');
  const open = queue(db, ym, 'open');
  return { decided: full.length - open.length, total: full.length };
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

  const saved = saveDecision(db, {
    txId: id,
    verdict: resolved,
    ...(opts.note !== undefined ? { note: opts.note } : {}),
    rememberMerchant: remember,
    decidedAt: new Date().toISOString(),
    decidedBy: opts.by,
    ...(existing ? { rev: opts.expectedRev ?? existing.rev } : {})
  });
  return toDomainDecision(saved)!;
}

export function undo(db: Db, txIdValue: string, expectedRev: number): void {
  const id = txId(txIdValue);
  const tx = getRawTransaction(db, id);
  if (tx) assertMonthOpen(db, monthOfTx(tx));
  const existing = getDecision(db, id);
  if (!existing || existing.rev !== expectedRev) {
    throw new StaleRevisionError(id, expectedRev);
  }
  deleteDecision(db, id);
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

export async function addManual(db: Db, input: ManualEntry, fx: FxPort): Promise<RawTransaction> {
  return addManualEntry(db, input, fx);
}

function snapshot(db: Db, ym: string) {
  yearMonth(ym);
  const txs = listRawTransactions(db)
    .filter((tx) => tx.bookedOn.startsWith(ym))
    .sort((a, b) => a.bookedOn.localeCompare(b.bookedOn) || a.id.localeCompare(b.id));
  const bills = toFixedBills(listBillsAsOf(db, ym));
  const acks = toFixedAcks(listAcks(db, ym));
  const matched = matchBills(
    yearMonth(ym),
    bills,
    txs.map((tx) => ({
      id: txId(tx.id),
      merchant: tx.merchantRaw,
      amount: cents(tx.chf.amount)
    })),
    []
  );
  return { txs, bills, acks, matched };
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
