import { toParsedRows } from './boundary.js';
import { findHeaderRow, isEmptyRecord, parseCsvRecords, recordObject, requireHeaders } from './csv.js';
import { ParseError } from './error.js';
import { parseCents, parseCurrency, parseDmyDate } from './money.js';
import { repairMojibake } from './text.js';
import { DraftRow, KindHint, ParsedRow } from './types.js';

const COLUMNS = ['Transaction date', 'Card number', 'Currency', 'Amount', 'Debit/Credit'];

export function parseSwisscard(content: string): ParsedRow[] {
  const records = parseCsvRecords(content);
  const header = findHeaderRow(records, (cells) => cells.includes('Transaction date'));
  if (!header) throw new ParseError(1, 'missing Swisscard header');
  const headers = header.cells;
  requireHeaders(headers, COLUMNS, header.row);

  const drafts: DraftRow[] = [];
  for (const rec of records) {
    if (rec.row <= header.row || isEmptyRecord(rec.cells)) continue;
    const row = recordObject(headers, rec.cells);
    if (COLUMNS.every((name) => !row[name]) && !(row['Merchant'] || row['Description'])) continue;

    const date = parseDmyDate(row['Transaction date'] ?? '', '.');
    if (!date) throw new ParseError(rec.row, `invalid date ${row['Transaction date'] ?? ''}`);
    const merchant = repairMojibake(row['Merchant'] || row['Description'] || '');
    const description = repairMojibake(row['Description'] || '');
    const currency = parseCurrency(row['Currency'] || 'CHF');
    if (!currency) throw new ParseError(rec.row, `invalid currency ${row['Currency'] ?? ''}`);
    const cents = parseCents(row['Amount'] ?? '');
    if (cents == null) throw new ParseError(rec.row, `invalid amount ${row['Amount'] ?? ''}`);
    const isCredit = row['Debit/Credit'] === 'Credit';
    const originalAmountCents = isCredit ? -Math.abs(cents) : Math.abs(cents);

    let kindHint: KindHint = 'expense';
    const descLower = description.toLowerCase();
    const merchantLower = merchant.toLowerCase();
    if (
      isCredit &&
      (descLower.includes('payment') ||
        merchantLower.includes('swisscard') ||
        descLower.includes('card payment') ||
        descLower.includes('bill payment'))
    ) {
      kindHint = 'card-payment';
    }

    drafts.push({
      row: rec.row,
      date,
      source: 'swisscard',
      account: row['Card number'] ?? '',
      merchantRaw: merchant,
      description,
      originalAmountCents,
      originalCurrency: currency,
      kindHint,
      pending: (row['Status'] || '').toLowerCase() === 'pending'
    });
  }
  return toParsedRows(drafts, 'swisscard');
}
