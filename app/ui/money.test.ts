import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  displaySign,
  formatAmountNumber,
  formatChf,
  formatMoney,
  formatSignedAmountNumber,
  formatSignedChf,
  formatSignedMoney,
  isReceived,
  parseChfToCents
} from './money.js';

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

test('transaction display inverts stored signs with U+2212 minus and plus', () => {
  assert.equal(formatSignedChf(1850), '−CHF 18.50');
  assert.equal(formatSignedChf(-500), '+CHF 5.00');
  assert.equal(formatSignedChf(0), 'CHF 0.00');
  assert.equal(formatSignedMoney(1850, 'EUR'), '−EUR 18.50');
  assert.equal(formatSignedMoney(-500, 'EUR'), '+EUR 5.00');
  assert.equal(formatSignedAmountNumber(1850), '−18.50');
  assert.equal(formatSignedAmountNumber(-500), '+5.00');
  assert.equal(formatSignedAmountNumber(0), '0.00');
  assert.equal(displaySign(1850), '\u2212');
  assert.equal(displaySign(-500), '+');
  assert.equal(displaySign(0), '');
  assert.equal(isReceived(-500), true);
  assert.equal(isReceived(1850), false);
  assert.equal(formatSignedChf(1850).includes('-CHF'), false);
  assert.equal(formatChf(1850), 'CHF 18.50');
  assert.equal(formatChf(-400), '-CHF 4.00');
  assert.throws(() => formatSignedChf(1.5));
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
