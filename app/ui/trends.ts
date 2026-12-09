import type { Category, ReportJson } from './api.js';
import { isIncome, isNonSpending } from './buckets.js';

export type TrendSpan = 6 | 12 | 'all';
export type TrendBaseline = 'previous' | 'average';

export const TREND_SPANS: readonly TrendSpan[] = [6, 12, 'all'];

export type TrendMonth = {
  ym: string;
  gap: boolean;
  spendCents: number;
  incomeCents: number;
  netCents: number;
  savingsRate: number | null;
};

export type TrendRow = {
  id: string;
  label: string;
  paintId: string;
  focusCents: number;
  baselineCents: number | null;
  deltaCents: number | null;
  deltaRatio: number | null;
  byMonth: Array<{ ym: string; cents: number | null }>;
  leaves: TrendRow[];
};

export type Trends = {
  from: string;
  to: string;
  focusYm: string;
  baseline: TrendBaseline;
  months: TrendMonth[];
  focus: TrendMonth | null;
  previous: TrendMonth | null;
  averageSpendCents: number | null;
  averageIncomeCents: number | null;
  highest: TrendMonth | null;
  lowest: TrendMonth | null;
  hasIncome: boolean;
  groups: TrendRow[];
};

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];

function parts(ym: string): [number, number] {
  const [y, m] = ym.split('-').map(Number);
  return [y!, m!];
}

