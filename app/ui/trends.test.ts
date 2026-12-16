import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Category, ReportJson } from './api.js';
import {
  addMonths,
  buildTrends,
  chartExtrema,
  formatChartValue,
  formatMonthLong,
  formatMonthShort,
  formatPeriodCompact,
  formatPeriodLong,
  formatPeriodShort,
  periodAmount,
  periodTiers,
  trendRange,
  visibleList
} from './trends.js';

const cats: Category[] = [
  { id: 'Food/Groceries', group: 'Food', leaf: 'Groceries', tier: 'need', active: true, sheet_column: null },
  { id: 'Food/Restaurants', group: 'Food', leaf: 'Restaurants', tier: 'want', active: true, sheet_column: null },
  { id: 'Home/Rent', group: 'Home', leaf: 'Rent', tier: 'need', active: true, sheet_column: null },
  { id: 'Fun/Concerts', group: 'Fun', leaf: 'Concerts', tier: 'want', active: true, sheet_column: null },
  { id: 'Gifts/Presents', group: 'Gifts', leaf: 'Presents', tier: 'gifting', active: true, sheet_column: null },
  { id: 'Pension/Save', group: 'Pension', leaf: 'Save', tier: 'savings', active: true, sheet_column: null }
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
  assert.equal(formatPeriodShort('2026-03'), 'Mar');
  assert.equal(formatPeriodLong('2026-03'), 'March 2026');
  assert.equal(formatPeriodShort('2026'), '2026');
  assert.equal(formatPeriodLong('2026'), '2026');
  assert.equal(formatPeriodCompact('2026-09'), 'Sep 2026');
  assert.equal(formatPeriodCompact('2026'), '2026');
});

test('formatChartValue compacts francs for tight labels', () => {
  assert.equal(formatChartValue(0), '0');
  assert.equal(formatChartValue(9900), '99');
  assert.equal(formatChartValue(100000), '1k');
  assert.equal(formatChartValue(150000), '1.5k');
  assert.equal(formatChartValue(1_234_5600), '123k');
  assert.equal(formatChartValue(-150000), '\u22121.5k');
});

test('trendRange ends at the latest month and ignores a selected month', () => {
  const known = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05'];
  assert.deepEqual(trendRange(known, 6), { from: '2025-12', to: '2026-05' });
  assert.deepEqual(trendRange(known, 12), { from: '2025-10', to: '2026-05' });
  assert.deepEqual(trendRange(known, 'all'), { from: '2025-10', to: '2026-05' });
  assert.deepEqual(trendRange(['2026-05'], 6), { from: '2026-05', to: '2026-05' });
  assert.equal(trendRange([], 6), null);
});

test('visibleList caps collapsed lists at three rows', () => {
  const rows = ['a', 'b', 'c', 'd'];
  assert.deepEqual(visibleList(rows, false), ['a', 'b', 'c']);
  assert.deepEqual(visibleList(rows, true), rows);
  assert.deepEqual(visibleList(['a', 'b', 'c'], false), ['a', 'b', 'c']);
});

test('buildTrends totals spend per month, skips non-spending buckets, and keeps gaps', () => {
  const trends = buildTrends(report, cats);
  assert.equal(trends.granularity, 'month');
  assert.deepEqual(
    trends.periods.map((m) => [m.id, m.gap, m.spendCents]),
    [
      ['2026-06', false, 190000],
      ['2026-07', true, 0],
      ['2026-08', false, 210000],
      ['2026-09', false, 217000]
    ]
  );
  assert.equal(trends.averageSpendCents, 205667);
  assert.equal(trends.averageNeedCents, 190000);
  assert.equal(trends.averageIncomeCents, 566667);
  assert.equal(trends.highest?.id, '2026-09');
  assert.equal(trends.lowest?.id, '2026-06');
  assert.equal(trends.hasIncome, true);
  const sep = trends.periods[3]!;
  assert.equal(sep.netCents, 283000);
  assert.ok(Math.abs(sep.savingsRate! - 0.566) < 1e-9);
});

test('buildTrends averages groups and leaves across present periods', () => {
  const trends = buildTrends(report, cats);
  assert.deepEqual(
    trends.groups.map((g) => [g.label, g.averageCents]),
    [
      ['Home', 150000],
      ['Food', 51667],
      ['Fun', 4000]
    ]
  );
  const food = trends.groups.find((g) => g.id === 'Food')!;
  assert.deepEqual(
    food.leaves.map((l) => [l.label, l.averageCents]),
    [
      ['Groceries', 40000],
      ['Restaurants', 11667]
    ]
  );
  assert.deepEqual(
    food.byPeriod,
    [
      { id: '2026-06', cents: 40000 },
      { id: '2026-07', cents: null },
      { id: '2026-08', cents: 60000 },
      { id: '2026-09', cents: 55000 }
    ]
  );
});

