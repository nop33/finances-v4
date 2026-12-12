import type { Category, ReportJson } from './api.js';
import { isIncome, isNonSpending } from './buckets.js';

export type TrendSpan = 6 | 12 | 'all';
export type TrendGranularity = 'month' | 'year';
export type TrendChartMode = 'total' | 'essentials';
export type SpendTier = 'need' | 'want' | 'gifting' | 'other';

export const TREND_SPANS: readonly TrendSpan[] = [6, 12, 'all'];
export const TREND_GRANULARITIES: readonly TrendGranularity[] = ['month', 'year'];
export const SPEND_TIERS: readonly SpendTier[] = ['need', 'want', 'gifting', 'other'];

export const SPEND_TIER_LABEL: Record<SpendTier, string> = {
  need: 'Essentials',
  want: 'Life-style',
  gifting: 'Spent on others',
  other: 'Other'
};

export type TrendPeriod = {
  id: string;
  gap: boolean;
  spendCents: number;
  needCents: number;
  wantCents: number;
  giftingCents: number;
  otherCents: number;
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
  byPeriod: Array<{ id: string; cents: number | null }>;
  leaves: TrendRow[];
};

export type Trends = {
  from: string;
  to: string;
  granularity: TrendGranularity;
  focusYm: string;
  focusId: string;
  periods: TrendPeriod[];
  focus: TrendPeriod | null;
  averageSpendCents: number | null;
  averageNeedCents: number | null;
  averageIncomeCents: number | null;
  highest: TrendPeriod | null;
  lowest: TrendPeriod | null;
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

export function isYearPeriod(id: string): boolean {
  return /^\d{4}$/.test(id);
}

export function formatPeriodShort(id: string): string {
  return isYearPeriod(id) ? id : formatMonthShort(id);
}

export function formatPeriodLong(id: string): string {
  return isYearPeriod(id) ? id : formatMonthLong(id);
}

/** Compact period label for tight stat tiles (`Sep 2026` / `2026`). */
export function formatPeriodCompact(id: string): string {
  return isYearPeriod(id) ? id : `${formatMonthShort(id)} ${id.slice(0, 4)}`;
}

export function focusIdFor(focusYm: string, granularity: TrendGranularity): string {
  return granularity === 'year' ? focusYm.slice(0, 4) : focusYm;
}

/** Known month to select when focusing a period (year buckets pick the latest month in that year). */
export function ymForPeriod(
  periodId: string,
  knownYms: readonly string[],
  currentYm: string
): string | null {
  if (!isYearPeriod(periodId)) return knownYms.includes(periodId) ? periodId : null;
  const inYear = knownYms.filter((ym) => ym.startsWith(`${periodId}-`)).sort();
  if (inYear.includes(currentYm)) return currentYm;
  return inYear.at(-1) ?? null;
}

/** Compact franc amount for tight chart labels (no currency). */
export function formatChartValue(cents: number): string {
  const francs = Math.round(cents / 100);
  const sign = francs < 0 ? '\u2212' : '';
  const abs = Math.abs(francs);
  if (abs >= 10_000) return `${sign}${Math.round(abs / 1000)}k`;
  if (abs >= 1000) {
    const rounded = Math.round(abs / 100) / 10;
    const body = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return `${sign}${body}k`;
  }
  return `${sign}${abs}`;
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

function spendTierOf(id: string, labels: Map<string, Category>): SpendTier {
  const tier = labels.get(id)?.tier;
  if (tier === 'need' || tier === 'want' || tier === 'gifting') return tier;
  return 'other';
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

function emptyTiers(): Pick<TrendPeriod, 'needCents' | 'wantCents' | 'giftingCents' | 'otherCents'> {
  return { needCents: 0, wantCents: 0, giftingCents: 0, otherCents: 0 };
}

function addTier(
  buckets: Pick<TrendPeriod, 'needCents' | 'wantCents' | 'giftingCents' | 'otherCents'>,
  tier: SpendTier,
  amount: number
): void {
  if (tier === 'need') buckets.needCents += amount;
  else if (tier === 'want') buckets.wantCents += amount;
  else if (tier === 'gifting') buckets.giftingCents += amount;
  else buckets.otherCents += amount;
}

function foldSeriesToYears(series: Series): Series {
  const out: Series = new Map();
  for (const [ym, amount] of series) {
    const year = ym.slice(0, 4);
    out.set(year, (out.get(year) ?? 0) + amount);
  }
  return out;
}

function toYearPeriods(months: readonly TrendPeriod[]): TrendPeriod[] {
  const byYear = new Map<string, TrendPeriod[]>();
  for (const month of months) {
    const year = month.id.slice(0, 4);
    const list = byYear.get(year) ?? [];
    list.push(month);
    byYear.set(year, list);
  }
  const years: TrendPeriod[] = [];
  for (const [id, rows] of [...byYear.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const present = rows.filter((row) => !row.gap);
    if (present.length === 0) continue;
    const spendCents = present.reduce((sum, row) => sum + row.spendCents, 0);
    const needCents = present.reduce((sum, row) => sum + row.needCents, 0);
    const wantCents = present.reduce((sum, row) => sum + row.wantCents, 0);
    const giftingCents = present.reduce((sum, row) => sum + row.giftingCents, 0);
    const otherCents = present.reduce((sum, row) => sum + row.otherCents, 0);
    const incomeCents = present.reduce((sum, row) => sum + row.incomeCents, 0);
    const netCents = incomeCents - spendCents;
    years.push({
      id,
      gap: false,
      spendCents,
      needCents,
      wantCents,
      giftingCents,
      otherCents,
      incomeCents,
      netCents,
      savingsRate: incomeCents > 0 ? netCents / incomeCents : null
    });
  }
  return years;
}

function buildRow(
  id: string,
  label: string,
  paintId: string,
  series: Series,
  periods: readonly TrendPeriod[],
  focus: TrendPeriod | null,
  leaves: TrendRow[]
): TrendRow {
  const byPeriod = periods.map((period) => ({
    id: period.id,
    cents: period.gap ? null : series.get(period.id) ?? 0
  }));
  const focusCents = focus ? series.get(focus.id) ?? 0 : 0;
  const baselineCents = average(
    periods.filter((period) => !period.gap && period.id !== focus?.id).map((period) => series.get(period.id) ?? 0)
  );
  return { id, label, paintId, focusCents, baselineCents, ...compare(focusCents, baselineCents), byPeriod, leaves };
}

export function periodAmount(period: TrendPeriod, mode: TrendChartMode): number {
  return mode === 'essentials' ? period.needCents : period.spendCents;
}

export function averageAmount(trends: Trends, mode: TrendChartMode): number | null {
  return mode === 'essentials' ? trends.averageNeedCents : trends.averageSpendCents;
}

export function chartExtrema(
  trends: Trends,
  mode: TrendChartMode
): { highest: TrendPeriod | null; lowest: TrendPeriod | null } {
  const present = trends.periods.filter((period) => !period.gap);
  const sorted = [...present].sort(
    (a, b) => periodAmount(b, mode) - periodAmount(a, mode) || a.id.localeCompare(b.id)
  );
  return { highest: sorted[0] ?? null, lowest: sorted.length > 1 ? sorted.at(-1)! : null };
}

export function periodTiers(period: TrendPeriod): Array<{ key: SpendTier; cents: number }> {
  return SPEND_TIERS.map((key) => ({
    key,
    cents:
      key === 'need'
        ? period.needCents
        : key === 'want'
          ? period.wantCents
          : key === 'gifting'
            ? period.giftingCents
            : period.otherCents
  }));
}

export function trendsHasOther(trends: Trends): boolean {
  return trends.periods.some((period) => !period.gap && period.otherCents > 0);
}

export function buildTrends(
  report: ReportJson,
  categories: readonly Category[],
  focusYm: string,
  granularity: TrendGranularity = 'month'
): Trends {
  const labels = new Map(categories.map((row) => [row.id, row]));
  const leafSeries = new Map<string, Series>();
  const months: TrendPeriod[] = report.months.map((row) => {
    if (row.origin === 'gap') {
      return {
        id: row.ym,
        gap: true,
        spendCents: 0,
        ...emptyTiers(),
        incomeCents: 0,
        netCents: 0,
        savingsRate: null
      };
    }
    let spendCents = 0;
    const tiers = emptyTiers();
    for (const [id, amount] of Object.entries(row.categories)) {
      if (amount === 0 || isNonSpending(id) || isIncome(id)) continue;
      spendCents += amount;
      addTier(tiers, spendTierOf(id, labels), amount);
      const series = leafSeries.get(id) ?? new Map<string, number>();
      series.set(row.ym, (series.get(row.ym) ?? 0) + amount);
      leafSeries.set(id, series);
    }
    const incomeCents = row.income_cents;
    const netCents = incomeCents - spendCents;
    return {
      id: row.ym,
      gap: false,
      spendCents,
      ...tiers,
      incomeCents,
      netCents,
      savingsRate: incomeCents > 0 ? netCents / incomeCents : null
    };
  });

  const periods = granularity === 'year' ? toYearPeriods(months) : months;
  const seriesFor = (series: Series): Series => (granularity === 'year' ? foldSeriesToYears(series) : series);
  const focusId = focusIdFor(focusYm, granularity);
  const present = periods.filter((period) => !period.gap);
  const focus = present.find((period) => period.id === focusId) ?? null;
  const others = present.filter((period) => period.id !== focusId);
  const withIncome = others.filter((period) => period.incomeCents > 0);
  const sortedBySpend = [...present].sort((a, b) => b.spendCents - a.spendCents || a.id.localeCompare(b.id));

  const groupSeries = new Map<string, { series: Series; leafIds: string[] }>();
  for (const [id, series] of leafSeries) {
    const folded = seriesFor(series);
    const group = groupOf(id, labels);
    const entry = groupSeries.get(group) ?? { series: new Map<string, number>(), leafIds: [] };
    for (const [key, amount] of folded) entry.series.set(key, (entry.series.get(key) ?? 0) + amount);
    entry.leafIds.push(id);
    groupSeries.set(group, entry);
  }

  const groups = [...groupSeries.entries()].map(([group, entry]) => {
    const leaves = entry.leafIds
      .map((id) =>
        buildRow(id, leafOf(id, labels), id, seriesFor(leafSeries.get(id)!), periods, focus, [])
      )
      .sort(byAmount);
    const paintId = leaves[0]?.id ?? group;
    return buildRow(group, group, paintId, entry.series, periods, focus, leaves);
  });
  groups.sort(byAmount);

  return {
    from: report.from,
    to: report.to,
    granularity,
    focusYm,
    focusId,
    periods,
    focus,
    averageSpendCents: average(others.map((period) => period.spendCents)),
    averageNeedCents: average(others.map((period) => period.needCents)),
    averageIncomeCents: average(withIncome.map((period) => period.incomeCents)),
    highest: sortedBySpend[0] ?? null,
    lowest: sortedBySpend.length > 1 ? sortedBySpend.at(-1)! : null,
    hasIncome: present.some((period) => period.incomeCents > 0),
    groups
  };
}

/** Largest increases and decreases against the average, ignoring changes under the threshold. */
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
