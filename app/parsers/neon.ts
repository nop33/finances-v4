import { toParsedRows } from './boundary.js';
import { findHeaderRow, isEmptyRecord, parseCsvRecords, recordObject, requireHeaders } from './csv.js';
import { ParseError } from './error.js';
import { parseCents, parseIsoDate } from './money.js';
import { DraftRow, KindHint, ParsedRow } from './types.js';

const COLUMNS = ['Date', 'Amount', 'Description'];

export function parseNeon(content: string): ParsedRow[] {
  const records = parseCsvRecords(content, ';');
  const header = findHeaderRow(records, (cells) => cells[0] === 'Date' && cells.includes('Amount'));
  if (!header) throw new ParseError(1, 'missing Neon header');
  const headers = header.cells;
  requireHeaders(headers, COLUMNS, header.row);

  const drafts: DraftRow[] = [];
  for (const rec of records) {
    if (rec.row <= header.row || isEmptyRecord(rec.cells)) continue;
    const row = recordObject(headers, rec.cells);
    if (COLUMNS.every((name) => !row[name]) && !row['Subject']) continue;

    const date = parseIsoDate(row['Date'] ?? '');
    if (!date) throw new ParseError(rec.row, `invalid date ${row['Date'] ?? ''}`);
    const csvCents = parseCents(row['Amount'] ?? '');
    if (csvCents == null) throw new ParseError(rec.row, `invalid amount ${row['Amount'] ?? ''}`);
    const merchant = row['Description'] ?? '';
    const description = row['Subject'] ?? '';
    const originalAmountCents = -csvCents;

    let kindHint: KindHint = 'expense';
    if (csvCents > 0) kindHint = 'income';
    const merchantLower = merchant.toLowerCase();
    const descriptionLower = description.toLowerCase();
    if (
      merchantLower.includes('neon') ||
      descriptionLower.includes('transfer') ||
      merchantLower.includes('transfer')
    ) {
      kindHint = 'transfer';
    }

    drafts.push({
      row: rec.row,
      date,
      source: 'neon',
      account: '',
      merchantRaw: merchant,
      description,
      originalAmountCents,
      originalCurrency: 'CHF',
      kindHint
    });
  }
  return toParsedRows(drafts, 'neon');
}
