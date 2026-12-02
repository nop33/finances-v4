import Papa from 'papaparse';
import { ParseError } from './error.js';
import { stripBom } from './text.js';

export type CsvRecord = { row: number; cells: string[] };

export function parseCsvRecords(text: string, delimiter?: string): CsvRecord[] {
  const result = Papa.parse<string[]>(stripBom(text), {
    delimiter: delimiter ?? '',
    skipEmptyLines: false
  });
  const fatal = result.errors.find((e) => e.type === 'Quotes');
  if (fatal) {
    throw new ParseError(fatal.row != null ? fatal.row + 1 : 1, fatal.message);
  }
  return result.data.map((cells, i) => ({
    row: i + 1,
    cells: cells.map((cell) => (cell ?? '').trim())
  }));
}

export function isEmptyRecord(cells: string[]): boolean {
  return cells.every((c) => c === '');
}

export function recordObject(headers: string[], cells: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < headers.length; i++) {
    const key = headers[i];
    if (key) out[key] = cells[i] ?? '';
  }
  return out;
}

export function findHeaderRow(
  records: CsvRecord[],
  pred: (cells: string[]) => boolean
): CsvRecord | undefined {
  return records.find((rec) => !isEmptyRecord(rec.cells) && pred(rec.cells));
}

export function requireHeaders(
  headers: string[],
  names: string[],
  headerRow: number
): Record<string, number> {
  const index: Record<string, number> = {};
  for (const name of names) {
    const i = headers.indexOf(name);
    if (i === -1) {
      throw new ParseError(headerRow, `missing column ${name}`);
    }
    index[name] = i;
  }
  return index;
}

export function findColumn(headers: string[], names: string[]): number {
  for (const name of names) {
    const i = headers.indexOf(name);
    if (i !== -1) return i;
  }
  return -1;
}
