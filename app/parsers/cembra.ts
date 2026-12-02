import { toParsedRows } from './boundary.js';
import { findHeaderRow, isEmptyRecord, parseCsvRecords, recordObject, requireHeaders } from './csv.js';
import { ParseError } from './error.js';
import { parseCents, parseDmyDate } from './money.js';
import { DraftRow, KindHint, ParsedRow } from './types.js';

const COLUMNS = [
  'Account number',
  'Credit Card',
  'Booking date',
  'Merchant',
  'Description',
  'Type',
  'Amount (CHF)'
];

export function parseCembra(content: string): ParsedRow[] {
  const records = parseCsvRecords(content);
  const header = findHeaderRow(records, (cells) => cells.includes('Account number'));
  if (!header) throw new ParseError(1, 'missing Cembra header');
  const headers = header.cells;
  requireHeaders(headers, COLUMNS, header.row);

  const drafts: DraftRow[] = [];
  for (const rec of records) {
    if (rec.row <= header.row || isEmptyRecord(rec.cells)) continue;
    const row = recordObject(headers, rec.cells);
    if (COLUMNS.every((name) => !row[name])) continue;

    const date = parseDmyDate(row['Booking date'] ?? '', '-');
    if (!date) throw new ParseError(rec.row, `invalid date ${row['Booking date'] ?? ''}`);
    const merchant = row['Merchant'] ?? '';
    const description = row['Description'] ?? '';
    const type = row['Type'] ?? '';
    const cents = parseCents(row['Amount (CHF)'] ?? '');
    if (cents == null) throw new ParseError(rec.row, `invalid amount ${row['Amount (CHF)'] ?? ''}`);

    const isCredit = type === 'Credit';
    const isCashback = description.toLowerCase().includes('cashback');
    const originalAmountCents = isCredit || isCashback ? -Math.abs(cents) : cents;

    let kindHint: KindHint = 'expense';
    const descLower = description.toLowerCase();
    const merchantLower = merchant.toLowerCase();
    if (
      isCredit &&
      (descLower.includes('payment') ||
        merchantLower.includes('cembra') ||
        descLower.includes('card payment') ||
        descLower.includes('bill payment'))
    ) {
      kindHint = 'card-payment';
    }

    drafts.push({
      row: rec.row,
      date,
      source: 'cembra',
      account: row['Credit Card'] ?? '',
      merchantRaw: merchant,
      description,
      originalAmountCents,
      originalCurrency: 'CHF',
      kindHint
    });
  }
  return toParsedRows(drafts, 'cembra');
}
