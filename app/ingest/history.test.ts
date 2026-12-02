import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_HISTORY_START, historyStartDate, historyStartMonth } from './history.js';

test('HISTORY_START defaults to 2026-10 and is the first day of that month', () => {
  assert.equal(DEFAULT_HISTORY_START, '2026-10');
  assert.equal(historyStartMonth(''), '2026-10');
  assert.equal(historyStartDate(''), '2026-10-01');
  assert.equal(historyStartMonth('2024-01'), '2024-01');
  assert.equal(historyStartDate('2024-01'), '2024-01-01');
});
