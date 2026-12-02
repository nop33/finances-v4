import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isoDate, yearMonth } from './dates.js';
import { buildExpencesRow } from './expences.js';
import { categoryId, merchantKey, txId } from './ids.js';
import { cents } from './money.js';
import { resolveMonth, type Rules } from './resolve.js';
import type { Category, Decision, RawTransaction } from './types.js';

const OCT = yearMonth('2024-10');
const COFFEE = categoryId('coffee');
const SNACKS = categoryId('snacks');
const RENT = categoryId('living-rent');
const MISC = categoryId('misc-unmapped');

const CATEGORIES: Category[] = [
  { id: COFFEE, group: 'Food', leaf: 'Coffee', tier: 'want', active: true },
  { id: SNACKS, group: 'Food', leaf: 'Snacks', tier: 'want', active: true },
  { id: RENT, group: 'Living', leaf: 'Rent', tier: 'need', active: true },
  { id: MISC, group: 'Misc', leaf: 'Unmapped', tier: 'want', active: true }
];

const COLS = { coffee: 'C', snacks: 'D', 'living-rent': 'E' };
const EMPTY_RULES: Rules = { exclude: [], categorisation: [] };

function raw(over: Partial<Omit<RawTransaction, 'id'>> & { id: string } & Pick<RawTransaction, 'chf'>): RawTransaction {
  return {
    source: 'neon',
    account: 'neon-chf',
    bookedOn: isoDate('2024-10-12'),
    merchantRaw: 'Cafe Example',
    merchantKey: merchantKey('cafe example'),
    merchantKeyVersion: 1,
    original: { amount: over.chf.amount, currency: 'CHF' },
    pending: false,
    ...over,
    id: txId(over.id)
  };
}

function decided(id: string, verdict: Decision['verdict']): Decision {
  return {
    txId: txId(id),
    verdict,
    rememberMerchant: true,
    decidedAt: '2024-10-20T08:00:00.000Z',
    decidedBy: 'ui',
    rev: 0
  };
}

test('mapped categories fill cells; unmapped spend is listed and not dropped', () => {
  const cafe = raw({
    id: 'tx-cafe',
    chf: { amount: cents(1250), fx: null, status: 'ok' }
  });
  const market = raw({
    id: 'tx-market',
    merchantRaw: 'Example Market',
    merchantKey: merchantKey('example market'),
    chf: { amount: cents(2450), fx: null, status: 'ok' }
  });
  const kiosk = raw({
    id: 'tx-kiosk',
    merchantRaw: 'Mystery Kiosk',
    merchantKey: merchantKey('mystery kiosk'),
    chf: { amount: cents(800), fx: null, status: 'ok' }
  });
  const view = resolveMonth({
    month: OCT,
    raw: [cafe, market, kiosk],
    decisions: new Map([
      [txId('tx-cafe'), decided('tx-cafe', { type: 'category', category: COFFEE })],
      [txId('tx-market'), decided('tx-market', { type: 'category', category: SNACKS })],
      [txId('tx-kiosk'), decided('tx-kiosk', { type: 'category', category: MISC })]
    ]),
    memory: [],
    rules: EMPTY_RULES,
    bills: [],
    acks: [],
    categories: CATEGORIES
  });
  const row = buildExpencesRow(view, COLS);
  assert.deepEqual(row.cells, { C: 1250, D: 2450, E: 0 });
  assert.deepEqual(row.unmapped, [{ category: MISC, amount: 800 }]);
  const cellSum = Object.values(row.cells).reduce((s, n) => s + n, 0);
  const unmappedSum = row.unmapped.reduce((s, u) => s + u.amount, 0);
  assert.equal(cellSum + unmappedSum, view.totals.counted);
  assert.equal(view.totals.counted, 4500);
});

test('a documented expected Expences row matches the counted ledger (parity fixture)', () => {
  const cafe = raw({
    id: 'tx-cafe',
    chf: { amount: cents(1250), fx: null, status: 'ok' }
  });
  const market = raw({
    id: 'tx-market',
    merchantRaw: 'Example Market',
    merchantKey: merchantKey('example market'),
    original: { amount: cents(3700), currency: 'CHF' },
    chf: { amount: cents(3700), fx: null, status: 'ok' }
  });
  const kiosk = raw({
    id: 'tx-kiosk',
    merchantRaw: 'Mystery Kiosk',
    merchantKey: merchantKey('mystery kiosk'),
    chf: { amount: cents(800), fx: null, status: 'ok' }
  });
  const wallet = raw({
    id: 'tx-wallet',
    merchantRaw: 'Example Wallet',
    merchantKey: merchantKey('example wallet'),
    chf: { amount: cents(9000), fx: null, status: 'ok' }
  });
  const view = resolveMonth({
    month: OCT,
    raw: [cafe, market, kiosk, wallet],
    decisions: new Map([
      [txId('tx-cafe'), decided('tx-cafe', { type: 'category', category: COFFEE })],
      [
        txId('tx-market'),
        decided('tx-market', {
          type: 'split',
          parts: [
            { category: COFFEE, amount: cents(1250) },
            { category: SNACKS, amount: cents(2450) }
          ]
        })
      ],
      [txId('tx-kiosk'), decided('tx-kiosk', { type: 'category', category: MISC })],
      [txId('tx-wallet'), decided('tx-wallet', { type: 'exclude', reason: 'top-up' })]
    ]),
    memory: [],
    rules: EMPTY_RULES,
    bills: [],
    acks: [],
    categories: CATEGORIES
  });

  const expectedCells = { C: 2500, D: 2450, E: 0 };
  const expectedUnmapped = [{ category: MISC, amount: 800 }];
  const expectedCounted = 5750;
  const row = buildExpencesRow(view, COLS);
  assert.deepEqual(row.cells, expectedCells);
  assert.deepEqual(row.unmapped, expectedUnmapped);
  assert.equal(view.totals.counted, expectedCounted);
  assert.equal(
    Object.values(row.cells).reduce((s, n) => s + n, 0) + row.unmapped.reduce((s, u) => s + u.amount, 0),
    expectedCounted
  );
  assert.ok(!view.lines.some((line) => line.txId === txId('tx-wallet')));
});
