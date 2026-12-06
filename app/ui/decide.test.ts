import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardJson, TxCardJson } from './api.js';
import { CATEGORY_ICONS } from './category-icon.js';
import {
  categoryIdByLeaf,
  changeCategoryBody,
  changeSplitPartBody,
  confirmBody,
  confirmVerdict,
  defaultSplitExtraCategory,
  initialSplitDraft,
  markAllTxBodies,
  unackedFlags
} from './decide.js';

function tx(over: Partial<TxCardJson['tx']> & { id: string; merchant_raw: string; amount: number }): TxCardJson {
  return {
    kind: 'tx',
    tx: {
      id: over.id,
      source: over.source ?? 'neon',
      account: 'neon-chf',
      booked_on: over.booked_on ?? '2024-10-12',
      merchant_raw: over.merchant_raw,
      merchant_key: over.merchant_raw.toLowerCase(),
      description: null,
      original: { amount_cents: over.amount, currency: 'CHF' },
      chf: { amount_cents: over.amount, currency: 'CHF', fx: null, status: 'ok' },
      pending: false,
      entered_by: 'import'
    },
    suggestion: {
      verdict: { type: 'category', category: 'coffee' },
      confidence: 0.7,
      reasons: [],
      flags: []
    },
    decision: null,
    explanation: 'rule: contains "Cafe"'
  };
}

test('changeCategoryBody posts the picked leaf, marks reviewed, and keeps remember', () => {
  const card = tx({ id: 'tx-shop', merchant_raw: 'Shop Example', amount: 2000 });
  const remembered = changeCategoryBody(card, 'snacks', true);
  assert.deepEqual(remembered, {
    tx_id: 'tx-shop',
    expected_rev: 0,
    verdict: { type: 'category', category: 'snacks' },
    remember: true
  });
  const justOne = changeCategoryBody(card, 'snacks', false);
  assert.equal(justOne.remember, false);
});

test('changeSplitPartBody rewrites one part category and keeps amounts', () => {
  const card = tx({ id: 'tx-split', merchant_raw: 'Cafe Example', amount: 5730 });
  card.decision = {
    tx_id: 'tx-split',
    verdict: {
      type: 'split',
      parts: [
        { category: 'Food/Restaurants', amount_cents: 2865, currency: 'CHF' },
        { category: 'Recreation/Treats', amount_cents: 2865, currency: 'CHF' }
      ]
    },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-14T00:00:00.000Z',
    decided_by: 'ui',
    rev: 2
  };
  const body = changeSplitPartBody(card, 1, 'Food/Groceries', false);
  assert.deepEqual(body, {
    tx_id: 'tx-split',
    expected_rev: 2,
    verdict: {
      type: 'split',
      parts: [
        { category: 'Food/Restaurants', amount_cents: 2865 },
        { category: 'Food/Groceries', amount_cents: 2865 }
      ]
    },
    remember: false
  });

  const three = tx({ id: 'tx-market', merchant_raw: 'Market Example', amount: 6350 });
  three.suggestion.verdict = {
    type: 'split',
    parts: [
      { category: 'Food/Restaurants', amount_cents: 4000, currency: 'CHF' },
      { category: 'Recreation/Treats', amount_cents: 1500, currency: 'CHF' },
      { category: 'Transport/Parking', amount_cents: 850, currency: 'CHF' }
    ]
  };
  const first = changeSplitPartBody(three, 0, 'Food/Groceries', true);
  assert.deepEqual(first?.verdict, {
    type: 'split',
    parts: [
      { category: 'Food/Groceries', amount_cents: 4000 },
      { category: 'Recreation/Treats', amount_cents: 1500 },
      { category: 'Transport/Parking', amount_cents: 850 }
    ]
  });
  assert.equal(first?.expected_rev, 0);
  assert.equal(changeSplitPartBody(card, 9, 'Food/Groceries', true), null);
  assert.equal(changeSplitPartBody(tx({ id: 'tx-shop', merchant_raw: 'Shop Example', amount: 2000 }), 0, 'snacks', true), null);
});

