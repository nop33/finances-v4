import assert from 'node:assert/strict';
import { test } from 'node:test';
import { merchantsMatch, roundToCentsSum, txLineId } from './ledger.js';
import { txId } from './ids.js';

test('roundToCentsSum keeps integer cents summing to the target', () => {
  assert.deepEqual(roundToCentsSum([33, 33, 33], 100), [34, 33, 33]);
  assert.deepEqual(roundToCentsSum([2000, 3000], 5000), [2000, 3000]);
  assert.deepEqual(roundToCentsSum([], 0), []);
  const parts = roundToCentsSum([1, 1, 1, 1], 10);
  assert.equal(parts.reduce((s, n) => s + n, 0), 10);
});

test('merchantsMatch uses folded tokens of length >= 2', () => {
  assert.equal(merchantsMatch('Cafe Example', 'Cafe Example dinner'), true);
  assert.equal(merchantsMatch('Café Example', 'Cafe Example'), true);
  assert.equal(merchantsMatch('Cafe Example', 'Mystery Kiosk'), false);
  assert.equal(merchantsMatch('A', 'A'), false);
});

test('txLineId is txId:n', () => {
  assert.equal(txLineId(txId('tx-cafe'), 0), 'tx-cafe:0');
  assert.equal(txLineId(txId('tx-cafe'), 1), 'tx-cafe:1');
});
