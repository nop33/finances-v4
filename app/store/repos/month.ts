import type { Db } from '../connection.js';
import type { Month, MonthKind, MonthState } from '../types.js';

type MonthRow = {
  ym: string;
  kind: MonthKind;
  state: MonthState;
  current_version: number;
};

export function getMonth(db: Db, ym: string): Month | undefined {
  const row = db.prepare('SELECT ym, kind, state, current_version FROM month WHERE ym = ?').get(ym) as
    | MonthRow
    | undefined;
  if (!row) return undefined;
  return {
    ym: row.ym,
    kind: row.kind,
    state: row.state,
    currentVersion: row.current_version
  };
}