test('confirmBody uses the suggestion until a decision exists', () => {
  const card = tx({ id: 'tx-cafe', merchant_raw: 'Cafe Example', amount: 1250 });
  assert.deepEqual(confirmVerdict(card), { type: 'category', category: 'coffee' });
  const body = confirmBody(card, true);
  assert.equal(body?.tx_id, 'tx-cafe');
  assert.equal(body?.remember, true);
  card.suggestion.verdict = { type: 'none' };
  assert.equal(confirmBody(card, true), null);
});

test('markAllTxBodies confirms open rows that already have a verdict', () => {
  const cafe = tx({ id: 'tx-cafe', merchant_raw: 'Cafe Example', amount: 1250 });
  const shop = tx({ id: 'tx-shop', merchant_raw: 'Shop Example', amount: 2000 });
  shop.suggestion.verdict = { type: 'none' };
  const reviewed = tx({ id: 'tx-deli', merchant_raw: 'Deli Example', amount: 1001 });
  reviewed.decision = {
    tx_id: 'tx-deli',
    verdict: { type: 'category', category: 'snacks' },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-14T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const cards: CardJson[] = [
    cafe,
    shop,
    reviewed,
    { kind: 'fixed_flag', month: '2024-10', bill_id: 'example-rent', flag_kind: 'missing', ack: null }
  ];
  const bodies = markAllTxBodies(cards, true);
  assert.deepEqual(
    bodies.map((row) => row.tx_id),
    ['tx-cafe']
  );
  assert.deepEqual(unackedFlags(cards).map((row) => row.bill_id), ['example-rent']);
});

test('sheet undo and exclude payloads follow the existing decision shape', () => {
  const card = tx({ id: 'tx-transfer', merchant_raw: 'Transfer Example', amount: 5000 });
  card.decision = {
    tx_id: 'tx-transfer',
    verdict: { type: 'exclude', reason: 'transfer' },
    note: 'synthetic',
    remember_merchant: false,
    decided_at: '2024-10-16T00:00:00.000Z',
    decided_by: 'ui',
    rev: 3
  };
  assert.deepEqual(confirmVerdict(card), { type: 'exclude', reason: 'transfer' });
  const body = confirmBody(card, false);
  assert.equal(body?.expected_rev, 3);
  assert.equal(body?.remember, false);
});

test('new split parts after the first default to Treats from the category map', () => {
  const treatsId = categoryIdByLeaf('Treats', CATEGORY_ICONS);
  assert.equal(treatsId, 'Recreation/Treats');
  assert.notEqual(treatsId, 'Treats');

  assert.equal(defaultSplitExtraCategory(CATEGORY_ICONS), 'Recreation/Treats');
  assert.equal(defaultSplitExtraCategory(CATEGORY_ICONS, [], 'Food/Groceries'), 'Food/Groceries');
  assert.equal(
    defaultSplitExtraCategory(CATEGORY_ICONS, [], 'Recreation/Treats'),
    'Recreation/Treats'
  );
  assert.equal(
    defaultSplitExtraCategory({ Treats: true }, [{ id: 'Recreation/Treats', leaf: 'Treats' }]),
    'Recreation/Treats'
  );

  const extra = defaultSplitExtraCategory(CATEGORY_ICONS);
  assert.deepEqual(initialSplitDraft('Food/Restaurants', extra, 2000), {
    even: { a: 'Food/Restaurants', b: 'Recreation/Treats' },
    parts: [
      { category: 'Food/Restaurants', amount_cents: 1000 },
      { category: 'Recreation/Treats', amount_cents: 1000 }
    ]
  });
  assert.deepEqual(initialSplitDraft('Recreation/Treats', extra, 1500), {
    even: { a: 'Recreation/Treats', b: 'Recreation/Treats' },
    parts: [
      { category: 'Recreation/Treats', amount_cents: 750 },
      { category: 'Recreation/Treats', amount_cents: 750 }
    ]
  });
});
