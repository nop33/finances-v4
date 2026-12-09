import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Category, ReportJson } from './api.js';
import {
  addMonths,
  biggestMovers,
  buildTrends,
  formatDeltaRatio,
  formatMonthLong,
  formatMonthShort,
  trendRange
} from './trends.js';

const cats: Category[] = [
  { id: 'Food/Groceries', group: 'Food', leaf: 'Groceries', tier: 'need', active: true, sheet_column: null },
  { id: 'Food/Restaurants', group: 'Food', leaf: 'Restaurants', tier: 'want', active: true, sheet_column: null },
  { id: 'Home/Rent', group: 'Home', leaf: 'Rent', tier: 'need', active: true, sheet_column: null },
  { id: 'Fun/Concerts', group: 'Fun', leaf: 'Concerts', tier: 'want', active: true, sheet_column: null }
];

function month(
  ym: string,
  categories: Record<string, number>,
  income = 0
): ReportJson['months'][number] {
  const total = Object.values(categories).reduce((sum, v) => sum + v, 0);
  return { ym, origin: 'transactions', total_cents: total, categories, income_cents: income, income: {} };
}

const report: ReportJson = {
  from: '2026-06',
  to: '2026-09',
  months: [
    month('2026-06', { 'Food/Groceries': 40000, 'Home/Rent': 150000 }, 600000),
    { ym: '2026-07', origin: 'gap' },
    month('2026-08', { 'Food/Groceries': 50000, 'Food/Restaurants': 10000, 'Home/Rent': 150000 }, 600000),
    month(
      '2026-09',
      { 'Food/Groceries': 30000, 'Food/Restaurants': 25000, 'Home/Rent': 150000, 'Fun/Concerts': 12000, 'Exclude/Ignore': 9900 },
      500000
    )
  ]
};

test('addMonths and month labels cross year boundaries', () => {
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2025-11', 3), '2026-02');
  assert.equal(addMonths('2026-12', -12), '2025-12');
  assert.equal(formatMonthShort('2026-03'), 'Mar');
  assert.equal(formatMonthLong('2026-12'), 'December 2026');
});

test('trendRange ends at the latest month, clamps to history, and always includes the focus', () => {
  const known = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05'];
  assert.deepEqual(trendRange(known, '2026-05', 6), { from: '2025-12', to: '2026-05' });
  assert.deepEqual(trendRange(known, '2026-05', 12), { from: '2025-10', to: '2026-05' });
  assert.deepEqual(trendRange(known, '2026-03', 'all'), { from: '2025-10', to: '2026-05' });
  assert.deepEqual(trendRange(known, '2025-10', 6), { from: '2025-10', to: '2026-05' });
  assert.deepEqual(trendRange([], '2026-05', 6), { from: '2026-05', to: '2026-05' });
});

test('buildTrends totals spend per month, skips non-spending buckets, and keeps gaps', () => {
  const trends = buildTrends(report, cats, '2026-09', 'previous');
  assert.deepEqual(
    trends.months.map((m) => [m.ym, m.gap, m.spendCents]),
    [
      ['2026-06', false, 190000],
      ['2026-07', true, 0],
      ['2026-08', false, 210000],
      ['2026-09', false, 217000]
    ]
  );
  assert.equal(trends.focus?.ym, '2026-09');
  assert.equal(trends.previous?.ym, '2026-08');
  assert.equal(trends.averageSpendCents, 200000);
  assert.equal(trends.averageIncomeCents, 600000);
  assert.equal(trends.highest?.ym, '2026-09');
  assert.equal(trends.lowest?.ym, '2026-06');
  assert.equal(trends.hasIncome, true);
  const sep = trends.months[3]!;
  assert.equal(sep.netCents, 283000);
  assert.ok(Math.abs(sep.savingsRate! - 0.566) < 1e-9);
});

test('buildTrends compares groups and leaves with the previous month', () => {
  const trends = buildTrends(report, cats, '2026-09', 'previous');
  assert.deepEqual(
    trends.groups.map((g) => [g.label, g.focusCents, g.baselineCents, g.deltaCents]),
    [
      ['Home', 150000, 150000, 0],
      ['Food', 55000, 60000, -5000],
      ['Fun', 12000, 0, 12000]
    ]
  );
  const food = trends.groups.find((g) => g.id === 'Food')!;
  assert.deepEqual(
    food.leaves.map((l) => [l.label, l.focusCents, l.baselineCents, l.deltaRatio]),
    [
      ['Groceries', 30000, 50000, -0.4],
      ['Restaurants', 25000, 10000, 1.5]
    ]
  );
  assert.deepEqual(
    food.byMonth,
    [
      { ym: '2026-06', cents: 40000 },
      { ym: '2026-07', cents: null },
      { ym: '2026-08', cents: 60000 },
      { ym: '2026-09', cents: 55000 }
    ]
  );
  assert.equal(trends.groups.find((g) => g.id === 'Fun')!.deltaRatio, null);
});

test('buildTrends average baseline ignores gaps and the focus month', () => {
  const trends = buildTrends(report, cats, '2026-09', 'average');
  const food = trends.groups.find((g) => g.id === 'Food')!;
  assert.equal(food.baselineCents, 50000);
  assert.equal(food.deltaCents, 5000);
  assert.equal(food.deltaRatio, 0.1);
});

test('buildTrends with an earlier focus has no previous month and falls back to unknown labels', () => {
  const trends = buildTrends(
    { from: '2026-06', to: '2026-06', months: [month('2026-06', { 'Travel/Trains': 4200 })] },
    [],
    '2026-06',
    'previous'
  );
  assert.equal(trends.previous, null);
  assert.equal(trends.averageSpendCents, null);
  assert.equal(trends.lowest, null);
  assert.equal(trends.groups[0]?.label, 'Travel');
  assert.equal(trends.groups[0]?.leaves[0]?.label, 'Trains');
  assert.equal(trends.groups[0]?.baselineCents, null);
  assert.equal(trends.groups[0]?.deltaCents, null);
});

test('buildTrends with a gap focus month has no focus totals', () => {
  const trends = buildTrends(report, cats, '2026-07', 'previous');
  assert.equal(trends.focus, null);
  assert.equal(trends.previous?.ym, '2026-06');
  assert.equal(trends.groups.every((g) => g.focusCents === 0), true);
});

test('biggestMovers ranks increases and decreases above a threshold', () => {
  const trends = buildTrends(report, cats, '2026-09', 'previous');
  const movers = biggestMovers(trends);
  assert.deepEqual(movers.up.map((r) => r.label), ['Fun']);
  assert.deepEqual(movers.down.map((r) => r.label), ['Food']);
  assert.deepEqual(biggestMovers(trends, 3, 20000), { up: [], down: [] });
});

test('formatDeltaRatio rounds and signs percentages', () => {
  assert.equal(formatDeltaRatio(0.084), '+8%');
  assert.equal(formatDeltaRatio(-0.4), '\u221240%');
  assert.equal(formatDeltaRatio(0.001), '0%');
  assert.equal(formatDeltaRatio(null), '');
});
