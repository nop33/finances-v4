import { toParsedRows } from './boundary.js';
import { findColumn, findHeaderRow, isEmptyRecord, parseCsvRecords } from './csv.js';
import { ParseError } from './error.js';
import { parseCents, parseCurrency, parseIsoDate } from './money.js';
import { DraftRow, ParsedRow } from './types.js';

export function parseSplitwise(content: string, me?: string): ParsedRow[] {
  if (!me || !me.trim()) throw new ParseError(1, 'Splitwise me column is required');
  const meName = me.trim();
  const records = parseCsvRecords(content);
  const header = findHeaderRow(records, (cells) => cells[0] === 'Date' || cells[0] === 'Datum');
  if (!header) throw new ParseError(1, 'missing Splitwise header Date or Datum');

  const headers = header.cells;
  const dateIndex = findColumn(headers, ['Date', 'Datum']);
  const descIndex = findColumn(headers, ['Description', 'Beschreibung']);
  const categoryIndex = findColumn(headers, ['Category', 'Kategorie']);
  const costIndex = findColumn(headers, ['Cost', 'Kosten']);
  const currencyIndex = findColumn(headers, ['Currency', 'Währung']);
  const meIndex = headers.indexOf(meName);

  if (dateIndex === -1 || descIndex === -1 || categoryIndex === -1 || costIndex === -1 || currencyIndex === -1) {
    throw new ParseError(header.row, `CSV header missing required columns. Found: ${headers.join(', ')}`);
  }
  if (meIndex === -1) {
    throw new ParseError(header.row, `column "${meName}" not found`);
  }

  const drafts: DraftRow[] = [];
  for (const rec of records) {
    if (rec.row <= header.row || isEmptyRecord(rec.cells)) continue;
    const dateRaw = rec.cells[dateIndex] ?? '';
    const description = rec.cells[descIndex] ?? '';
    const category = rec.cells[categoryIndex] ?? '';
    const costRaw = rec.cells[costIndex] ?? '';
    const currencyRaw = rec.cells[currencyIndex] ?? '';
    const meValue = rec.cells[meIndex] ?? '';

    if (description === 'Total balance' || description === 'Gesamtbilanz') continue;
    if (category === 'Payment' || category === 'Zahlung') continue;
    if (!dateRaw && !description && !costRaw && !meValue) continue;
    if (!meValue || meValue === '0' || meValue === '0.00') continue;

    const date = parseIsoDate(dateRaw);
    if (!date) throw new ParseError(rec.row, `invalid date ${dateRaw}`);
    if (costRaw && parseCents(costRaw) == null) {
      throw new ParseError(rec.row, `invalid cost ${costRaw}`);
    }
    const meCents = parseCents(meValue);
    if (meCents == null) throw new ParseError(rec.row, `invalid amount ${meValue}`);
    if (meCents === 0) continue;
    const currency = parseCurrency(currencyRaw);
    if (!currency) throw new ParseError(rec.row, `invalid currency ${currencyRaw}`);

    drafts.push({
      row: rec.row,
      date,
      source: 'splitwise',
      account: meName,
      merchantRaw: description,
      description: category,
      originalAmountCents: -meCents,
      originalCurrency: currency,
      kindHint: 'expense'
    });
  }
  return toParsedRows(drafts, 'splitwise');
}
