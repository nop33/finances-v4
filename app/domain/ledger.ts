import type { IsoDate, YearMonth } from './dates.js';
import { isoDate } from './dates.js';
import type { CategoryId, TxId } from './ids.js';
import { isExpenseCategory, isIncome } from './buckets.js';
import { cents, type Cents } from './money.js';
import {
  fullyLinkedRepayment,
  linkedFromRepayment,
  repaymentNetAmount,
  type PaybackLink
} from './payback.js';
import { isReviewed } from './attention.js';
import type { Decision, RawTransaction } from './types.js';
import type { FixedLine } from './fixed.js';

export type LedgerLine = {
  lineId: string;
  month: YearMonth;
  date: IsoDate;
  source: string;
  merchant: string;
  category: CategoryId;
  amount: Cents;
  txId: TxId | null;
  reviewed: boolean;
  splitwiseAdjustment: Cents | null;
};

const SPLITWISE_WINDOW_DAYS = 31;

export function txLineId(id: TxId, n: number): string {
  return `${id}:${n}`;
}

export function roundToCentsSum(values: readonly number[], target: number): number[] {
  if (values.length === 0) return [];
  const items = values.map((value, index) => {
    const exact = value;
    const base = Math.trunc(exact);
    return { index, base, remainder: exact - base };
  });
  let leftover = target - items.reduce((sum, item) => sum + item.base, 0);
  const byRemainder =
    leftover >= 0
      ? [...items].sort((a, b) => b.remainder - a.remainder || a.index - b.index)
      : [...items].sort((a, b) => a.remainder - b.remainder || a.index - b.index);
  const step = leftover > 0 ? 1 : -1;
  for (let i = 0; leftover !== 0 && byRemainder.length > 0; i++) {
    byRemainder[i % byRemainder.length]!.base += step;
    leftover -= step;
  }
  const rounded = new Array<number>(values.length);
  for (const item of items) {
    rounded[item.index] = item.base;
  }
  return rounded;
}

