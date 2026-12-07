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
  return addMonths(ym, 1);
}

export function yearMonthOf(date: string): YearMonth {
  if (date.length >= 7) return yearMonth(date.slice(0, 7));
  return yearMonth(date);
}

export function monthIndex(ym: YearMonth): number {
  return Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
}

export function yearMonthFromIndex(index: number): YearMonth {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return yearMonth(`${year}-${String(month).padStart(2, '0')}`);
}

export function addMonths(ym: YearMonth, n: number): YearMonth {
  return yearMonthFromIndex(monthIndex(ym) + n);
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** `12 Mar` for a date, or `Mar` for a year-month. */
export function formatDayMonth(value: string): string {
  const month = Number(value.slice(5, 7));
  const name = MONTH_NAMES[month - 1];
  if (!name) return value;
  if (value.length === 7) return name;
  const day = Number(value.slice(8, 10));
  if (!day) return name;
  return `${day} ${name}`;
}

/** YYYY-MM or YYYY-MM-DD. Year-month becomes the 1st of that month. */
export function parseNextRenewal(value: string): { ym: YearMonth; date: IsoDate } {
  if (YEAR_MONTH.test(value)) {
    const ym = yearMonth(value);
    return { ym, date: isoDate(`${value}-01`) };
  }
  const date = isoDate(value);
  return { ym: yearMonth(date.slice(0, 7)), date };
}

export function addMonthsToDate(date: IsoDate, n: number): IsoDate {
  const year0 = Number(date.slice(0, 4));
  const month0 = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const index = year0 * 12 + month0 - 1 + n;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const clamped = Math.min(day, daysInMonth(year, month));
  return isoDate(`${year}-${String(month).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`);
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
