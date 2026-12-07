import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isReviewed } from './attention.js';
import { isoDate, yearMonth } from './dates.js';
import { categoryId, merchantKey, txId } from './ids.js';
import { countedLedger, merchantsMatch, roundToCentsSum, txLineId } from './ledger.js';
import { cents } from './money.js';
import type { Decision, RawTransaction } from './types.js';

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

test('ledger reviewed is derived: TRUE when the line is categorised', () => {
  const coffee = categoryId('coffee');
  const tx: RawTransaction = {
    id: txId('tx-cafe'),
    source: 'neon',
    account: 'neon-chf',
    bookedOn: isoDate('2024-10-12'),
    merchantRaw: 'Cafe Example',
    merchantKey: merchantKey('cafe example'),
    merchantKeyVersion: 1,
    original: { amount: cents(1250), currency: 'CHF' },
    chf: { amount: cents(1250), fx: null, status: 'ok' },
    pending: false
  };
  const decision: Decision = {
    txId: tx.id,
    verdict: { type: 'category', category: coffee },
    rememberMerchant: true,
    decidedAt: '2024-10-20T08:00:00.000Z',
    decidedBy: 'ui',
    rev: 1
  };
  assert.equal(isReviewed(null), false);
  assert.equal(isReviewed(decision), true);

  const none = countedLedger({
    month: yearMonth('2024-10'),
    raw: [tx],
    decisions: new Map(),
    coverage: new Set(),
    billLines: []
  });
  assert.equal(none.length, 0);

  const lines = countedLedger({
    month: yearMonth('2024-10'),
    raw: [tx],
    decisions: new Map([[tx.id, decision]]),
    coverage: new Set(),
    billLines: []
  });
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.reviewed, true);

  const bills = countedLedger({
    month: yearMonth('2024-10'),
    raw: [],
    decisions: new Map(),
    coverage: new Set(),
    billLines: [
      {
        lineId: 'fixed:example-rent',
        billId: 'example-rent',
        month: yearMonth('2024-10'),
        label: 'Example Rent',
        category: categoryId('living-rent'),
        amount: cents(80000)
      }
    ]
  });
  assert.equal(bills[0]?.reviewed, true);
});
