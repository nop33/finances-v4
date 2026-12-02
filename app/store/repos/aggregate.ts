import { categoryId, cents, yearMonth } from '../../domain/index.js';
import type { Db } from '../connection.js';
import { ConflictError } from '../types.js';
import { getMonth, insertMonth } from './month.js';

export type AggregateMonthRow = {
  ym: string;
  category: string;
  amount: number;
};

type Row = {
  ym: string;
  category_id: string;
  amount_cents: number;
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

export function saveAggregateMonth(db: Db, row: AggregateMonthRow): AggregateMonthRow {
  yearMonth(row.ym);
  categoryId(row.category);
  cents(row.amount);
  const existing = getMonth(db, row.ym);
  if (existing && existing.kind !== 'aggregate') {
    throw new ConflictError(`month ${row.ym} is ${existing.kind}`);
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