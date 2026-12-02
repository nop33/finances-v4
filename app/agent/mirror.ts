import {
  categoryId,
  cents,
  isoDate,
  ledgerHash,
  txId,
  yearMonth,
  type LedgerLine
} from '../domain/index.js';

export type ApiLedgerLine = {
  line_id: string;
  month: string;
  date: string;
  source: string;
  merchant: string;
  category: string;
  amount_cents: number;
  tx_id: string | null;
  reviewed: boolean;
  splitwise_adjustment: number | null;
};

export type ApiMirrorView = {
  hash: string;
  ledger_rows: Record<string, ApiLedgerLine>;
  expences_row: Record<string, number>;
  unmapped?: Array<{ category: string; amount_cents: number }>;
};

export type LedgerMirrorRow = [
  date: string,
  source: string,
  merchant: string,
  amountCents: number,
  category: string,
  splitwiseAdjustment: number | null,
  reviewed: boolean
];

export type BuiltMirror = {
  ledger: LedgerMirrorRow[];
  expences: number[];
  hash: string;
};

function colIndex(letter: string): number {
  let n = 0;
  for (const ch of letter.toUpperCase()) {
    if (ch < 'A' || ch > 'Z') return Number.POSITIVE_INFINITY;
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

export function sheetColumnOrder(columns: readonly string[]): string[] {
  return [...new Set(columns)].sort((a, b) => colIndex(a) - colIndex(b) || a.localeCompare(b));
}

export function linesFromMirror(view: ApiMirrorView): ApiLedgerLine[] {
  return Object.values(view.ledger_rows).sort(
    (a, b) => a.date.localeCompare(b.date) || a.line_id.localeCompare(b.line_id)
  );
}

export function ledgerMirrorRows(lines: readonly ApiLedgerLine[]): LedgerMirrorRow[] {
  return [...lines]
    .sort((a, b) => a.date.localeCompare(b.date) || a.line_id.localeCompare(b.line_id))
    .map((line) => [
      line.date,
      line.source,
      line.merchant,
      line.amount_cents,
      line.category,
      line.splitwise_adjustment,
      line.reviewed
    ]);
}

export function expencesMirrorRow(
  cells: Record<string, number>,
  columns?: readonly string[]
): number[] {
  const order = sheetColumnOrder(columns ?? Object.keys(cells));
  return order.map((col) => {
    const value = cells[col] ?? 0;
    if (!Number.isSafeInteger(value)) throw new Error(`invalid cents in column ${col}`);
    return value;
  });
}

export function toDomainLedgerLine(line: ApiLedgerLine): LedgerLine {
  return {
    lineId: line.line_id,
    month: yearMonth(line.month),
    date: isoDate(line.date),
    source: line.source,
    merchant: line.merchant,
    category: categoryId(line.category),
    amount: cents(line.amount_cents),
    txId: line.tx_id ? txId(line.tx_id) : null,
    reviewed: line.reviewed,
    splitwiseAdjustment: line.splitwise_adjustment == null ? null : cents(line.splitwise_adjustment)
  };
}

export async function mirrorAckHash(lines: readonly ApiLedgerLine[]): Promise<string> {
  return ledgerHash({ lines: lines.map(toDomainLedgerLine) });
}

export async function buildMirror(
  view: ApiMirrorView,
  columns?: readonly string[]
): Promise<BuiltMirror> {
  const lines = linesFromMirror(view);
  const hash = await mirrorAckHash(lines);
  return {
    ledger: ledgerMirrorRows(lines),
    expences: expencesMirrorRow(view.expences_row, columns),
    hash
  };
}
