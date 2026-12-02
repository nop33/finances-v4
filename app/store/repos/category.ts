import { categoryId, type Category } from '../../domain/index.js';
import type { Db } from '../connection.js';
import type { Tier } from '../types.js';

export type StoredCategory = {
  id: string;
  group: string;
  leaf: string;
  tier: Tier;
  active: boolean;
  sheetColumn: string | null;
};

type Row = {
  id: string;
  group: string;
  leaf: string;
  tier: Tier;
  active: number;
  sheet_column: string | null;
};

function mapRow(row: Row): StoredCategory {
  return {
    id: row.id,
    group: row.group,
    leaf: row.leaf,
    tier: row.tier,
    active: row.active === 1,
    sheetColumn: row.sheet_column
  };
}

export function listCategories(db: Db): StoredCategory[] {
  return (
    db.prepare(
      `SELECT id, "group", leaf, tier, active, sheet_column FROM category ORDER BY id`
    ).all() as Row[]
  ).map(mapRow);
}

export function toDomainCategories(rows: readonly StoredCategory[]): Category[] {
  return rows.map((row) => ({
    id: categoryId(row.id),
    group: row.group,
    leaf: row.leaf,
    tier: row.tier,
    active: row.active
  }));
}

export function sheetColumnMap(rows: readonly StoredCategory[]): { [categoryId: string]: string } {
  const cols: { [categoryId: string]: string } = {};
  for (const row of rows) {
    if (row.sheetColumn) cols[row.id] = row.sheetColumn;
  }
  return cols;
}