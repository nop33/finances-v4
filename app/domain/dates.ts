import type { Brand } from './brand.js';

export type YearMonth = Brand<string, 'YearMonth'>;
export type IsoDate = Brand<string, 'IsoDate'>;

const YEAR_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const ISO_DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function yearMonth(s: string): YearMonth {
  if (!YEAR_MONTH.test(s)) throw new Error(`invalid YearMonth: ${s}`);
  return s as YearMonth;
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
