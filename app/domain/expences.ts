import { isIncome } from './buckets.js';
import type { CategoryId } from './ids.js';
import { cents, type Cents } from './money.js';
import { buildLedger, totalsFromLines, type LedgerLine } from './ledger.js';

export type SheetColumnMap = { readonly [categoryId: string]: string };

export type ExpencesRow = {
  cells: { [sheetColumn: string]: Cents };
  unmapped: Array<{ category: CategoryId; amount: Cents }>;
};

export function buildExpencesRow(
  v: { lines: readonly LedgerLine[] },
  cols: SheetColumnMap
): ExpencesRow {
  const totals = totalsFromLines(buildLedger(v));
  const cells: { [sheetColumn: string]: Cents } = {};
  const seen = new Set<string>();
  for (const column of Object.values(cols)) {
    if (seen.has(column)) continue;
    seen.add(column);
    cells[column] = cents(0);
  }

  const unmappedMap = new Map<string, number>();
  for (const row of totals.byCategory) {
    if (isIncome(row.category)) continue;
    const column = cols[row.category];
    if (column) {
      cells[column] = cents((cells[column] ?? 0) + row.amount);
    } else if (row.amount !== 0) {
      unmappedMap.set(row.category, (unmappedMap.get(row.category) ?? 0) + row.amount);
    }
  }

  const unmapped = [...unmappedMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([category, amount]) => ({ category: category as CategoryId, amount: cents(amount) }));

  return { cells, unmapped };
}
