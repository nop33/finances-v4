import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardJson, Category, TxCardJson } from './api.js';
import { filterCards, groupByDay, summariseMonth } from './summary.js';

const cats: Category[] = [
  { id: 'coffee', group: 'Food', leaf: 'Coffee', tier: 'want', active: true, sheet_column: null },
  { id: 'snacks', group: 'Food', leaf: 'Snacks', tier: 'want', active: true, sheet_column: null }
];

function tx(over: Partial<TxCardJson['tx']> & { id: string; booked_on: string; merchant_raw: string; amount: number }): TxCardJson {
  return {
    kind: 'tx',
    tx: {
      id: over.id,
      source: over.source ?? 'neon',
      account: 'neon-chf',
      booked_on: over.booked_on,
      merchant_raw: over.merchant_raw,
      merchant_key: over.merchant_raw.toLowerCase(),
      description: null,
      original: { amount_cents: over.amount, currency: 'CHF' },
      chf: { amount_cents: over.amount, currency: 'CHF', fx: null, status: 'ok' },
      pending: false,
      entered_by: 'import'
    },
    suggestion: { verdict: { type: 'none' }, confidence: 0, reasons: [], flags: [] },
    decision: null,
    explanation: 'no matching memory or rule'
  };
}

test('groupByDay puts flags first and days newest first', () => {
  const cards: CardJson[] = [
    tx({ id: 'a', booked_on: '2024-10-12', merchant_raw: 'Cafe Example', amount: 1250 }),
    tx({ id: 'b', booked_on: '2024-10-13', merchant_raw: 'Shop Example', amount: 2000 }),
    {
      kind: 'fixed_flag',
      month: '2024-10',
      bill_id: 'example-rent',
      flag_kind: 'missing',
      ack: null
    }
  ];
  const groups = groupByDay(cards, (iso) => iso);
  assert.equal(groups[0]?.key, 'flags');
  assert.deepEqual(groups.slice(1).map((row) => row.key), ['2024-10-13', '2024-10-12']);
});

test('summariseMonth nets spend, splits parts, and skips excludes', () => {
  const cafe = tx({ id: 'cafe', booked_on: '2024-10-12', merchant_raw: 'Cafe Example', amount: 1250 });
  cafe.decision = {
    tx_id: 'cafe',
    verdict: { type: 'category', category: 'coffee' },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-12T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const deli = tx({ id: 'deli', booked_on: '2024-10-14', merchant_raw: 'Deli Example', amount: 1001 });
  deli.suggestion = {
    verdict: {
      type: 'split',
      parts: [
        { category: 'coffee', amount_cents: 500, currency: 'CHF' },
        { category: 'snacks', amount_cents: 501, currency: 'CHF' }
      ]
    },
    confidence: 0.4,
    reasons: [],
    flags: []
  };
  const transfer = tx({ id: 'xfer', booked_on: '2024-10-16', merchant_raw: 'Transfer Example', amount: 5000 });
  transfer.decision = {
    tx_id: 'xfer',
    verdict: { type: 'exclude', reason: 'transfer' },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-16T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const open = tx({ id: 'shop', booked_on: '2024-10-13', merchant_raw: 'Shop Example', amount: 2000 });
  const summary = summariseMonth([cafe, deli, transfer, open], cats);
  assert.equal(summary.spendCents, 1250 + 1001 + 2000);
  assert.equal(summary.excludedCents, 5000);
  assert.equal(summary.decidedCount, 2);
  assert.equal(summary.openCount, 2);
  assert.equal(summary.rows.find((row) => row.id === 'coffee')?.cents, 1750);
  assert.equal(summary.rows.find((row) => row.id === 'uncategorised')?.cents, 2000);
});

test('filterCards keeps open and flags semantics; all is unfiltered', () => {
  const cafe = tx({ id: 'cafe', booked_on: '2024-10-12', merchant_raw: 'Cafe Example', amount: 1250 });
  cafe.decision = {
    tx_id: 'cafe',
    verdict: { type: 'category', category: 'coffee' },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-12T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const shop = tx({ id: 'shop', booked_on: '2024-10-13', merchant_raw: 'Shop Example', amount: 2000 });
  const flag: CardJson = {
    kind: 'fixed_flag',
    month: '2024-10',
    bill_id: 'example-rent',
    flag_kind: 'missing',
    ack: null
  };
  const acked: CardJson = {
    kind: 'fixed_flag',
    month: '2024-10',
    bill_id: 'example-power',
    flag_kind: 'fixed_changed',
    ack: {
      month: '2024-10',
      bill_id: 'example-power',
      kind: 'fixed_changed',
      decided_at: '2024-10-12T00:00:00.000Z'
    }
  };
  const cards: CardJson[] = [cafe, shop, flag, acked];
  assert.equal(filterCards(cards, 'all').length, 4);
  assert.deepEqual(
    filterCards(cards, 'open').map((card) => (card.kind === 'tx' ? card.tx.id : card.bill_id)),
    ['shop']
  );
  assert.deepEqual(
    filterCards(cards, 'flags').map((card) => (card.kind === 'tx' ? card.tx.id : card.bill_id)),
    ['example-rent']
  );
});
