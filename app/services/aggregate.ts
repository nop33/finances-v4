import {
  asIncomeCents,
  buildExpencesRow,
  categoryId,
  cents,
  monthsInRange,
  yearMonth,
  type YearMonth
} from '../domain/index.js';
import {
  countRawInMonth,
  getCategory,
  getMonth,
  listAggregateMeta,
  listAggregateMonths,
  listCategories,
  replaceAggregateMonth,
  runInTransaction,
  sheetColumnMap,
  UnknownCategoryError,
  type Db,
  type MonthKind
} from '../store/index.js';
import { resolveStoredMonth } from './resolve.js';

export { UnknownCategoryError };

export type AggregatePutInput = {
  categories: { [categoryId: string]: number };
  note?: string;
};

export type UnmappedBucket = { category: string; amount_cents: number };

export type AggregateMonthView = {
  ym: YearMonth;
  total_cents: number;
  updated_at: string;
  note: string | null;
  categories: { [categoryId: string]: number };
  unmapped: UnmappedBucket[];
};

export type AggregatePutResult = AggregateMonthView & {
  status: 'noop' | 'replaced';
};

export type ReportOrigin = 'aggregate' | 'transactions' | 'gap';

export type ReportPresentMonth = {
  ym: YearMonth;
  origin: 'aggregate' | 'transactions';
  total_cents: number;
  categories: { [categoryId: string]: number };
  unmapped: UnmappedBucket[];
  income_cents: number;
  income: { [categoryId: string]: number };
};

export type ReportGapMonth = {
  ym: YearMonth;
  origin: 'gap';
};

export type ReportMonth = ReportPresentMonth | ReportGapMonth;

export type ReportSeries = {
  category: string;
  by_month: { [ym: string]: number };
};

export type CombinedReport = {
  from: YearMonth;
  to: YearMonth;
  months: ReportMonth[];
  series: ReportSeries[];
};

function categoriesMap(rows: Array<{ category: string; amount: number }>): { [id: string]: number } {
  const out: { [id: string]: number } = {};
  for (const row of rows) out[row.category] = row.amount;
  return out;
}

function unmappedBuckets(
  categories: { [id: string]: number },
  cols: { [categoryId: string]: string }
): UnmappedBucket[] {
  return Object.keys(categories)
    .sort()
    .filter((id) => categories[id] !== 0 && !cols[id])
    .map((id) => ({ category: id, amount_cents: categories[id]! }));
}

function totalOf(categories: { [id: string]: number }): number {
  return cents(Object.values(categories).reduce((sum, amount) => sum + amount, 0));
}

function viewFor(db: Db, ym: string): AggregateMonthView {
  const month = yearMonth(ym);
  const rows = listAggregateMonths(db, month);
  const categories = categoriesMap(rows);
  const meta = listAggregateMeta(db).find((row) => row.ym === month);
  const cols = sheetColumnMap(listCategories(db));
  return {
    ym: month,
    total_cents: totalOf(categories),
    updated_at: meta?.updatedAt ?? '',
    note: meta?.note ?? null,
    categories,
    unmapped: unmappedBuckets(categories, cols)
  };
}

export function putAggregate(
  db: Db,
  ym: string,
  input: AggregatePutInput,
  at: string = new Date().toISOString()
): AggregatePutResult {
  const month = yearMonth(ym);
  const unknown = Object.keys(input.categories)
    .filter((id) => !getCategory(db, id))
    .sort();
  if (unknown.length > 0) throw new UnknownCategoryError(unknown);
  const categories: { [id: string]: number } = {};
  for (const [id, amount] of Object.entries(input.categories)) {
    categories[categoryId(id)] = cents(amount);
  }
  const note = input.note ?? null;
  const replaced = runInTransaction(db, () => replaceAggregateMonth(db, month, categories, note, at).replaced);
  return { status: replaced ? 'replaced' : 'noop', ...viewFor(db, month) };
}

export function listAggregates(db: Db): AggregateMonthView[] {
  const grouped = new Map<string, { [id: string]: number }>();
  for (const row of listAggregateMonths(db)) {
    const map = grouped.get(row.ym) ?? {};
    map[row.category] = row.amount;
    grouped.set(row.ym, map);
  }
  const metaByYm = new Map(listAggregateMeta(db).map((row) => [row.ym, row]));
  const cols = sheetColumnMap(listCategories(db));
  const yms = new Set([...grouped.keys(), ...metaByYm.keys()]);
  return [...yms]
    .sort()
    .map((ym) => {
      const categories = grouped.get(ym) ?? {};
      const meta = metaByYm.get(ym);
      return {
        ym: yearMonth(ym),
        total_cents: totalOf(categories),
        updated_at: meta?.updatedAt ?? '',
        note: meta?.note ?? null,
        categories,
        unmapped: unmappedBuckets(categories, cols)
      };
    });
}

function originOf(db: Db, ym: string): MonthKind | 'gap' {
  const month = getMonth(db, ym);
  if (month?.kind === 'aggregate' || listAggregateMonths(db, ym).length > 0) return 'aggregate';
  if (month?.kind === 'transactional' || countRawInMonth(db, ym) > 0) return 'transactional';
  return 'gap';
}

function incomeMap(rows: Array<{ category: string; amount: number }>): {
  income_cents: number;
  income: { [id: string]: number };
} {
  const income: { [id: string]: number } = {};
  let total = 0;
  for (const row of rows) {
    if (row.amount === 0) continue;
    const amount = asIncomeCents(row.amount);
    income[row.category] = amount;
    total += amount;
  }
  return { income_cents: cents(total), income };
}

function transactionalMonth(db: Db, ym: YearMonth): ReportPresentMonth {
  const view = resolveStoredMonth(db, ym);
  const cols = sheetColumnMap(listCategories(db));
  const exp = buildExpencesRow(view, cols);
  const categories: { [id: string]: number } = {};
  for (const row of view.totals.byCategory) {
    if (row.amount !== 0) categories[row.category] = row.amount;
  }
  return {
    ym,
    origin: 'transactions',
    total_cents: cents(view.totals.counted),
    categories,
    unmapped: exp.unmapped.map((row) => ({
      category: row.category,
      amount_cents: row.amount
    })),
    ...incomeMap(view.incomeTotals.byCategory)
  };
}

function aggregateMonth(db: Db, ym: YearMonth): ReportPresentMonth {
  const view = viewFor(db, ym);
  return {
    ym,
    origin: 'aggregate',
    total_cents: view.total_cents,
    categories: view.categories,
    unmapped: view.unmapped,
    income_cents: 0,
    income: {}
  };
}

function seriesFrom(months: ReportMonth[]): ReportSeries[] {
  const byCategory = new Map<string, { [ym: string]: number }>();
  for (const month of months) {
    if (month.origin === 'gap') continue;
    for (const [category, amount] of Object.entries(month.categories)) {
      if (amount === 0) continue;
      const row = byCategory.get(category) ?? {};
      row[month.ym] = amount;
      byCategory.set(category, row);
    }
  }
  return [...byCategory.keys()].sort().map((category) => ({
    category,
    by_month: byCategory.get(category)!
  }));
}

export function combinedReport(db: Db, from: string, to: string): CombinedReport {
  const start = yearMonth(from);
  const end = yearMonth(to);
  const months: ReportMonth[] = monthsInRange(start, end).map((ym) => {
    const origin = originOf(db, ym);
    if (origin === 'gap') return { ym, origin: 'gap' };
    if (origin === 'aggregate') return aggregateMonth(db, ym);
    return transactionalMonth(db, ym);
  });
  return { from: start, to: end, months, series: seriesFrom(months) };
}
