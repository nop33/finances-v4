import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TxCardJson } from './api.js';
import { CATEGORY_ICONS } from './category-icon.js';
import {
  canSaveCustomSplit,
  categoryIdByLeaf,
  changeCategoryBody,
  changeSplitPartBody,
  confirmBody,
  confirmVerdict,
  defaultSplitExtraCategory,
  evenPeopleFromParts,
  evenShareCents,
  fillRemainingPart,
  initialSplitDraft,
  splitRemainder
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

test('changeCategoryBody posts the picked leaf and keeps remember', () => {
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

test('sheet note and exclude payloads follow the existing decision shape', () => {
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
    people: 2,
    parts: [
      { category: 'Food/Restaurants', amount_cents: 1000 },
      { category: 'Recreation/Treats', amount_cents: 1000 }
    ]
  });
  assert.deepEqual(initialSplitDraft('Recreation/Treats', extra, 1500), {
    even: { a: 'Recreation/Treats', b: 'Recreation/Treats' },
    people: 2,
    parts: [
      { category: 'Recreation/Treats', amount_cents: 750 },
      { category: 'Recreation/Treats', amount_cents: 750 }
    ]
  });
});

test('even split leftover cents go to my share and N=2 matches legacy 50/50', () => {
  assert.deepEqual(evenShareCents(10000, 3), [3334, 3333, 3333]);
  assert.equal(evenShareCents(10000, 3).reduce((s, p) => s + p, 0), 10000);
  assert.deepEqual(evenShareCents(1001, 2), [501, 500]);
  const extra = defaultSplitExtraCategory(CATEGORY_ICONS);
  const two = initialSplitDraft('Food/Restaurants', extra, 1001, 2);
  assert.deepEqual(
    two.parts.map((part) => part.amount_cents),
    [501, 500]
  );
  const three = initialSplitDraft('Food/Restaurants', extra, 10000, 3);
  assert.deepEqual(three.parts, [
    { category: 'Food/Restaurants', amount_cents: 3334 },
    { category: extra, amount_cents: 3333 },
    { category: extra, amount_cents: 3333 }
  ]);
  assert.equal(
    evenPeopleFromParts(
      [
        { category: 'Food/Restaurants', amount_cents: 501 },
        { category: extra, amount_cents: 500 }
      ],
      1001
    ),
    2
  );
  assert.equal(evenPeopleFromParts(three.parts, 10000), 3);
  assert.equal(
    evenPeopleFromParts(
      [
        { category: 'Food/Restaurants', amount_cents: 4000 },
        { category: extra, amount_cents: 6000 }
      ],
      10000
    ),
    null
  );
});

test('custom split remaining, over, and save-disabled until allocated cents hit the total', () => {
  assert.deepEqual(splitRemainder(10000, 4000), { remainingCents: 6000, kind: 'remaining' });
  assert.deepEqual(splitRemainder(10000, 10000), { remainingCents: 0, kind: 'balanced' });
  assert.deepEqual(splitRemainder(10000, 10001), { remainingCents: -1, kind: 'over' });
  assert.equal(canSaveCustomSplit(10000, 4000), false);
  assert.equal(canSaveCustomSplit(10000, 10000), true);
  assert.equal(canSaveCustomSplit(10000, 10001), false);
  const parts = [
    { category: 'Food/Restaurants', amount_cents: 4000 },
    { category: 'Recreation/Treats', amount_cents: 0 }
  ];
  assert.deepEqual(fillRemainingPart(parts, 1, 10000), [
    { category: 'Food/Restaurants', amount_cents: 4000 },
    { category: 'Recreation/Treats', amount_cents: 6000 }
  ]);
  assert.deepEqual(
    fillRemainingPart(
      [
        { category: 'Food/Restaurants', amount_cents: 4000 },
        { category: 'Recreation/Treats', amount_cents: 7000 }
      ],
      1,
      10000
    ),
    [
      { category: 'Food/Restaurants', amount_cents: 4000 },
      { category: 'Recreation/Treats', amount_cents: 6000 }
    ]
  );
});
