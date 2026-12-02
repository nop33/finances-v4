import { yearMonth, type YearMonth } from '../domain/index.js';

export const DEFAULT_HISTORY_START = '2026-10';

export function historyStartMonth(value: string | undefined = process.env.HISTORY_START): YearMonth {
  const raw = value?.trim() ? value.trim() : DEFAULT_HISTORY_START;
  return yearMonth(raw);
}

export function historyStartDate(value?: string): string {
  return `${historyStartMonth(value)}-01`;
}

export function isBeforeHistoryStart(bookedOn: string, value?: string): boolean {
  return bookedOn < historyStartDate(value);
}
