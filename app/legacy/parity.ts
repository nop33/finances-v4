import { resolveStoredMonth } from '../services/resolve.js';
import { listCategories, openStore } from '../store/index.js';
import { categoryLookup, resolveCategoryId } from './categories.js';
import { oldCategoryTotals, openOldDb } from './old-db.js';

export type CategoryDiff = { category: string; cents: number };

export type MonthParity = {
  month: string;
  pass: boolean;
  oldCents: number;
  newCents: number;
  diffs: CategoryDiff[];
};

export type ParityResult = {
  months: MonthParity[];
  pass: boolean;
};

function mapOldTotals(
  totals: Map<string, number>,
  lookup: ReturnType<typeof categoryLookup>
): Map<string, number> {
  const mapped = new Map<string, number>();
  for (const [name, cents] of totals) {
    const id = resolveCategoryId(name, lookup) ?? name;
    mapped.set(id, (mapped.get(id) ?? 0) + cents);
  }
  return mapped;
}

export function compareMonth(
  oldTotals: Map<string, number>,
  newByCategory: Array<{ category: string; amount: number }>,
  month: string
): MonthParity {
  const newMap = new Map<string, number>();
  for (const row of newByCategory) {
    newMap.set(row.category, (newMap.get(row.category) ?? 0) + row.amount);
  }
  const ids = new Set([...oldTotals.keys(), ...newMap.keys()]);
  const diffs: CategoryDiff[] = [];
  let oldCents = 0;
  let newCents = 0;
  for (const id of [...ids].sort()) {
    const oldVal = oldTotals.get(id) ?? 0;
    const newVal = newMap.get(id) ?? 0;
    oldCents += oldVal;
    newCents += newVal;
    if (oldVal !== newVal) diffs.push({ category: id, cents: newVal - oldVal });
  }
  return { month, pass: diffs.length === 0, oldCents, newCents, diffs };
}

export function formatParityReport(result: ParityResult): string {
  const blocks = result.months.map((row) => {
    const lines = [
      `${row.month} ${row.pass ? 'PASS' : 'FAIL'}`,
      `old_cents ${row.oldCents}`,
      `new_cents ${row.newCents}`
    ];
    for (const diff of row.diffs) lines.push(`${diff.category} ${diff.cents}`);
    return lines.join('\n');
  });
  return `${blocks.join('\n\n')}\n`;
}

export function runParity(opts: { oldPath: string; newPath: string; months: string[] }): ParityResult {
  const old = openOldDb(opts.oldPath);
  const newDb = openStore(opts.newPath);
  try {
    const lookup = categoryLookup(listCategories(newDb));
    const txs = old.listTransactions();
    const splits = old.splitsByTx();
    const months = opts.months.map((month) => {
      const inMonth = txs.filter((tx) => tx.date.startsWith(month));
      const oldTotals = mapOldTotals(oldCategoryTotals(inMonth, splits), lookup);
      const view = resolveStoredMonth(newDb, month);
      return compareMonth(
        oldTotals,
        view.totals.byCategory.map((row) => ({ category: row.category, amount: row.amount })),
        month
      );
    });
    return { months, pass: months.every((row) => row.pass) };
  } finally {
    old.close();
    newDb.close();
  }
}
