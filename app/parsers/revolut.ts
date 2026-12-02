import * as XLSX from 'xlsx';
import { toParsedRows } from './boundary.js';
import { findHeaderRow, isEmptyRecord, parseCsvRecords, recordObject, requireHeaders } from './csv.js';
import { ParseError } from './error.js';
import { parseCents, parseCurrency, parseIsoDate } from './money.js';
import { repairMojibake } from './text.js';
import { DraftRow, KindHint, ParsedRow } from './types.js';

const COLUMNS = ['Type', 'Started Date', 'Description', 'Amount', 'Currency', 'State'];

function cell(row: Record<string, string>, key: string): string {
  return row[key] ?? '';
}

function normalizeRevolutType(type: string): string {
  return type.toLowerCase().replace(/[\s_-]+/g, '');
}

function revolutKind(typeKey: string, originalAmountCents: number): KindHint {
  if (typeKey === 'topup') return 'top-up';
  if (typeKey === 'exchange') return 'exchange';
  if (typeKey === 'transfer') return originalAmountCents > 0 ? 'expense' : 'transfer';
  return 'expense';
}

function processRevolutRows(
  records: { row: number; cells: string[] }[],
  headers: string[],
  headerRow: number
): ParsedRow[] {
  requireHeaders(headers, COLUMNS, headerRow);
  const drafts: DraftRow[] = [];
  for (const rec of records) {
    if (isEmptyRecord(rec.cells)) continue;
    const row = recordObject(headers, rec.cells);
    if (COLUMNS.every((name) => !row[name])) continue;

    const state = cell(row, 'State');
    if (state !== 'COMPLETED') {
      if (!state) throw new ParseError(rec.row, 'missing State');
      continue;
    }

    const started = cell(row, 'Started Date');
    const date = parseIsoDate(started.split(' ')[0] ?? '');
    if (!date) throw new ParseError(rec.row, `invalid date ${started}`);
    const merchant = repairMojibake(cell(row, 'Description'));
    const type = cell(row, 'Type');
    const amountCents = parseCents(cell(row, 'Amount'));
    if (amountCents == null) throw new ParseError(rec.row, `invalid amount ${cell(row, 'Amount')}`);
    const feeRaw = cell(row, 'Fee');
    const feeCents = feeRaw === '' ? 0 : parseCents(feeRaw);
    if (feeCents == null) throw new ParseError(rec.row, `invalid fee ${feeRaw}`);
    const currency = parseCurrency(cell(row, 'Currency') || 'CHF');
    if (!currency) throw new ParseError(rec.row, `invalid currency ${cell(row, 'Currency')}`);

    const originalAmountCents = -amountCents;
    const typeKey = normalizeRevolutType(type);
    drafts.push({
      row: rec.row,
      date,
      source: 'revolut',
      account: '',
      merchantRaw: merchant,
      description: type,
      originalAmountCents,
      originalCurrency: currency,
      kindHint: revolutKind(typeKey, originalAmountCents)
    });
    if (feeCents !== 0) {
      drafts.push({
        row: rec.row,
        date,
        source: 'revolut',
        account: '',
        merchantRaw: `${merchant} fee`,
        description: 'Fee',
        originalAmountCents: Math.abs(feeCents),
        originalCurrency: currency,
        kindHint: 'expense'
      });
    }
  }
  return toParsedRows(drafts, 'revolut');
}

export function parseRevolutCsv(content: string): ParsedRow[] {
  const records = parseCsvRecords(content);
  const header = findHeaderRow(
    records,
    (cells) => cells.includes('Started Date') || cells.includes('Type')
  );
  if (!header) throw new ParseError(1, 'missing Revolut header');
  const data = records.filter((rec) => rec.row > header.row);
  return processRevolutRows(data, header.cells, header.row);
}

function xlsxCell(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return String(value).trim();
}

export function parseRevolutXlsx(buffer: Buffer): ParsedRow[] {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new ParseError(1, 'missing Revolut sheet');
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<(string | number | null | undefined)[]>(sheet, {
    header: 1,
    defval: '',
    raw: true
  });
  if (rows.length === 0) throw new ParseError(1, 'missing Revolut header');
  const headerCells = (rows[0] ?? []).map((c) => xlsxCell(c));
  const records = rows.slice(1).map((cells, i) => ({
    row: i + 2,
    cells: cells.map((c) => xlsxCell(c))
  }));
  return processRevolutRows(records, headerCells, 1);
}