export function addMonths(ym: string, delta: number): string {
  const [y, m] = parts(ym);
  const index = y * 12 + (m - 1) + delta;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

export function formatMonthShort(ym: string): string {
  return MONTH_SHORT[parts(ym)[1] - 1] ?? ym;
}

export function formatMonthLong(ym: string): string {
  const [y, m] = parts(ym);
  return `${MONTH_LONG[m - 1] ?? ym} ${y}`;
}

/** Range ends at the latest known month (or the focus, if later) and always contains the focus. */
export function trendRange(
  knownYms: readonly string[],
  focusYm: string,
  span: TrendSpan
): { from: string; to: string } {
  const sorted = [...knownYms].sort();
  const earliest = sorted[0] ?? focusYm;
  const latest = sorted.at(-1) ?? focusYm;
  const to = latest > focusYm ? latest : focusYm;
  let from = span === 'all' ? earliest : addMonths(to, -(span - 1));
  if (from < earliest) from = earliest;
  if (focusYm < from) from = focusYm;
  return { from, to };
}

function groupOf(id: string, labels: Map<string, Category>): string {
  const cat = labels.get(id);
  if (cat) return cat.group;
  const slash = id.indexOf('/');
  return slash > 0 ? id.slice(0, slash) : 'Other';
}

function leafOf(id: string, labels: Map<string, Category>): string {
  const cat = labels.get(id);
  if (cat) return cat.leaf;
  const slash = id.lastIndexOf('/');
  return slash >= 0 ? id.slice(slash + 1) : id;
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
}

function compare(focus: number, baseline: number | null): Pick<TrendRow, 'deltaCents' | 'deltaRatio'> {
  if (baseline == null) return { deltaCents: null, deltaRatio: null };
  const deltaCents = focus - baseline;
  return { deltaCents, deltaRatio: baseline > 0 ? deltaCents / baseline : null };
}

function byAmount(a: TrendRow, b: TrendRow): number {
  return (
    b.focusCents - a.focusCents ||
    (b.baselineCents ?? 0) - (a.baselineCents ?? 0) ||
    a.label.localeCompare(b.label)
  );
}

type Series = Map<string, number>;

function buildRow(
  id: string,
  label: string,
  paintId: string,
  series: Series,
  months: readonly TrendMonth[],
  focus: TrendMonth | null,
  previous: TrendMonth | null,
  baseline: TrendBaseline,
  leaves: TrendRow[]
): TrendRow {
  const byMonth = months.map((m) => ({ ym: m.ym, cents: m.gap ? null : series.get(m.ym) ?? 0 }));
  const focusCents = focus ? series.get(focus.ym) ?? 0 : 0;
  let baselineCents: number | null;
  if (baseline === 'previous') {
    baselineCents = previous ? series.get(previous.ym) ?? 0 : null;
  } else {
    baselineCents = average(
      months.filter((m) => !m.gap && m.ym !== focus?.ym).map((m) => series.get(m.ym) ?? 0)
    );
  }
  return { id, label, paintId, focusCents, baselineCents, ...compare(focusCents, baselineCents), byMonth, leaves };
}

export function buildTrends(
  report: ReportJson,
  categories: readonly Category[],
  focusYm: string,
  baseline: TrendBaseline
): Trends {
  const labels = new Map(categories.map((row) => [row.id, row]));
  const leafSeries = new Map<string, Series>();
  const months: TrendMonth[] = report.months.map((row) => {
    if (row.origin === 'gap') {
      return { ym: row.ym, gap: true, spendCents: 0, incomeCents: 0, netCents: 0, savingsRate: null };
    }
    let spendCents = 0;
    for (const [id, amount] of Object.entries(row.categories)) {
      if (amount === 0 || isNonSpending(id) || isIncome(id)) continue;
      spendCents += amount;
      const series = leafSeries.get(id) ?? new Map<string, number>();
      series.set(row.ym, (series.get(row.ym) ?? 0) + amount);
      leafSeries.set(id, series);
    }
    const incomeCents = row.income_cents;
    const netCents = incomeCents - spendCents;
    return {
      ym: row.ym,
      gap: false,
      spendCents,
      incomeCents,
      netCents,
      savingsRate: incomeCents > 0 ? netCents / incomeCents : null
    };
  });

  const present = months.filter((m) => !m.gap);
  const focus = present.find((m) => m.ym === focusYm) ?? null;
  const previous = [...present].reverse().find((m) => m.ym < focusYm) ?? null;
  const others = present.filter((m) => m.ym !== focusYm);
  const withIncome = others.filter((m) => m.incomeCents > 0);

  const sortedBySpend = [...present].sort((a, b) => b.spendCents - a.spendCents || a.ym.localeCompare(b.ym));

  const groupSeries = new Map<string, { series: Series; leafIds: string[] }>();
  for (const [id, series] of leafSeries) {
    const group = groupOf(id, labels);
    const entry = groupSeries.get(group) ?? { series: new Map<string, number>(), leafIds: [] };
    for (const [ym, amount] of series) entry.series.set(ym, (entry.series.get(ym) ?? 0) + amount);
    entry.leafIds.push(id);
    groupSeries.set(group, entry);
  }

  const groups = [...groupSeries.entries()].map(([group, entry]) => {
    const leaves = entry.leafIds
      .map((id) =>
        buildRow(id, leafOf(id, labels), id, leafSeries.get(id)!, months, focus, previous, baseline, [])
      )
      .sort(byAmount);
    const paintId = leaves[0]?.id ?? group;
    return buildRow(group, group, paintId, entry.series, months, focus, previous, baseline, leaves);
  });
  groups.sort(byAmount);

  return {
    from: report.from,
    to: report.to,
    focusYm,
    baseline,
    months,
    focus,
    previous,
    averageSpendCents: average(others.map((m) => m.spendCents)),
    averageIncomeCents: average(withIncome.map((m) => m.incomeCents)),
    highest: sortedBySpend[0] ?? null,
    lowest: sortedBySpend.length > 1 ? sortedBySpend.at(-1)! : null,
    hasIncome: present.some((m) => m.incomeCents > 0),
    groups
  };
}

/** Largest increases and decreases against the baseline, ignoring changes under the threshold. */
export function biggestMovers(
  trends: Trends,
  limit = 3,
  minCents = 1000
): { up: TrendRow[]; down: TrendRow[] } {
  const rows = trends.groups.filter((row) => row.deltaCents != null && Math.abs(row.deltaCents) >= minCents);
  const up = rows.filter((row) => row.deltaCents! > 0).sort((a, b) => b.deltaCents! - a.deltaCents!);
  const down = rows.filter((row) => row.deltaCents! < 0).sort((a, b) => a.deltaCents! - b.deltaCents!);
  return { up: up.slice(0, limit), down: down.slice(0, limit) };
}

export function formatDeltaRatio(ratio: number | null): string {
  if (ratio == null || !Number.isFinite(ratio)) return '';
  const pct = Math.round(Math.abs(ratio) * 100);
  if (pct === 0) return '0%';
  return `${ratio > 0 ? '+' : '\u2212'}${pct}%`;
}
