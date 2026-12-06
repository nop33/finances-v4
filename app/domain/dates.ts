import type { Brand } from './brand.js';

export type YearMonth = Brand<string, 'YearMonth'>;
export type IsoDate = Brand<string, 'IsoDate'>;

const YEAR_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const ISO_DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function yearMonth(s: string): YearMonth {
  if (!YEAR_MONTH.test(s)) throw new Error(`invalid YearMonth: ${s}`);
  return s as YearMonth;
}

export function nextYearMonth(ym: YearMonth): YearMonth {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  if (month === 12) return yearMonth(`${year + 1}-01`);
  return yearMonth(`${year}-${String(month + 1).padStart(2, '0')}`);
}

export function monthsInRange(from: string, to: string): YearMonth[] {
  const start = yearMonth(from);
  const end = yearMonth(to);
  if (start > end) throw new Error(`invalid YearMonth range: ${from}..${to}`);
  const out: YearMonth[] = [];
  let cur = start;
  while (cur <= end) {
    out.push(cur);
    if (cur === end) break;
    cur = nextYearMonth(cur);
  }
  return out;
}

export function isoDate(s: string): IsoDate {
  const m = ISO_DATE.exec(s);
  if (!m) throw new Error(`invalid IsoDate: ${s}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (day > daysInMonth(year, month)) throw new Error(`invalid IsoDate: ${s}`);
  return s as IsoDate;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
}

/** Signed calendar days from `from` to `to` (UTC midnight). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return (end - start) / 86400000;
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86400000;
  return isoDate(new Date(t).toISOString().slice(0, 10));
}
