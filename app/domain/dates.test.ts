import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addDays,
  addMonths,
  addMonthsToDate,
  daysBetween,
  formatDayMonth,
  isoDate,
  monthIndex,
  monthsInRange,
  nextYearMonth,
  parseNextRenewal,
  yearMonth,
  yearMonthOf
} from './dates.js';

test('YearMonth is YYYY-MM', () => {
  assert.equal(yearMonth('2024-10'), '2024-10');
  assert.equal(yearMonth('2026-01'), '2026-01');
  assert.equal(yearMonth('2026-12'), '2026-12');
  assert.throws(() => yearMonth('2024-13'));
  assert.throws(() => yearMonth('2024-00'));
  assert.throws(() => yearMonth('2024-1'));
  assert.throws(() => yearMonth('24-01'));
  assert.throws(() => yearMonth('2024-01-01'));
  assert.throws(() => yearMonth(''));
});

test('monthsInRange is inclusive and skips nothing', () => {
  assert.deepEqual(monthsInRange('2026-07', '2026-09'), ['2026-07', '2026-08', '2026-09']);
  assert.deepEqual(monthsInRange('2026-12', '2027-01'), ['2026-12', '2027-01']);
  assert.deepEqual(monthsInRange('2026-07', '2026-07'), ['2026-07']);
  assert.equal(nextYearMonth(yearMonth('2026-12')), '2027-01');
  assert.throws(() => monthsInRange('2026-09', '2026-07'));
});

test('IsoDate is a real YYYY-MM-DD calendar date', () => {
  assert.equal(isoDate('2024-10-03'), '2024-10-03');
  assert.equal(isoDate('2024-02-29'), '2024-02-29');
  assert.equal(isoDate('2000-02-29'), '2000-02-29');
  assert.throws(() => isoDate('2023-02-29'));
  assert.throws(() => isoDate('1900-02-29'));
  assert.throws(() => isoDate('2024-02-30'));
  assert.throws(() => isoDate('2024-04-31'));
  assert.throws(() => isoDate('2024-13-01'));
  assert.throws(() => isoDate('2024-00-01'));
  assert.throws(() => isoDate('2024-1-1'));
  assert.throws(() => isoDate('2024-10'));
  assert.throws(() => isoDate(''));
});

test('daysBetween is signed calendar days and addDays stays on IsoDate', () => {
  assert.equal(daysBetween(isoDate('2026-11-01'), isoDate('2026-12-01')), 30);
  assert.equal(daysBetween(isoDate('2026-11-01'), isoDate('2026-11-01')), 0);
  assert.equal(daysBetween(isoDate('2026-11-10'), isoDate('2026-11-01')), -9);
  assert.equal(addDays(isoDate('2026-11-01'), 30), '2026-12-01');
});

test('addMonths and parseNextRenewal cover YYYY-MM and YYYY-MM-DD', () => {
  assert.equal(addMonths(yearMonth('2024-01'), 27), '2026-04');
  assert.equal(monthIndex(yearMonth('2026-04')) - monthIndex(yearMonth('2024-01')), 27);
  assert.equal(yearMonthOf('2026-04-03'), '2026-04');
  assert.equal(parseNextRenewal('2026-03').date, '2026-03-01');
  assert.equal(parseNextRenewal('2026-03-12').date, '2026-03-12');
  assert.equal(addMonthsToDate(isoDate('2026-01-31'), 1), '2026-02-28');
  assert.equal(formatDayMonth('2026-03-12'), '12 Mar');
  assert.equal(formatDayMonth('2026-04-03'), '3 Apr');
  assert.equal(formatDayMonth('2026-03'), 'Mar');
});
