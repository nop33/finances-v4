import type { CardJson, Category, LedgerLineJson, TxCardJson, VerdictJson } from './api.js';
import { asIncomeCents, isIgnore, isIncome, isNonSpending, PAID_FOR_SOMEONE_ID } from './buckets.js';

export { PAID_FOR_SOMEONE_ID };

export const ATTENTION_CONFIDENCE = 0.7;

const ATTENTION_FLAGS = new Set([
  'new_merchant',
  'unusual_amount',
  'near_duplicate',
  'fx_missing',
  'fixed_changed'
]);

export type ListFilter = 'all' | 'attention';

export type DayGroup = {
  key: string;
  heading: string;
  cards: CardJson[];
};

export type SummaryRow = {
  id: string;
  group: string;
  leaf: string;
  cents: number;
};

export type MonthSummary = {
  spendCents: number;
  excludedCents: number;
  rows: SummaryRow[];
};

export type LeafBreakdown = {
  id: string;
  group: string;
  leaf: string;
  cents: number;
  lines: LedgerLineJson[];
};

export type GroupBreakdown = {
  group: string;
  cents: number;
  leaves: LeafBreakdown[];
};

export type LedgerSummary = {
  spendCents: number;
  groups: GroupBreakdown[];
};

export type MonthHeader = {
  incomeCents: number;
  expenseCents: number;
  leftoverCents: number;
  savingsRate: number | null;
};

export function activeVerdict(card: TxCardJson): VerdictJson {
  return card.decision?.verdict ?? card.suggestion.verdict;
}

function ignoreWithoutReason(card: TxCardJson): boolean {
  const verdict = card.decision?.verdict ?? card.suggestion.verdict;
  if (verdict.type !== 'category' || !isIgnore(verdict.category)) return false;
  return !card.decision?.note?.trim();
}

export function needsAttention(card: CardJson): boolean {
  if (typeof card.needs_attention === 'boolean') return card.needs_attention;
  if (card.kind === 'fixed_flag') return card.ack == null;
  if (card.suggestion.flags.some((flag) => ATTENTION_FLAGS.has(flag))) return true;
  if (ignoreWithoutReason(card)) return true;
  if (card.decision) return false;
  if (card.suggestion.verdict.type === 'none') return true;
  return card.suggestion.confidence < ATTENTION_CONFIDENCE;
}

export function filterCards(cards: readonly CardJson[], filter: ListFilter): CardJson[] {
  if (filter === 'all') return [...cards];
  return cards.filter(needsAttention);
}

