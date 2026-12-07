import { transferPairKey } from '../../domain/index.js';
import type { Db } from '../connection.js';

export type StoredTransferLink = {
  id: string;
  a: string;
  b: string;
  suppressed: boolean;
  createdAt: string;
};

type Row = {
  id: string;
  a: string;
  b: string;
  suppressed: number;
  created_at: string;
};

function ordered(a: string, b: string): { a: string; b: string; id: string } {
  const [left, right] = a < b ? [a, b] : [b, a];
  return { a: left, b: right, id: transferPairKey(left, right) };
}

function mapRow(row: Row): StoredTransferLink {
  return {
    id: row.id,
    a: row.a,
    b: row.b,
    suppressed: row.suppressed === 1,
    createdAt: row.created_at
  };
}

export function listSuppressedPairKeys(db: Db): Set<string> {
  const rows = db.prepare(
    `SELECT a, b FROM self_transfer_link WHERE suppressed = 1`
  ).all() as Array<{ a: string; b: string }>;
  return new Set(rows.map((row) => transferPairKey(row.a, row.b)));
}

export function getActiveLinkForTx(db: Db, txId: string): StoredTransferLink | undefined {
  const row = db.prepare(
    `SELECT id, a, b, suppressed, created_at
     FROM self_transfer_link
     WHERE suppressed = 0 AND (a = ? OR b = ?)
     ORDER BY id
     LIMIT 1`
  ).get(txId, txId) as Row | undefined;
  return row ? mapRow(row) : undefined;
}

export function upsertActiveLink(db: Db, a: string, b: string): StoredTransferLink {
  const pair = ordered(a, b);
  const existing = db.prepare(
    `SELECT id, a, b, suppressed, created_at FROM self_transfer_link WHERE id = ?`
  ).get(pair.id) as Row | undefined;
  if (existing) return mapRow(existing);
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO self_transfer_link (id, a, b, suppressed, created_at) VALUES (?, ?, ?, 0, ?)`
  ).run(pair.id, pair.a, pair.b, createdAt);
  return { id: pair.id, a: pair.a, b: pair.b, suppressed: false, createdAt };
}

export function suppressLinkForTx(db: Db, txId: string): void {
  db.prepare(
    `UPDATE self_transfer_link SET suppressed = 1 WHERE a = ? OR b = ?`
  ).run(txId, txId);
}
