import { BANK_SOURCES, DB } from './db.js';
import { FxConverter } from './fx.js';
import { Transaction, ParsedTransaction } from './types.js';
import { importTransactionId, repairMojibake } from './parsers/utils.js';
import { loadExcludeRules, shouldExclude } from './exclude.js';

export type ImportStats = { new: number; unchanged: number; converted: number; feeRows: number };

export const SWISSCARD_PENDING_MATCH_DAYS = 4;

function shiftIsoDate(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function isoDaysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000;
}

function isSwisscardPendingMatch(posted: Transaction, pending: Transaction): boolean {
  return !!pending.pending
    && !posted.pending
    && posted.source === 'swisscard'
    && pending.source === 'swisscard'
    && (posted.sourceCard || '') === (pending.sourceCard || '')
    && posted.merchant.trim().toLowerCase() === pending.merchant.trim().toLowerCase()
    && posted.originalCurrency === pending.originalCurrency
    && Math.round(posted.originalAmount * 100) === Math.round(pending.originalAmount * 100)
    && isoDaysApart(posted.date, pending.date) <= SWISSCARD_PENDING_MATCH_DAYS;
}

function copyPendingReview(from: Transaction, to: Transaction): void {
  if (!to.category && from.category) {
    to.category = from.category;
    to.confidence = from.confidence;
    to.explanation = from.explanation;
    to.categorizationSource = from.categorizationSource;
  }
  if (from.reviewed) to.reviewed = true;
  if (from.excluded) to.excluded = true;
  if (from.excludeOverride) to.excludeOverride = from.excludeOverride;
  if (from.splits && from.splits.length >= 2) to.splits = from.splits;
}

function replacePendingSwisscard(db: DB, transactions: Transaction[]): Transaction[] {
  const usedPendingIds = new Set<string>();
  const dbDeletes = new Set<string>();

  for (const tx of transactions) {
    if (tx.source !== 'swisscard' || tx.pending) continue;

    const batchMatch = transactions.find(other =>
      other.id !== tx.id && !usedPendingIds.has(other.id) && isSwisscardPendingMatch(tx, other)
    );
    if (batchMatch) {
      usedPendingIds.add(batchMatch.id);
      copyPendingReview(batchMatch, tx);
      continue;
    }

    const existing = db.getTransaction(tx.id);
    if (existing?.pending) continue;

    const nearby = db.getTransactionsByDateRange(
      shiftIsoDate(tx.date, -SWISSCARD_PENDING_MATCH_DAYS),
      shiftIsoDate(tx.date, SWISSCARD_PENDING_MATCH_DAYS)
    );
    const dbMatch = nearby.find(other =>
      !usedPendingIds.has(other.id) && isSwisscardPendingMatch(tx, other)
    );
    if (dbMatch) {
      usedPendingIds.add(dbMatch.id);
      dbDeletes.add(dbMatch.id);
      copyPendingReview(dbMatch, tx);
    }
  }

  for (const id of dbDeletes) db.deleteTransaction(id);
  return transactions.filter(tx => !usedPendingIds.has(tx.id));
}

export type ImportOptions = {
  file?: string;
  statementMonth?: string;
};

export function formatImportStats(stats: ImportStats): string {
  return `${stats.new} new, ${stats.unchanged} unchanged, ${stats.converted} converted, ${stats.feeRows} fee rows`;
}

export async function importTransactions(
  db: DB,
  parsedTransactions: ParsedTransaction[],
  options: ImportOptions = {}
): Promise<ImportStats> {
  const fx = new FxConverter(db);
  const transactions: Transaction[] = [];
  const importedAt = new Date().toISOString();
  const excludeRules = loadExcludeRules();

  const sourceOccurrences = new Map<string, number>();

  for (const parsed of parsedTransactions) {
    const merchant = repairMojibake(parsed.merchant);
    const naturalKey = `${parsed.date}-${parsed.source}-${merchant}-${parsed.originalAmount}`;
    const occurrence = (sourceOccurrences.get(naturalKey) || 0) + 1;
    sourceOccurrences.set(naturalKey, occurrence);

    const id = parsed.id || importTransactionId(
      parsed.source,
      parsed.date,
      parsed.originalAmount,
      merchant,
      occurrence
    );

    let chfAmount = parsed.originalAmount;
    let fxRate: number | undefined;
    let fxRateDate: string | undefined;
    let fxConversionFailed = false;

    if (parsed.originalCurrency !== 'CHF') {
      const conversion = await fx.convertToCHF(
        parsed.originalAmount,
        parsed.originalCurrency,
        parsed.date
      );
      chfAmount = conversion.chfAmount;
      fxRate = conversion.rate;
      fxRateDate = conversion.rateDate;
      fxConversionFailed = conversion.failed || false;
    }

    const excluded = shouldExclude(parsed, excludeRules);

    transactions.push({
      id,
      date: parsed.date,
      source: parsed.source,
      sourceCard: parsed.sourceCard,
      merchant: parsed.merchant,
      description: parsed.description,
      originalAmount: parsed.originalAmount,
      originalCurrency: parsed.originalCurrency,
      chfAmount,
      fxRate,
      fxRateDate,
      fxConversionFailed,
      fileRowIndex: parsed.fileRowIndex,
      importedAt,
      kind: parsed.kind,
      category: parsed.category,
      explanation: parsed.explanation,
      excluded,
      pending: parsed.pending,
    });
  }

  const afterPending = replacePendingSwisscard(db, transactions);
  const migrated = db.migrateFoldedRevolutFees(afterPending);
  const convertedIds = new Set(migrated.convertedIds);
  const feeIds = new Set(migrated.feeIds);

  const stats: ImportStats = { new: 0, unchanged: 0, converted: 0, feeRows: 0 };
  for (const tx of afterPending) {
    if (convertedIds.has(tx.id)) stats.converted++;
    else if (feeIds.has(tx.id)) stats.feeRows++;
    else if (db.getTransaction(tx.id)) stats.unchanged++;
    else stats.new++;
  }
  db.insertTransactions(afterPending);
  for (const tx of afterPending) {
    if (tx.splits && tx.splits.length >= 2) db.setSplits(tx.id, tx.splits);
  }

  const bankTxs = afterPending.filter(tx => BANK_SOURCES.has(tx.source));
  if (bankTxs.length > 0 || options.statementMonth) {
    db.recordFileImport({
      file: options.file || '(unknown)',
      source: bankTxs[0]?.source || transactions[0]?.source,
      statementMonth: options.statementMonth,
      dates: bankTxs.map(tx => tx.date),
      importedAt,
    });
  }
  return stats;
}