export function groupByDay(
  cards: readonly CardJson[],
  heading: (iso: string) => string
): DayGroup[] {
  const flags: CardJson[] = [];
  const byDay = new Map<string, CardJson[]>();
  for (const card of cards) {
    if (card.kind === 'fixed_flag') {
      flags.push(card);
      continue;
    }
    const day = card.tx.booked_on;
    const list = byDay.get(day) ?? [];
    list.push(card);
    byDay.set(day, list);
  }
  const days = [...byDay.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const groups: DayGroup[] = [];
  if (flags.length > 0) {
    groups.push({ key: 'flags', heading: 'Needs attention', cards: flags });
  }
  for (const day of days) {
    groups.push({ key: day, heading: heading(day), cards: byDay.get(day) ?? [] });
  }
  return groups;
}

export function summariseMonth(cards: readonly CardJson[], categories: readonly Category[]): MonthSummary {
  const labels = new Map(categories.map((row) => [row.id, row]));
  const buckets = new Map<string, SummaryRow>();
  let spendCents = 0;
  let excludedCents = 0;

  const add = (id: string, group: string, leaf: string, cents: number): void => {
    const current = buckets.get(id);
    if (current) {
      current.cents += cents;
      return;
    }
    buckets.set(id, { id, group, leaf, cents });
  };

  for (const card of cards) {
    if (card.kind === 'fixed_flag') continue;
    const verdict = activeVerdict(card);
    if (verdict.type === 'exclude' || (verdict.type === 'category' && isNonSpending(verdict.category))) {
      excludedCents += card.tx.chf.amount_cents;
      continue;
    }
    if (verdict.type === 'category' && isIncome(verdict.category)) continue;
    const linkedIn = card.payback?.role === 'repayment' ? card.payback.linked_cents : 0;
    const fullyLinked = linkedIn > 0 && linkedIn >= Math.abs(card.tx.chf.amount_cents);
    if (fullyLinked) continue;
    if (verdict.type === 'none') {
      const remaining = card.tx.chf.amount_cents + linkedIn;
      spendCents += remaining;
      add('uncategorised', 'Open', 'Uncategorised', remaining);
    } else if (verdict.type === 'category') {
      const remaining = card.tx.chf.amount_cents + linkedIn;
      spendCents += remaining;
      const cat = labels.get(verdict.category);
      add(verdict.category, cat?.group ?? 'Other', cat?.leaf ?? verdict.category, remaining);
    } else {
      for (const part of verdict.parts) {
        if (isNonSpending(part.category)) {
          excludedCents += part.amount_cents;
          continue;
        }
        if (isIncome(part.category)) continue;
        spendCents += part.amount_cents;
        const cat = labels.get(part.category);
        add(part.category, cat?.group ?? 'Other', cat?.leaf ?? part.category, part.amount_cents);
      }
    }
  }

  const rows = [...buckets.values()].sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
  return { spendCents, excludedCents, rows };
}

function newestFirst(a: LedgerLineJson, b: LedgerLineJson): number {
  return b.date.localeCompare(a.date) || b.line_id.localeCompare(a.line_id);
}

function byAbsAmount<T extends { cents: number }>(a: T, b: T): number {
  return Math.abs(b.cents) - Math.abs(a.cents);
}

function groupLedgerLines(
  lines: readonly LedgerLineJson[],
  categories: readonly Category[]
): LedgerSummary {
  const labels = new Map(categories.map((row) => [row.id, row]));
  const byLeaf = new Map<string, LeafBreakdown>();

  for (const line of lines) {
    const cat = labels.get(line.category);
    const id = line.category;
    const group = cat?.group ?? 'Other';
    const leaf = cat?.leaf ?? line.category;
    const current = byLeaf.get(id);
    if (current) {
      current.cents += line.amount_cents;
      current.lines.push(line);
      continue;
    }
    byLeaf.set(id, { id, group, leaf, cents: line.amount_cents, lines: [line] });
  }

  for (const leaf of byLeaf.values()) leaf.lines.sort(newestFirst);

  const byGroup = new Map<string, GroupBreakdown>();
  for (const leaf of byLeaf.values()) {
    const current = byGroup.get(leaf.group);
    if (current) {
      current.cents += leaf.cents;
      current.leaves.push(leaf);
      continue;
    }
    byGroup.set(leaf.group, { group: leaf.group, cents: leaf.cents, leaves: [leaf] });
  }

  for (const group of byGroup.values()) group.leaves.sort(byAbsAmount);

  const groups = [...byGroup.values()].sort(byAbsAmount);
  const spendCents = groups.reduce((sum, row) => sum + row.cents, 0);
  return { spendCents, groups };
}

/** Group expense ledger lines the same way the month page totals them. */
export function summariseLedger(
  lines: readonly LedgerLineJson[],
  categories: readonly Category[]
): LedgerSummary {
  return groupLedgerLines(
    lines.filter((line) => !isIncome(line.category)),
    categories
  );
}

export function summariseIncome(
  lines: readonly LedgerLineJson[],
  categories: readonly Category[]
): LedgerSummary {
  return groupLedgerLines(
    lines.filter((line) => isIncome(line.category)),
    categories
  );
}

export function monthHeader(expenseCents: number, incomeLedgerCents: number): MonthHeader {
  const incomeCents = asIncomeCents(incomeLedgerCents);
  const leftoverCents = incomeCents - expenseCents;
  return {
    incomeCents,
    expenseCents,
    leftoverCents,
    savingsRate: incomeCents === 0 ? null : leftoverCents / incomeCents
  };
}

export function groupBreakdown(summary: LedgerSummary, group: string): GroupBreakdown | undefined {
  return summary.groups.find((row) => row.group === group);
}

export function leafBreakdown(summary: LedgerSummary, leafId: string): LeafBreakdown | undefined {
  for (const group of summary.groups) {
    const leaf = group.leaves.find((row) => row.id === leafId);
    if (leaf) return leaf;
  }
  return undefined;
}

export function lineCentsSum(lines: readonly LedgerLineJson[]): number {
  return lines.reduce((sum, line) => sum + line.amount_cents, 0);
}
