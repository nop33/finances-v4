import { yearMonth } from '../../domain/index.js';
import type { Db } from '../connection.js';
import { getMonth } from './month.js';

export type MirrorAck = {
  ym: string;
  version: number;
  hash: string;
  ackedAt: string;
};

type Row = {
  ym: string;
  version: number;
  hash: string;
  acked_at: string;
};

function mapRow(row: Row): MirrorAck {
  return { ym: row.ym, version: row.version, hash: row.hash, ackedAt: row.acked_at };
}

export function getMirrorAck(db: Db, ym: string): MirrorAck | undefined {
  yearMonth(ym);
  const row = db.prepare(
    'SELECT ym, version, hash, acked_at FROM mirror_ack WHERE ym = ?'
  ).get(ym) as Row | undefined;
  return row ? mapRow(row) : undefined;
}

export function putMirrorAck(
  db: Db,
  ym: string,
  version: number,
  hash: string
): { noop: boolean; ack: MirrorAck } {
  yearMonth(ym);
  if (!getMonth(db, ym)) throw new Error(`month not found: ${ym}`);
  const existing = getMirrorAck(db, ym);
  if (existing && existing.version === version && existing.hash === hash) {
    return { noop: true, ack: existing };
  }
  const ackedAt = new Date().toISOString();
  if (existing) {
    db.prepare('UPDATE mirror_ack SET version = ?, hash = ?, acked_at = ? WHERE ym = ?').run(
      version,
      hash,
      ackedAt,
      ym
    );
  } else {
    db.prepare('INSERT INTO mirror_ack (ym, version, hash, acked_at) VALUES (?, ?, ?, ?)').run(
      ym,
      version,
      hash,
      ackedAt
    );
  }
  return { noop: false, ack: getMirrorAck(db, ym)! };
}
