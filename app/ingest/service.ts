import { createHash } from 'node:crypto';
import { cents, isoDate, yearMonth } from '../domain/index.js';
import { ParseError, detectFormat, parseExport } from '../parsers/index.js';
import { collapseMerchantWhitespace, stripBom } from '../parsers/text.js';
import type { ParsedRow } from '../parsers/types.js';
import type { Db } from '../store/connection.js';
import { runInTransaction } from '../store/connection.js';
import {
  assertMonthNotAggregate,
  assertMonthOpen,
  getImportBatchBySha256,
  getRawTransaction,
  insertImportBatch,
  insertImportBatchDates,
  insertRawTransaction,
  isMonthClosed,
  listFxMissing,
  listRawBySourceAccount,
  updateRawTransaction
} from '../store/index.js';
import type { FxRate, ImportBatch, RawTransaction } from '../store/types.js';
import { applyRateWrites, convertOriginal, resolveRate, withChf, type FxPort } from './fx.js';
import { isBeforeHistoryStart } from './history.js';
import { MERCHANT_KEY_VERSION, assignIds, assignTxId, merchantKeyOf, repairRow } from './ids.js';
import { applyPendingSupersede, findUniquePendingSupersede, reconcilePending } from './reconcile.js';

export type { FxPort } from './fx.js';

export type IngestFile = {
  name: string;
  bytes: Uint8Array | Buffer;
  me?: string;
};

export type ParseRejection = { row: number; message: string };

export type IngestFileResult =
  | { fileName: string; status: 'duplicate_batch'; sha256: string }
  | { fileName: string; status: 'rejected'; error: ParseRejection }
  | {
      fileName: string;
      status: 'accepted';
      sha256: string;
      batchId: string;
      new: number;
      unchanged: number;
      updated: number;
      rejected_closed_month: number;
      disappeared: number;
      skipped_before_history: number;
    };

export type ManualEntry = {
  source?: string;
  account?: string;
  bookedOn: string;
  merchantRaw?: string;
  item?: string;
  description?: string;
  amount: number;
  currency?: string;
  kindHint?: string;
  category?: string;
  note?: string;
};

function resolveManualLabels(input: ManualEntry): { merchantRaw: string; description?: string } {
  const item = collapseMerchantWhitespace(input.item ?? '');
  const merchant = collapseMerchantWhitespace(input.merchantRaw ?? '');
  const merchantRaw = merchant || item;
  if (!merchantRaw) throw new Error('empty merchant');
  const explicit = input.description ? collapseMerchantWhitespace(input.description) : '';
  const note = input.note ? collapseMerchantWhitespace(input.note) : '';
  let description = explicit;
  if (!description && merchant && item && item !== merchantRaw) description = item;
  if (!description && note && !input.category) description = note;
  return description ? { merchantRaw, description } : { merchantRaw };
}

