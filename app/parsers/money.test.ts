import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isoDateFromParts, parseCents, parseCurrency, parseDmyDate, parseIsoDate } from './money.js';

test('parseCents reads decimal strings as integer minor units', () => {
  assert.equal(parseCents('12.34'), 1234);
  assert.equal(parseCents('-12.34'), -1234);
  assert.equal(parseCents('50'), 5000);
  assert.equal(parseCents(12.34), 1234);
  assert.equal(parseCents(''), null);
  assert.equal(parseCents('abc'), null);
});

test('parseIsoDate and DMY dates reject impossible calendar days', () => {
  assert.equal(parseIsoDate('2024-10-15'), '2024-10-15');
  assert.equal(parseIsoDate('2024-02-30'), null);
  assert.equal(parseDmyDate('15-10-2024', '-'), '2024-10-15');
  assert.equal(parseDmyDate('15.10.2024', '.'), '2024-10-15');
  assert.equal(parseDmyDate('31.02.2024', '.'), null);
  assert.equal(isoDateFromParts(2024, 2, 29), '2024-02-29');
});

test('parseCurrency requires a three-letter code', () => {
  assert.equal(parseCurrency('chf'), 'CHF');
  assert.equal(parseCurrency('EURO'), null);
});
