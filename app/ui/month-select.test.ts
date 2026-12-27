import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveSelectedMonth } from './month-select.js';

const months = [{ ym: '2024-01' }, { ym: '2024-02' }, { ym: '2024-10' }];

test('resolveSelectedMonth keeps the target when it is in the list', () => {
  assert.equal(resolveSelectedMonth(months, '2024-10', '2026-12'), '2024-10');
  assert.equal(resolveSelectedMonth(months, '2024-01', '2026-12'), '2024-01');
});

test('resolveSelectedMonth falls back to the newest month when the target is missing', () => {
  assert.equal(resolveSelectedMonth(months, '2024-09', '2026-12'), '2024-10');
  assert.equal(resolveSelectedMonth(months, '', '2026-12'), '2024-10');
});

test('resolveSelectedMonth uses fallbackYm when there are no months', () => {
  assert.equal(resolveSelectedMonth([], '2024-10', '2026-12'), '2026-12');
  assert.equal(resolveSelectedMonth([], '', '2026-12'), '2026-12');
});

test('resolveSelectedMonth does not keep the oldest month unless it was the target', () => {
  const oldestAfterRebuild = months[0]?.ym ?? '';
  assert.equal(resolveSelectedMonth(months, oldestAfterRebuild, '2026-12'), '2024-01');
  assert.notEqual(resolveSelectedMonth(months, '2024-10', '2026-12'), oldestAfterRebuild);
});
