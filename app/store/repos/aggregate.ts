import { categoryId, cents, yearMonth } from '../../domain/index.js';
import type { Db } from '../connection.js';
import { ConflictError, MonthHasTransactionsError } from '../types.js';
import { getMonth, insertMonth } from './month.js';
import { countRawInMonth } from './raw.js';

export type AggregateMonthRow = {
  ym: string;
  category: string;
  amount: number;
};

export type AggregateMeta = {
  ym: string;
  note: string | null;
  updatedAt: string;
};

export type AggregateChange = {
  id: number;
  ym: string;
  recordedAt: string;
  note: string | null;
  categoriesJson: string;
};

type Row = {
  ym: string;
  category_id: string;
  amount_cents: number;
};

type MetaRow = {
  ym: string;
  note: string | null;
  updated_at: string;
};

type ChangeRow = {
  id: number;
  ym: string;
  recorded_at: string;
  note: string | null;
  categories_json: string;
};

function mapRow(row: Row): AggregateMonthRow {
  return {
    ym: row.ym,
    category: row.category_id,
    amount: row.amount_cents
  };
}

export function listAggregateMonths(db: Db, ym?: string): AggregateMonthRow[] {
  if (ym) {
    yearMonth(ym);
    return (
      db.prepare(
        'SELECT ym, category_id, amount_cents FROM aggregate_month WHERE ym = ? ORDER BY category_id'
      ).all(ym) as Row[]
    ).map(mapRow);
  }
  return (
    db.prepare(
      'SELECT ym, category_id, amount_cents FROM aggregate_month ORDER BY ym, category_id'
    ).all() as Row[]
  ).map(mapRow);
}

export function getAggregateMeta(db: Db, ym: string): AggregateMeta | undefined {
  yearMonth(ym);
  const row = db.prepare(
    'SELECT ym, note, updated_at FROM aggregate_meta WHERE ym = ?'
  ).get(ym) as MetaRow | undefined;
  if (!row) return undefined;
  return { ym: row.ym, note: row.note, updatedAt: row.updated_at };
}

export function listAggregateMeta(db: Db): AggregateMeta[] {
  const rows = db.prepare(
    'SELECT ym, note, updated_at FROM aggregate_meta ORDER BY ym'
  ).all() as MetaRow[];
  return rows.map((row) => ({ ym: row.ym, note: row.note, updatedAt: row.updated_at }));
}

export function listAggregateChanges(db: Db, ym?: string): AggregateChange[] {
  const rows = ym
    ? (db.prepare(
        'SELECT id, ym, recorded_at, note, categories_json FROM aggregate_change WHERE ym = ? ORDER BY id'
      ).all(yearMonth(ym)) as ChangeRow[])
    : (db.prepare(
        'SELECT id, ym, recorded_at, note, categories_json FROM aggregate_change ORDER BY id'
      ).all() as ChangeRow[]);
  return rows.map((row) => ({
    id: row.id,
    ym: row.ym,
    recordedAt: row.recorded_at,
    note: row.note,
    categoriesJson: row.categories_json
  }));
}

export function canonicalCategoriesJson(categories: { [id: string]: number }): string {
  const keys = Object.keys(categories).sort();
  const obj: { [id: string]: number } = {};
  for (const key of keys) obj[key] = categories[key]!;
  return JSON.stringify(obj);
}

function assertAcceptsAggregate(db: Db, ym: string): void {
  const existing = getMonth(db, ym);
  if (existing && existing.kind !== 'aggregate') {
    throw new MonthHasTransactionsError(ym);
  }
  if (countRawInMonth(db, ym) > 0) {
    throw new MonthHasTransactionsError(ym);
  }
}

function upsertMeta(db: Db, ym: string, note: string | null, updatedAt: string): void {
  db.prepare(
    `INSERT INTO aggregate_meta (ym, note, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(ym) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`
  ).run(ym, note, updatedAt);
}

function insertChange(
  db: Db,
  ym: string,
  note: string | null,
  categoriesJson: string,
  recordedAt: string
): void {
  db.prepare(
    'INSERT INTO aggregate_change (ym, recorded_at, note, categories_json) VALUES (?, ?, ?, ?)'
  ).run(ym, recordedAt, note, categoriesJson);
}

export function saveAggregateMonth(db: Db, row: AggregateMonthRow): AggregateMonthRow {
  yearMonth(row.ym);
  categoryId(row.category);
  cents(row.amount);
  const existing = getMonth(db, row.ym);
  if (existing && existing.kind !== 'aggregate') {
    throw new ConflictError(`month ${row.ym} is ${existing.kind}`);
  }
  if (countRawInMonth(db, row.ym) > 0) {
    throw new MonthHasTransactionsError(row.ym);
  }
  if (!existing) {
    insertMonth(db, { ym: row.ym, kind: 'aggregate', state: 'open', currentVersion: 0 });
  }
  db.prepare(
    `INSERT INTO aggregate_month (ym, category_id, amount_cents)
     VALUES (?, ?, ?)
     ON CONFLICT(ym, category_id) DO UPDATE SET amount_cents = excluded.amount_cents`
  ).run(row.ym, row.category, row.amount);
  return row;
}

export function replaceAggregateMonth(
  db: Db,
  ym: string,
  categories: { [id: string]: number },
  note: string | null,
  at: string
): { replaced: boolean } {
  yearMonth(ym);
  for (const [id, amount] of Object.entries(categories)) {
    categoryId(id);
    cents(amount);
  }
  assertAcceptsAggregate(db, ym);
  const json = canonicalCategoriesJson(categories);
  const meta = getAggregateMeta(db, ym);
  const existing = listAggregateMonths(db, ym);
  const existingMap: { [id: string]: number } = {};
  for (const row of existing) existingMap[row.category] = row.amount;
  const same =
    Boolean(meta) &&
    canonicalCategoriesJson(existingMap) === json &&
    (meta?.note ?? null) === note;
  if (same) return { replaced: false };

  const month = getMonth(db, ym);
  if (!month) {
    insertMonth(db, { ym, kind: 'aggregate', state: 'open', currentVersion: 0 });
  }
  db.prepare('DELETE FROM aggregate_month WHERE ym = ?').run(ym);
  const insert = db.prepare(
    'INSERT INTO aggregate_month (ym, category_id, amount_cents) VALUES (?, ?, ?)'
  );
  for (const [id, amount] of Object.entries(categories)) {
    insert.run(ym, id, amount);
  }
  upsertMeta(db, ym, note, at);
  insertChange(db, ym, note, json, at);
  return { replaced: true };
}