function sha256Hex(bytes: Uint8Array | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function asBuffer(bytes: Uint8Array | Buffer): Buffer {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
}

function monthOf(bookedOn: string): string {
  return yearMonth(bookedOn.slice(0, 7));
}

function isClosedMonth(db: Db, bookedOn: string): boolean {
  return isMonthClosed(db, monthOf(bookedOn));
}

function sourceFromRows(rows: ParsedRow[], fileName: string, bytes: Buffer): string {
  if (rows[0]) return rows[0].source;
  const format = detectFormat(bytes, fileName);
  if (format === 'revolut-csv' || format === 'revolut-xlsx') return 'revolut';
  if (format === 'unknown') return 'unknown';
  return format;
}

function accountFromRows(rows: ParsedRow[]): string {
  const accounts = [...new Set(rows.map((row) => row.account))];
  return accounts.length === 1 ? (accounts[0] ?? '') : '';
}

function parseFile(file: IngestFile, buf: Buffer): ParsedRow[] {
  const format = detectFormat(buf, file.name);
  if (format === 'revolut-xlsx') {
    return parseExport(buf, { filename: file.name, me: file.me }).map(repairRow);
  }
  return parseExport(stripBom(buf.toString('utf8')), { filename: file.name, me: file.me }).map(repairRow);
}

function toRaw(
  id: string,
  row: ParsedRow,
  batchId: string | null,
  enteredBy: 'import' | 'manual',
  chf: RawTransaction['chf']
): RawTransaction {
  const tx: RawTransaction = {
    id,
    source: row.source,
    account: row.account,
    bookedOn: isoDate(row.date),
    merchantRaw: row.merchantRaw,
    merchantKey: merchantKeyOf(row.merchantRaw),
    merchantKeyVersion: MERCHANT_KEY_VERSION,
    original: { amount: cents(row.originalAmountCents), currency: row.originalCurrency },
    chf,
    pending: row.pending,
    batchId,
    enteredBy
  };
  if (row.description) tx.description = row.description;
  if (row.kindHint) tx.kindHint = row.kindHint;
  return tx;
}

function mergeExisting(existing: RawTransaction, incoming: RawTransaction): RawTransaction {
  return {
    ...incoming,
    batchId: existing.batchId,
    enteredBy: existing.enteredBy,
    merchantKey: existing.merchantKey,
    merchantKeyVersion: existing.merchantKeyVersion,
    chf: existing.chf.status === 'ok' ? existing.chf : incoming.chf
  };
}

function sameStored(a: RawTransaction, b: RawTransaction): boolean {
  return (
    a.id === b.id &&
    a.source === b.source &&
    a.account === b.account &&
    a.bookedOn === b.bookedOn &&
    a.merchantRaw === b.merchantRaw &&
    a.merchantKey === b.merchantKey &&
    a.merchantKeyVersion === b.merchantKeyVersion &&
    (a.description ?? '') === (b.description ?? '') &&
    a.original.amount === b.original.amount &&
    a.original.currency === b.original.currency &&
    a.chf.amount === b.chf.amount &&
    a.chf.status === b.chf.status &&
    (a.chf.fx?.rate ?? null) === (b.chf.fx?.rate ?? null) &&
    (a.chf.fx?.asOf ?? null) === (b.chf.fx?.asOf ?? null) &&
    (a.kindHint ?? '') === (b.kindHint ?? '') &&
    a.pending === b.pending &&
    a.batchId === b.batchId &&
    a.enteredBy === b.enteredBy
  );
}

function upsertRow(db: Db, incoming: RawTransaction): 'new' | 'unchanged' | 'updated' {
  const existing = getRawTransaction(db, incoming.id);
  if (!existing) {
    insertRawTransaction(db, incoming);
    return 'new';
  }
  const merged = mergeExisting(existing, incoming);
  if (sameStored(existing, merged)) return 'unchanged';
  updateRawTransaction(db, merged);
  return 'updated';
}

function countDisappeared(
  db: Db,
  assigned: Array<{ row: ParsedRow; id: string }>,
  presentIds: Set<string>
): number {
  const groups = new Map<string, Set<string>>();
  for (const item of assigned) {
    const key = `${item.row.source}\0${item.row.account}`;
    const dates = groups.get(key) ?? new Set<string>();
    dates.add(item.row.date);
    groups.set(key, dates);
  }
  let disappeared = 0;
  for (const [key, dates] of groups) {
    const sep = key.indexOf('\0');
    const source = key.slice(0, sep);
    const account = key.slice(sep + 1);
    for (const tx of listRawBySourceAccount(db, source, account)) {
      if (tx.enteredBy !== 'import') continue;
      if (!dates.has(tx.bookedOn)) continue;
      if (presentIds.has(tx.id)) continue;
      disappeared++;
    }
  }
  return disappeared;
}

export async function ingestFile(db: Db, file: IngestFile, fx: FxPort): Promise<IngestFileResult> {
  const buf = asBuffer(file.bytes);
  const digest = sha256Hex(buf);
  if (getImportBatchBySha256(db, digest)) {
    return { fileName: file.name, status: 'duplicate_batch', sha256: digest };
  }

  let parsed: ParsedRow[];
  try {
    parsed = parseFile(file, buf);
  } catch (err) {
    if (err instanceof ParseError) {
      return { fileName: file.name, status: 'rejected', error: { row: err.row, message: err.message } };
    }
    const message = err instanceof Error ? err.message : String(err);
    return { fileName: file.name, status: 'rejected', error: { row: 1, message } };
  }

  const skipped_before_history = parsed.filter((row) => isBeforeHistoryStart(row.date)).length;
  const kept = parsed.filter((row) => !isBeforeHistoryStart(row.date));
  const assigned = await assignIds(kept);
  const presentIds = new Set(assigned.map((item) => item.id));
  const memo = new Map<string, FxRate | null>();
  const pendingRates: FxRate[] = [];
  const prepared: Array<{ incoming: RawTransaction; closed: boolean }> = [];

  for (const item of assigned) {
    const closed = isClosedMonth(db, item.row.date);
    const rate = closed
      ? null
      : await resolveRate(db, fx, item.row.date, item.row.originalCurrency, memo, pendingRates);
    prepared.push({
      incoming: toRaw(
        item.id,
        item.row,
        digest,
        'import',
        convertOriginal(item.row.originalAmountCents, item.row.originalCurrency, rate)
      ),
      closed
    });
  }

  const dates = [...new Set(kept.map((row) => row.date))].sort();
  const months = [...new Set(dates.map((date) => monthOf(date)))].sort();
  for (const ym of months) assertMonthNotAggregate(db, ym);
  const stats = {
    new: 0,
    unchanged: 0,
    updated: 0,
    rejected_closed_month: 0,
    disappeared: 0,
    skipped_before_history
  };

  runInTransaction(db, () => {
    if (getImportBatchBySha256(db, digest)) return;
    for (const ym of months) assertMonthNotAggregate(db, ym);
    applyRateWrites(db, pendingRates);
    const batch: ImportBatch = {
      id: digest,
      sha256: digest,
      source: sourceFromRows(parsed, file.name, buf),
      account: accountFromRows(parsed),
      fileName: file.name,
      receivedAt: new Date().toISOString(),
      minDate: dates[0] ?? null,
      maxDate: dates[dates.length - 1] ?? null,
      rowCount: parsed.length,
      parseReport: null
    };
    insertImportBatch(db, batch);
    insertImportBatchDates(db, batch.id, dates);

    const posted: RawTransaction[] = [];
    const seenIds = new Set(presentIds);
    const usedPending = new Set<string>();
    for (const item of prepared) {
      if (item.closed) {
        stats.rejected_closed_month++;
        continue;
      }
      if (!item.incoming.pending && !getRawTransaction(db, item.incoming.id)) {
        const match = findUniquePendingSupersede(db, item.incoming, seenIds, usedPending);
        if (match) {
          usedPending.add(match.id);
          seenIds.add(match.id);
          const superseded = applyPendingSupersede(match, item.incoming);
          updateRawTransaction(db, superseded);
          stats.updated++;
          posted.push(superseded);
          continue;
        }
      }
      const kind = upsertRow(db, item.incoming);
      stats[kind]++;
      const stored = getRawTransaction(db, item.incoming.id);
      if (stored && !stored.pending) posted.push(stored);
    }

    reconcilePending(db, posted);
    stats.disappeared = countDisappeared(db, assigned, seenIds);
    db.prepare('UPDATE import_batch SET parse_report = ? WHERE id = ?').run(
      JSON.stringify(stats),
      digest
    );
  });

  return {
    fileName: file.name,
    status: 'accepted',
    sha256: digest,
    batchId: digest,
    ...stats
  };
}

export async function ingestFiles(db: Db, files: IngestFile[], fx: FxPort): Promise<IngestFileResult[]> {
  const results: IngestFileResult[] = [];
  for (const file of files) {
    results.push(await ingestFile(db, file, fx));
  }
  await fillMissingFx(db, fx);
  return results;
}

export async function fillMissingFx(
  db: Db,
  fx: FxPort
): Promise<{ filled: number; stillMissing: number }> {
  const missing = listFxMissing(db);
  const memo = new Map<string, FxRate | null>();
  const pendingRates: FxRate[] = [];
  const updates: RawTransaction[] = [];
  for (const tx of missing) {
    const rate = await resolveRate(db, fx, tx.bookedOn, tx.original.currency, memo, pendingRates);
    const converted = convertOriginal(tx.original.amount, tx.original.currency, rate);
    if (converted.status !== 'ok') continue;
    updates.push(withChf(tx, converted));
  }
  runInTransaction(db, () => {
    applyRateWrites(db, pendingRates);
    for (const tx of updates) updateRawTransaction(db, tx);
  });
  return { filled: updates.length, stillMissing: listFxMissing(db).length };
}

export async function addManualEntry(db: Db, input: ManualEntry, fx: FxPort): Promise<RawTransaction> {
  const bookedOn = isoDate(input.bookedOn);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new Error('invalid amount');
  const amount = cents(input.amount);
  const labels = resolveManualLabels(input);
  const merchantRaw = labels.merchantRaw;
  const currency = (input.currency ?? 'CHF').toUpperCase();
  const source = input.source ?? 'manual';
  const account = input.account ?? '';
  assertMonthNotAggregate(db, monthOf(bookedOn));
  assertMonthOpen(db, monthOf(bookedOn));
  const ordinal =
    listRawBySourceAccount(db, source, account).filter(
      (tx) =>
        tx.bookedOn === bookedOn &&
        tx.merchantRaw === merchantRaw &&
        tx.original.amount === amount &&
        tx.original.currency === currency
    ).length + 1;
  const id = await assignTxId({ source, account, bookedOn, merchantRaw, amount, currency }, ordinal);
  const memo = new Map<string, FxRate | null>();
  const pendingRates: FxRate[] = [];
  const rate = await resolveRate(db, fx, bookedOn, currency, memo, pendingRates);
  const tx: RawTransaction = {
    id,
    source,
    account,
    bookedOn,
    merchantRaw,
    merchantKey: merchantKeyOf(merchantRaw),
    merchantKeyVersion: MERCHANT_KEY_VERSION,
    original: { amount, currency },
    chf: convertOriginal(amount, currency, rate),
    pending: false,
    batchId: null,
    enteredBy: 'manual'
  };
  if (labels.description) tx.description = labels.description;
  if (input.kindHint) tx.kindHint = input.kindHint;
  runInTransaction(db, () => {
    applyRateWrites(db, pendingRates);
    insertRawTransaction(db, tx);
  });
  return tx;
}
