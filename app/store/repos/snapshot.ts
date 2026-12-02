import type { Db } from '../connection.js';

export type SnapshotKind = 'nightly' | 'agent';

export type SnapshotLogRow = {
  id: number;
  createdAt: string;
  sha256: string;
  kind: SnapshotKind;
  path: string | null;
};

export type SnapshotAck = {
  sha256: string;
  driveRef: string;
  ackedAt: string;
};

type LogRow = {
  id: number;
  created_at: string;
  sha256: string;
  kind: SnapshotKind;
  path: string | null;
};

type AckRow = {
  sha256: string;
  drive_ref: string;
  acked_at: string;
};

function mapLog(row: LogRow): SnapshotLogRow {
  return {
    id: row.id,
    createdAt: row.created_at,
    sha256: row.sha256,
    kind: row.kind,
    path: row.path
  };
}

function mapAck(row: AckRow): SnapshotAck {
  return { sha256: row.sha256, driveRef: row.drive_ref, ackedAt: row.acked_at };
}

export function listSnapshotLogs(db: Db): SnapshotLogRow[] {
  const rows = db.prepare(
    'SELECT id, created_at, sha256, kind, path FROM snapshot_log ORDER BY id'
  ).all() as LogRow[];
  return rows.map(mapLog);
}

export function insertSnapshotLog(
  db: Db,
  row: { sha256: string; kind: SnapshotKind; path?: string | null; createdAt?: string }
): SnapshotLogRow {
  const createdAt = row.createdAt ?? new Date().toISOString();
  const result = db.prepare(
    'INSERT INTO snapshot_log (created_at, sha256, kind, path) VALUES (?, ?, ?, ?)'
  ).run(createdAt, row.sha256, row.kind, row.path ?? null);
  const stored = db.prepare(
    'SELECT id, created_at, sha256, kind, path FROM snapshot_log WHERE id = ?'
  ).get(Number(result.lastInsertRowid)) as LogRow;
  return mapLog(stored);
}

export function getSnapshotAck(db: Db, sha256: string): SnapshotAck | undefined {
  const row = db.prepare(
    'SELECT sha256, drive_ref, acked_at FROM snapshot_ack WHERE sha256 = ?'
  ).get(sha256) as AckRow | undefined;
  return row ? mapAck(row) : undefined;
}

export function putSnapshotAck(
  db: Db,
  sha256: string,
  driveRef: string
): { noop: boolean; ack: SnapshotAck } {
  const existing = getSnapshotAck(db, sha256);
  if (existing) return { noop: true, ack: existing };
  const ackedAt = new Date().toISOString();
  db.prepare('INSERT INTO snapshot_ack (sha256, drive_ref, acked_at) VALUES (?, ?, ?)').run(
    sha256,
    driveRef,
    ackedAt
  );
  return { noop: false, ack: getSnapshotAck(db, sha256)! };
}
