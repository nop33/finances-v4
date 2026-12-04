import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAmountNumber, formatChf, formatMoney, parseChfToCents } from './money.js';

test('formatChf renders integer cents as CHF', () => {
  assert.equal(formatChf(1250), 'CHF 12.50');
  assert.equal(formatChf(0), 'CHF 0.00');
  assert.equal(formatChf(1), 'CHF 0.01');
  assert.equal(formatChf(100), 'CHF 1.00');
  assert.equal(formatChf(-400), '-CHF 4.00');
  assert.throws(() => formatChf(1.5));
});

test('formatMoney keeps the same cents layout for other currencies', () => {
  assert.equal(formatMoney(1120, 'EUR'), 'EUR 11.20');
  assert.equal(formatAmountNumber(-400), '-4.00');
});

test('parseChfToCents accepts major units with at most two decimals', () => {
  assert.equal(parseChfToCents('12.50'), 1250);
  assert.equal(parseChfToCents('12.5'), 1250);
  assert.equal(parseChfToCents('12'), 1200);
  assert.equal(parseChfToCents('0.01'), 1);
  assert.equal(parseChfToCents('-4.00'), -400);
  assert.throws(() => parseChfToCents('12.345'));
  assert.throws(() => parseChfToCents(''));
  assert.throws(() => parseChfToCents('1,23'));
});
