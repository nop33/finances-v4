import type { Db } from '../connection.js';
import { ConflictError, type ImportBatch, type RawTransaction } from '../types.js';

type BatchRow = {
  id: string;
  sha256: string;
  source: string;
  account: string;
  file_name: string;
  received_at: string;
  min_date: string | null;
  max_date: string | null;
  row_count: number;
  parse_report: string | null;
};

type RawRow = {
  id: string;
  source: string;
  account: string;
  booked_on: string;
  merchant_raw: string;
  merchant_key: string;
  merchant_key_version: number;
  description: string | null;
  original_amount_cents: number;
  original_currency: string;
  chf_amount_cents: number;
  fx_status: 'ok' | 'fx_missing';
  fx_rate: number | null;
  fx_as_of: string | null;
  kind_hint: string | null;
  pending: number;
  batch_id: string | null;
  entered_by: 'import' | 'manual';
};

function mapBatch(row: BatchRow): ImportBatch {
  return {
    id: row.id,
    sha256: row.sha256,
    source: row.source,
    account: row.account,
    fileName: row.file_name,
    receivedAt: row.received_at,
    minDate: row.min_date,
    maxDate: row.max_date,
    rowCount: row.row_count,
    parseReport: row.parse_report
  };
}

function mapRaw(row: RawRow): RawTransaction {
  const fx =
    row.fx_status === 'ok' && row.fx_rate != null && row.fx_as_of
      ? { rate: row.fx_rate, asOf: row.fx_as_of }
      : null;
  const tx: RawTransaction = {
    id: row.id,
    source: row.source,
    account: row.account,
    bookedOn: row.booked_on,
    merchantRaw: row.merchant_raw,
    merchantKey: row.merchant_key,
    merchantKeyVersion: row.merchant_key_version,
    original: { amount: row.original_amount_cents, currency: row.original_currency },
    chf: { amount: row.chf_amount_cents, fx, status: row.fx_status },
    pending: row.pending === 1,
    batchId: row.batch_id,
    enteredBy: row.entered_by
  };
  if (row.description != null) tx.description = row.description;
  if (row.kind_hint != null) tx.kindHint = row.kind_hint;
  return tx;
}

function batchContent(row: ImportBatch): string {
  return JSON.stringify({
    id: row.id,
    sha256: row.sha256,
    source: row.source,
    account: row.account,
    fileName: row.fileName,
    receivedAt: row.receivedAt,
    minDate: row.minDate,
    maxDate: row.maxDate,
    rowCount: row.rowCount,
    parseReport: row.parseReport
  });
}

function rawContent(row: RawTransaction): string {
  return JSON.stringify({
    id: row.id,
    source: row.source,
    account: row.account,
    bookedOn: row.bookedOn,
    merchantRaw: row.merchantRaw,
    merchantKey: row.merchantKey,
    merchantKeyVersion: row.merchantKeyVersion,
    description: row.description ?? null,
    original: row.original,
    chf: row.chf,
    kindHint: row.kindHint ?? null,
    pending: row.pending,
    batchId: row.batchId,
    enteredBy: row.enteredBy
  });
}

export function getImportBatch(db: Db, id: string): ImportBatch | undefined {
  const row = db.prepare('SELECT * FROM import_batch WHERE id = ?').get(id) as BatchRow | undefined;
  return row ? mapBatch(row) : undefined;
}

export function getImportBatchBySha256(db: Db, sha256: string): ImportBatch | undefined {
  const row = db.prepare('SELECT * FROM import_batch WHERE sha256 = ?').get(sha256) as BatchRow | undefined;
  return row ? mapBatch(row) : undefined;
}

export function insertImportBatch(db: Db, batch: ImportBatch): ImportBatch {
  const byId = getImportBatch(db, batch.id);
  if (byId) {
    if (batchContent(byId) !== batchContent(batch)) {
      throw new ConflictError(`import_batch conflict: ${batch.id}`);
    }
    return byId;
  }
  const bySha = getImportBatchBySha256(db, batch.sha256);
  if (bySha) {
    if (batchContent(bySha) !== batchContent(batch)) {
      throw new ConflictError(`import_batch sha256 conflict: ${batch.sha256}`);
    }
    return bySha;
  }
  db.prepare(
    `INSERT INTO import_batch (
      id, sha256, source, account, file_name, received_at, min_date, max_date, row_count, parse_report
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    batch.id,
    batch.sha256,
    batch.source,
    batch.account,
    batch.fileName,
    batch.receivedAt,
    batch.minDate,
    batch.maxDate,
    batch.rowCount,
    batch.parseReport
  );
  return batch;
}

export function getRawTransaction(db: Db, id: string): RawTransaction | undefined {
  const row = db.prepare('SELECT * FROM raw_transaction WHERE id = ?').get(id) as RawRow | undefined;
  return row ? mapRaw(row) : undefined;
}

export function insertRawTransaction(db: Db, tx: RawTransaction): RawTransaction {
  const existing = getRawTransaction(db, tx.id);
  if (existing) {
    if (rawContent(existing) !== rawContent(tx)) {
      throw new ConflictError(`raw_transaction conflict: ${tx.id}`);
    }
    return existing;
  }
  db.prepare(
    `INSERT INTO raw_transaction (
      id, source, account, booked_on, merchant_raw, merchant_key, merchant_key_version,
      description, original_amount_cents, original_currency, chf_amount_cents,
      fx_status, fx_rate, fx_as_of, kind_hint, pending, batch_id, entered_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    tx.id,
    tx.source,
    tx.account,
    tx.bookedOn,
    tx.merchantRaw,
    tx.merchantKey,
    tx.merchantKeyVersion,
    tx.description ?? null,
    tx.original.amount,
    tx.original.currency,
    tx.chf.amount,
    tx.chf.status,
    tx.chf.fx?.rate ?? null,
    tx.chf.fx?.asOf ?? null,
    tx.kindHint ?? null,
    tx.pending ? 1 : 0,
    tx.batchId,
    tx.enteredBy
  );
  return tx;
}
