import { yearMonth } from '../../domain/index.js';
import type { Db } from '../connection.js';
import { ConflictError, type Month, type MonthKind, type MonthState } from '../types.js';

type MonthRow = {
  ym: string;
  kind: MonthKind;
  state: MonthState;
  current_version: number;
};

function mapMonth(row: MonthRow): Month {
  return {
    ym: row.ym,
    kind: row.kind,
    state: row.state,
    currentVersion: row.current_version
  };
}

export function getMonth(db: Db, ym: string): Month | undefined {
  const row = db.prepare('SELECT ym, kind, state, current_version FROM month WHERE ym = ?').get(ym) as
    | MonthRow
    | undefined;
  return row ? mapMonth(row) : undefined;
}

export function listMonths(db: Db): Month[] {
  const rows = db.prepare(
    'SELECT ym, kind, state, current_version FROM month ORDER BY ym'
  ).all() as MonthRow[];
  return rows.map(mapMonth);
}

export function insertMonth(db: Db, month: Month): Month {
  yearMonth(month.ym);
  if (month.kind !== 'transactional' && month.kind !== 'aggregate') {
    throw new Error(`invalid month kind: ${month.kind}`);
  }
  if (month.state !== 'open' && month.state !== 'closed') {
    throw new Error(`invalid month state: ${month.state}`);
  }
  const existing = getMonth(db, month.ym);
  if (existing) {
    if (existing.kind !== month.kind) {
      throw new ConflictError(`month ${month.ym} is ${existing.kind}`);
    }
    return existing;
  }
  db.prepare('INSERT INTO month (ym, kind, state, current_version) VALUES (?, ?, ?, ?)').run(
    month.ym,
    month.kind,
    month.state,
    month.currentVersion
  );
  return month;
}
