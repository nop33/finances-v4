import { yearMonth } from '../../domain/index.js';
import type { Db } from '../connection.js';
import {
  ConflictError,
  MonthClosedError,
  MonthIsAggregateError,
  type Month,
  type MonthClose,
  type MonthKind,
  type MonthState
} from '../types.js';

type MonthRow = {
  ym: string;
  kind: MonthKind;
  state: MonthState;
  current_version: number;
};

type MonthCloseRow = {
  ym: string;
  version: number;
  closed_at: string;
  ledger_hash: string;
  total: number;
  line_count: number;
  reopened_at: string | null;
  reopen_reason: string | null;
};

function mapMonth(row: MonthRow): Month {
  return {
    ym: row.ym,
    kind: row.kind,
    state: row.state,
    currentVersion: row.current_version
  };
}

function mapClose(row: MonthCloseRow): MonthClose {
  return {
    ym: row.ym,
    version: row.version,
    closedAt: row.closed_at,
    ledgerHash: row.ledger_hash,
    total: row.total,
    lineCount: row.line_count,
    reopenedAt: row.reopened_at,
    reopenReason: row.reopen_reason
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

export function isMonthClosed(db: Db, ym: string): boolean {
  return getMonth(db, yearMonth(ym))?.state === 'closed';
}

export function assertMonthOpen(db: Db, ym: string): void {
  const month = yearMonth(ym);
  if (isMonthClosed(db, month)) throw new MonthClosedError(month);
}

export function isMonthAggregate(db: Db, ym: string): boolean {
  return getMonth(db, yearMonth(ym))?.kind === 'aggregate';
}

export function assertMonthNotAggregate(db: Db, ym: string): void {
  const month = yearMonth(ym);
  if (isMonthAggregate(db, month)) throw new MonthIsAggregateError(month);
}

export function setMonthState(db: Db, ym: string, state: MonthState, currentVersion: number): Month {
  yearMonth(ym);
  if (state !== 'open' && state !== 'closed') {
    throw new Error(`invalid month state: ${state}`);
  }
  const result = db.prepare('UPDATE month SET state = ?, current_version = ? WHERE ym = ?').run(
    state,
    currentVersion,
    ym
  );
  if (result.changes === 0) throw new Error(`month not found: ${ym}`);
  return getMonth(db, ym)!;
}

export function insertMonthClose(db: Db, row: MonthClose): MonthClose {
  yearMonth(row.ym);
  db.prepare(
    `INSERT INTO month_close (
      ym, version, closed_at, ledger_hash, total, line_count, reopened_at, reopen_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.ym,
    row.version,
    row.closedAt,
    row.ledgerHash,
    row.total,
    row.lineCount,
    row.reopenedAt,
    row.reopenReason
  );
  return row;
}

export function listMonthCloses(db: Db, ym: string): MonthClose[] {
  yearMonth(ym);
  const rows = db.prepare(
    `SELECT ym, version, closed_at, ledger_hash, total, line_count, reopened_at, reopen_reason
     FROM month_close WHERE ym = ? ORDER BY version`
  ).all(ym) as MonthCloseRow[];
  return rows.map(mapClose);
}

export function getLatestMonthClose(db: Db, ym: string): MonthClose | undefined {
  yearMonth(ym);
  const row = db.prepare(
    `SELECT ym, version, closed_at, ledger_hash, total, line_count, reopened_at, reopen_reason
     FROM month_close WHERE ym = ? ORDER BY version DESC LIMIT 1`
  ).get(ym) as MonthCloseRow | undefined;
  return row ? mapClose(row) : undefined;
}

export function reopenLatestMonthClose(
  db: Db,
  ym: string,
  reason: string,
  reopenedAt: string
): MonthClose | undefined {
  yearMonth(ym);
  const latest = getLatestMonthClose(db, ym);
  if (!latest) return undefined;
  db.prepare(
    'UPDATE month_close SET reopened_at = ?, reopen_reason = ? WHERE ym = ? AND version = ?'
  ).run(reopenedAt, reason, ym, latest.version);
  return getLatestMonthClose(db, ym);
}
