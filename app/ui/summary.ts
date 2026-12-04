import type { CardJson, Category, TxCardJson, VerdictJson } from './api.js';

export type ListFilter = 'all' | 'open' | 'reviewed' | 'flags';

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
  openCount: number;
  decidedCount: number;
  flagCount: number;
  rows: SummaryRow[];
};

export function activeVerdict(card: TxCardJson): VerdictJson {
  return card.decision?.verdict ?? card.suggestion.verdict;
}

export function listStatus(card: CardJson): ListFilter {
  if (card.kind === 'fixed_flag') return card.ack ? 'reviewed' : 'flags';
  return card.decision ? 'reviewed' : 'open';
}

export function filterCards(cards: readonly CardJson[], q: string, filter: ListFilter): CardJson[] {
  const needle = q.trim().toLowerCase();
  return cards.filter((card) => {
    if (filter !== 'all' && listStatus(card) !== filter) return false;
    if (!needle) return true;
    return cardSearchText(card).includes(needle);
  });
}

export function cardSearchText(card: CardJson): string {
  if (card.kind === 'fixed_flag') {
    return `${card.bill_id} ${card.flag_kind} ${card.month}`.toLowerCase();
  }
  const verdict = activeVerdict(card);
  return `${card.tx.booked_on} ${card.tx.merchant_raw} ${card.tx.source} ${card.explanation} ${verdictText(verdict)}`.toLowerCase();
}

function verdictText(verdict: VerdictJson): string {
  if (verdict.type === 'none') return 'uncategorised';
  if (verdict.type === 'category') return verdict.category;
  if (verdict.type === 'exclude') return `exclude ${verdict.reason}`;
  return verdict.parts.map((part) => part.category).join(' ');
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
  let openCount = 0;
  let decidedCount = 0;
  let flagCount = 0;

  const add = (id: string, group: string, leaf: string, cents: number): void => {
    const current = buckets.get(id);
    if (current) {
      current.cents += cents;
      return;
    }
    buckets.set(id, { id, group, leaf, cents });
  };

  for (const card of cards) {
    if (card.kind === 'fixed_flag') {
      if (!card.ack) flagCount += 1;
      continue;
    }
    if (card.decision) decidedCount += 1;
    else openCount += 1;
    const verdict = activeVerdict(card);
    if (verdict.type === 'exclude') {
      excludedCents += card.tx.chf.amount_cents;
      continue;
    }
    spendCents += card.tx.chf.amount_cents;
    if (verdict.type === 'none') {
      add('uncategorised', 'Open', 'Uncategorised', card.tx.chf.amount_cents);
    } else if (verdict.type === 'category') {
      const cat = labels.get(verdict.category);
      add(verdict.category, cat?.group ?? 'Other', cat?.leaf ?? verdict.category, card.tx.chf.amount_cents);
    } else {
      for (const part of verdict.parts) {
        const cat = labels.get(part.category);
        add(part.category, cat?.group ?? 'Other', cat?.leaf ?? part.category, part.amount_cents);
      }
    }
  }

  const rows = [...buckets.values()].sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
  return { spendCents, excludedCents, openCount, decidedCount, flagCount, rows };
}
