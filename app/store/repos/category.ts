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

export function getCategory(db: Db, id: string): StoredCategory | undefined {
  const row = db.prepare(
    `SELECT id, "group", leaf, tier, active, sheet_column FROM category WHERE id = ?`
  ).get(id) as Row | undefined;
  return row ? mapRow(row) : undefined;
}

export function upsertCategory(db: Db, input: StoredCategory): StoredCategory {
  categoryId(input.id);
  const existing = getCategory(db, input.id);
  if (existing) return existing;
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.group,
    input.leaf,
    input.tier,
    input.active ? 1 : 0,
    input.sheetColumn
  );
  return input;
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