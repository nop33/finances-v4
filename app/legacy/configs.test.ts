import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configBillSchedule, distinctAmountStarts } from './configs.js';

test('distinctAmountStarts keeps the first month of each amount', () => {
  assert.deepEqual(
    distinctAmountStarts([
      { month: '2024-10', amount: 800 },
      { month: '2024-09', amount: 800 },
      { month: '2024-11', amount: 900 },
      { month: '2024-11', amount: 950 }
    ]),
    [
      { month: '2024-09', amount: 800 },
      { month: '2024-11', amount: 950 }
    ]
  );
});

test('config-only amount after old rows starts the month after the last old row', () => {
  assert.deepEqual(
    configBillSchedule({
      configAmount: 1000,
      configFrom: '1970-01',
      oldRows: [
        { month: '2024-09', amount: 800 },
        { month: '2024-10', amount: 800 }
      ]
    }),
    [
      { effectiveFrom: '2024-09', amount: 800, ended: false },
      { effectiveFrom: '2024-11', amount: 1000, ended: false }
    ]
  );
});

test('matching config amount does not rewrite earlier versions', () => {
  assert.deepEqual(
    configBillSchedule({
      configAmount: 800,
      configFrom: '1970-01',
      oldRows: [{ month: '2024-10', amount: 800 }]
    }),
    [{ effectiveFrom: '2024-10', amount: 800, ended: false }]
  );
});

test('no old rows keeps the config effectiveFrom and ended version', () => {
  assert.deepEqual(
    configBillSchedule({
      configAmount: 2000,
      configFrom: '2023-01',
      activeUntil: '2024-05',
      oldRows: []
    }),
    [
      { effectiveFrom: '2023-01', amount: 2000, ended: false },
      { effectiveFrom: '2024-06', amount: 2000, ended: true }
    ]
  );
});

test('later configFrom is kept when it is after the last old row', () => {
  assert.deepEqual(
    configBillSchedule({
      configAmount: 1100,
      configFrom: '2025-01',
      oldRows: [{ month: '2024-10', amount: 800 }]
    }),
    [
      { effectiveFrom: '2024-10', amount: 800, ended: false },
      { effectiveFrom: '2025-01', amount: 1100, ended: false }
    ]
  );
});