test('buildTrends average ignores gaps and includes every present period', () => {
  const trends = buildTrends(report, cats);
  const food = trends.groups.find((g) => g.id === 'Food')!;
  assert.equal(food.averageCents, 51667);
  assert.equal(trends.averageSpendCents, 205667);
});

test('buildTrends with a single period uses that period as the average', () => {
  const trends = buildTrends(
    { from: '2026-06', to: '2026-06', months: [month('2026-06', { 'Travel/Trains': 4200 })] },
    []
  );
  assert.equal(trends.averageSpendCents, 4200);
  assert.equal(trends.averageNeedCents, 0);
  assert.equal(trends.lowest, null);
  assert.equal(trends.groups[0]?.label, 'Travel');
  assert.equal(trends.groups[0]?.leaves[0]?.label, 'Trains');
  assert.equal(trends.groups[0]?.averageCents, 4200);
});

test('tier buckets sum to total spend, folding savings and unknown', () => {
  const mixed: ReportJson = {
    from: '2026-08',
    to: '2026-09',
    months: [
      month('2026-08', {
        'Food/Groceries': 40000,
        'Food/Restaurants': 10000,
        'Gifts/Presents': 8000,
        'Pension/Save': 15000,
        Mystery: 3000
      }),
      month('2026-09', {
        'Home/Rent': 150000,
        'Fun/Concerts': 12000,
        'Gifts/Presents': 5000
      })
    ]
  };
  const trends = buildTrends(mixed, cats);
  for (const period of trends.periods) {
    const parts = periodTiers(period);
    const stacked = parts.reduce((sum, row) => sum + row.cents, 0);
    assert.equal(stacked, period.spendCents, period.id);
  }
  const aug = trends.periods[0]!;
  assert.equal(aug.needCents, 40000);
  assert.equal(aug.wantCents, 10000);
  assert.equal(aug.giftingCents, 8000);
  assert.equal(aug.otherCents, 18000);
  assert.equal(aug.spendCents, 76000);
  const sep = trends.periods[1]!;
  assert.equal(sep.needCents, 150000);
  assert.equal(sep.wantCents, 12000);
  assert.equal(sep.giftingCents, 5000);
  assert.equal(sep.otherCents, 0);
  assert.equal(periodAmount(sep, 'essentials'), 150000);
  assert.equal(periodAmount(sep, 'total'), 167000);
  assert.equal(trends.averageNeedCents, 95000);
  assert.equal(trends.averageSpendCents, 121500);
});

test('year aggregation sums calendar years and averages across years', () => {
  const multi: ReportJson = {
    from: '2024-11',
    to: '2025-02',
    months: [
      month('2024-11', { 'Food/Groceries': 10000, 'Home/Rent': 50000 }, 100000),
      month('2024-12', { 'Food/Groceries': 20000, 'Home/Rent': 50000, 'Gifts/Presents': 8000 }, 100000),
      { ym: '2025-01', origin: 'gap' },
      month('2025-02', { 'Food/Groceries': 40000, 'Home/Rent': 50000, 'Pension/Save': 15000, 'Fun/Concerts': 6000 }, 200000)
    ]
  };
  const trends = buildTrends(multi, cats, 'year');
  assert.equal(trends.granularity, 'year');
  assert.deepEqual(
    trends.periods.map((p) => [p.id, p.gap, p.spendCents, p.needCents, p.wantCents, p.giftingCents, p.otherCents]),
    [
      ['2024', false, 138000, 130000, 0, 8000, 0],
      ['2025', false, 111000, 90000, 6000, 0, 15000]
    ]
  );
  assert.equal(trends.periods[1]?.incomeCents, 200000);
  assert.equal(trends.averageSpendCents, 124500);
  assert.equal(trends.averageNeedCents, 110000);
  assert.equal(trends.averageIncomeCents, 200000);
  const food = trends.groups.find((g) => g.id === 'Food')!;
  assert.equal(food.averageCents, 35000);
  assert.deepEqual(food.byPeriod, [
    { id: '2024', cents: 30000 },
    { id: '2025', cents: 40000 }
  ]);
  const extrema = chartExtrema(trends, 'essentials');
  assert.equal(extrema.highest?.id, '2024');
  assert.equal(extrema.lowest?.id, '2025');
});

test('year aggregation with a single year uses that year as the average', () => {
  const trends = buildTrends(report, cats, 'year');
  assert.deepEqual(
    trends.periods.map((p) => p.id),
    ['2026']
  );
  assert.equal(trends.averageSpendCents, 617000);
  assert.equal(trends.groups[0]?.averageCents, 450000);
});