function foldDiacritics(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function merchantTokens(text: string): Set<string> {
  return new Set(foldDiacritics(text).split(/[^a-z0-9]+/).filter((token) => token.length >= 2));
}

export function merchantsMatch(a: string, b: string): boolean {
  const left = merchantTokens(a);
  const right = merchantTokens(b);
  for (const token of left) {
    if (right.has(token)) return true;
  }
  return false;
}

function daysBetween(a: string, b: string): number {
  const start = Date.parse(`${a}T00:00:00Z`);
  const end = Date.parse(`${b}T00:00:00Z`);
  return Math.abs(end - start) / 86400000;
}

function monthFirst(month: YearMonth): IsoDate {
  return isoDate(`${month}-01`);
}

function isCounted(
  tx: RawTransaction,
  decisions: Map<TxId, Decision>,
  covered: ReadonlySet<string>,
  paybacks: readonly PaybackLink[]
): boolean {
  if (covered.has(tx.id)) return false;
  const decision = decisions.get(tx.id);
  if (!decision || decision.verdict.type === 'exclude') return false;
  if (decision.verdict.type === 'category' && !isExpenseCategory(decision.verdict.category)) return false;
  if (fullyLinkedRepayment(tx.chf.amount, linkedFromRepayment(paybacks, tx.id))) return false;
  return true;
}

function splitwiseLinks(
  raw: readonly RawTransaction[],
  decisions: Map<TxId, Decision>,
  covered: ReadonlySet<string>,
  paybacks: readonly PaybackLink[]
): Map<string, Cents> {
  const counted = raw.filter((tx) => isCounted(tx, decisions, covered, paybacks));
  const splitwise = counted.filter((tx) => tx.source === 'splitwise');
  const banks = counted.filter((tx) => tx.source !== 'splitwise');

  type Pair = { bank: RawTransaction; sw: RawTransaction; days: number };
  const pairs: Pair[] = [];
  for (const bank of banks) {
    const charge = Math.abs(bank.chf.amount);
    for (const sw of splitwise) {
      const share = Math.abs(sw.chf.amount);
      if (share > charge) continue;
      if (daysBetween(bank.bookedOn, sw.bookedOn) > SPLITWISE_WINDOW_DAYS) continue;
      if (!merchantsMatch(bank.merchantRaw, sw.merchantRaw)) continue;
      pairs.push({ bank, sw, days: daysBetween(bank.bookedOn, sw.bookedOn) });
    }
  }

  pairs.sort(
    (a, b) =>
      a.days - b.days || a.bank.id.localeCompare(b.bank.id) || a.sw.id.localeCompare(b.sw.id)
  );

  const usedBank = new Set<string>();
  const usedSw = new Set<string>();
  const links = new Map<string, Cents>();
  for (const pair of pairs) {
    if (usedBank.has(pair.bank.id) || usedSw.has(pair.sw.id)) continue;
    usedBank.add(pair.bank.id);
    usedSw.add(pair.sw.id);
    links.set(pair.bank.id, pair.sw.chf.amount);
  }
  return links;
}

function txLines(
  tx: RawTransaction,
  month: YearMonth,
  decision: Decision,
  adjustment: Cents | null,
  paybacks: readonly PaybackLink[],
  keep: (id: string) => boolean
): LedgerLine[] {
  if (decision.verdict.type === 'exclude') return [];
  const linkedIn = linkedFromRepayment(paybacks, tx.id);
  if (decision.verdict.type === 'category') {
    if (!keep(decision.verdict.category)) return [];
    const amount = repaymentNetAmount(tx.chf.amount, linkedIn);
    if (amount === null) return [];
    return [
      {
        lineId: txLineId(tx.id, 0),
        month,
        date: tx.bookedOn,
        source: tx.source,
        merchant: tx.merchantRaw,
        category: decision.verdict.category,
        amount,
        txId: tx.id,
        reviewed: isReviewed(decision),
        splitwiseAdjustment: adjustment
      }
    ];
  }
  if (fullyLinkedRepayment(tx.chf.amount, linkedIn)) return [];
  return decision.verdict.parts.flatMap((part, n) => {
    if (!keep(part.category)) return [];
    return [
      {
        lineId: txLineId(tx.id, n),
        month,
        date: tx.bookedOn,
        source: tx.source,
        merchant: tx.merchantRaw,
        category: part.category,
        amount: part.amount,
        txId: tx.id,
        reviewed: isReviewed(decision),
        splitwiseAdjustment: n === 0 ? adjustment : null
      }
    ];
  });
}

export function countedLedger(input: {
  month: YearMonth;
  raw: readonly RawTransaction[];
  decisions: Map<TxId, Decision>;
  coverage: ReadonlySet<string>;
  billLines: readonly FixedLine[];
  paybacks?: readonly PaybackLink[];
}): LedgerLine[] {
  const { month, decisions, coverage, billLines } = input;
  const paybacks = input.paybacks ?? [];
  const raw = [...input.raw]
    .filter((tx) => tx.bookedOn.startsWith(month))
    .sort((a, b) => a.bookedOn.localeCompare(b.bookedOn) || a.id.localeCompare(b.id));
  const links = splitwiseLinks(raw, decisions, coverage, paybacks);
  const lines: LedgerLine[] = [];

  for (const tx of raw) {
    if (!isCounted(tx, decisions, coverage, paybacks)) continue;
    const decision = decisions.get(tx.id)!;
    lines.push(
      ...txLines(tx, month, decision, links.get(tx.id) ?? null, paybacks, isExpenseCategory)
    );
  }

  for (const bill of billLines) {
    lines.push({
      lineId: bill.lineId,
      month,
      date: monthFirst(month),
      source: 'fixed',
      merchant: bill.label,
      category: bill.category,
      amount: bill.amount,
      txId: null,
      reviewed: true,
      splitwiseAdjustment: null
    });
  }

  lines.sort((a, b) => a.date.localeCompare(b.date) || a.lineId.localeCompare(b.lineId));
  return lines;
}

export function incomeLedger(input: {
  month: YearMonth;
  raw: readonly RawTransaction[];
  decisions: Map<TxId, Decision>;
  paybacks?: readonly PaybackLink[];
}): LedgerLine[] {
  const { month, decisions } = input;
  const paybacks = input.paybacks ?? [];
  const raw = [...input.raw]
    .filter((tx) => tx.bookedOn.startsWith(month))
    .sort((a, b) => a.bookedOn.localeCompare(b.bookedOn) || a.id.localeCompare(b.id));
  const lines: LedgerLine[] = [];
  for (const tx of raw) {
    const decision = decisions.get(tx.id);
    if (!decision || decision.verdict.type === 'exclude') continue;
    if (fullyLinkedRepayment(tx.chf.amount, linkedFromRepayment(paybacks, tx.id))) continue;
    if (decision.verdict.type === 'category' && !isIncome(decision.verdict.category)) continue;
    lines.push(...txLines(tx, month, decision, null, paybacks, isIncome));
  }
  lines.sort((a, b) => a.date.localeCompare(b.date) || a.lineId.localeCompare(b.lineId));
  return lines;
}

export function buildLedger(v: { lines: readonly LedgerLine[] }): LedgerLine[] {
  return [...v.lines];
}

export function totalsFromLines(lines: readonly LedgerLine[]): {
  counted: Cents;
  byCategory: Array<{ category: CategoryId; amount: Cents }>;
} {
  const by = new Map<string, number>();
  for (const line of lines) {
    by.set(line.category, (by.get(line.category) ?? 0) + line.amount);
  }
  const byCategory = [...by.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([category, amount]) => ({ category: category as CategoryId, amount: cents(amount) }));
  const counted = cents(byCategory.reduce((sum, row) => sum + row.amount, 0));
  return { counted, byCategory };
}
