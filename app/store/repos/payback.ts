import { createHash } from 'node:crypto';
import { cents, type Cents, type PaybackLink, type TxId, txId } from '../../domain/index.js';
import type { Db } from '../connection.js';

type Row = {
  id: string;
  repayment_tx_id: string;
  outflow_tx_id: string;
  outflow_part: number;
  amount_cents: number;
  created_at: string;
};

export type StoredPaybackLink = {
  id: string;
  repaymentTxId: string;
  outflowTxId: string;
  outflowPart: number;
  amount: number;
  createdAt: string;
};

export function paybackLinkId(repaymentTxId: string, outflowTxId: string, outflowPart: number): string {
  return createHash('sha256')
    .update(`payback:${repaymentTxId}:${outflowTxId}:${outflowPart}`)
    .digest('hex')
    .slice(0, 32);
}

function mapRow(row: Row): StoredPaybackLink {
  return {
    id: row.id,
    repaymentTxId: row.repayment_tx_id,
    outflowTxId: row.outflow_tx_id,
    outflowPart: row.outflow_part,
    amount: row.amount_cents,
    createdAt: row.created_at
  };
}

export function toDomainPaybacks(rows: readonly StoredPaybackLink[]): PaybackLink[] {
  return rows.map((row) => ({
    id: row.id,
    repaymentTxId: txId(row.repaymentTxId),
    outflowTxId: txId(row.outflowTxId),
    outflowPart: row.outflowPart,
    amount: cents(row.amount)
  }));
}

export function listPaybackLinks(db: Db): StoredPaybackLink[] {
  return (
    db.prepare(
      `SELECT id, repayment_tx_id, outflow_tx_id, outflow_part, amount_cents, created_at
       FROM payback_link ORDER BY id`
    ).all() as Row[]
  ).map(mapRow);
}

export function getPaybackLink(db: Db, id: string): StoredPaybackLink | undefined {
  const row = db.prepare(
    `SELECT id, repayment_tx_id, outflow_tx_id, outflow_part, amount_cents, created_at
     FROM payback_link WHERE id = ?`
  ).get(id) as Row | undefined;
  return row ? mapRow(row) : undefined;
}

export function savePaybackLink(
  db: Db,
  input: {
    repaymentTxId: string;
    outflowTxId: string;
    outflowPart: number;
    amount: number;
    createdAt?: string;
  }
): { link: StoredPaybackLink; created: boolean } {
  const id = paybackLinkId(input.repaymentTxId, input.outflowTxId, input.outflowPart);
  const existing = getPaybackLink(db, id);
  if (existing) return { link: existing, created: false };
  const createdAt = input.createdAt ?? new Date().toISOString();
  db.prepare(
    `INSERT INTO payback_link (
      id, repayment_tx_id, outflow_tx_id, outflow_part, amount_cents, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, input.repaymentTxId, input.outflowTxId, input.outflowPart, input.amount, createdAt);
  return {
    link: {
      id,
      repaymentTxId: input.repaymentTxId,
      outflowTxId: input.outflowTxId,
      outflowPart: input.outflowPart,
      amount: input.amount,
      createdAt
    },
    created: true
  };
}

export function deletePaybackLink(db: Db, id: string): boolean {
  const result = db.prepare('DELETE FROM payback_link WHERE id = ?').run(id);
  return result.changes > 0;
}

export function deletePaybackLinksForTx(db: Db, txIdValue: TxId | string): void {
  db.prepare('DELETE FROM payback_link WHERE repayment_tx_id = ? OR outflow_tx_id = ?').run(
    txIdValue,
    txIdValue
  );
}

export function deletePaybackLinksForOutflowPart(db: Db, outflowTxId: string, outflowPart: number): void {
  db.prepare('DELETE FROM payback_link WHERE outflow_tx_id = ? AND outflow_part = ?').run(
    outflowTxId,
    outflowPart
  );
}

export function pruneOutflowPaybacks(db: Db, outflowTxId: string, keepParts: ReadonlySet<number>): void {
  const rows = (
    db.prepare('SELECT outflow_part FROM payback_link WHERE outflow_tx_id = ?').all(outflowTxId) as Array<{
      outflow_part: number;
    }>
  );
  for (const row of rows) {
    if (!keepParts.has(row.outflow_part)) {
      deletePaybackLinksForOutflowPart(db, outflowTxId, row.outflow_part);
    }
  }
}

export function remainingRepayment(db: Db, txIdValue: string, amountCents: number): Cents {
  const row = db.prepare(
    'SELECT COALESCE(SUM(amount_cents), 0) AS n FROM payback_link WHERE repayment_tx_id = ?'
  ).get(txIdValue) as { n: number };
  return cents(Math.max(0, Math.abs(amountCents) - row.n));
}

export function remainingOutflowPart(db: Db, outflowTxId: string, outflowPart: number, owed: number): Cents {
  const row = db.prepare(
    `SELECT COALESCE(SUM(amount_cents), 0) AS n
     FROM payback_link WHERE outflow_tx_id = ? AND outflow_part = ?`
  ).get(outflowTxId, outflowPart) as { n: number };
  return cents(Math.max(0, owed - row.n));
}
