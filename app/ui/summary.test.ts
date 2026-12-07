import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardJson, Category, LedgerLineJson, TxCardJson } from './api.js';
import {
  filterCards,
  groupByDay,
  groupBreakdown,
  leafBreakdown,
  lineCentsSum,
  needsAttention,
  PAID_FOR_SOMEONE_ID,
  monthHeader,
  summariseIncome,
  summariseLedger,
  summariseMonth
} from './summary.js';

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
    verdict: { type: 'category', category: 'Exclude/Self-transfer' },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-16T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const ignored = tx({ id: 'noise', booked_on: '2024-10-18', merchant_raw: 'Example Duplicate', amount: 700 });
  ignored.decision = {
    tx_id: 'noise',
    verdict: { type: 'category', category: 'Exclude/Ignore' },
    note: 'duplicate of a test row',
    remember_merchant: false,
    decided_at: '2024-10-18T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const open = tx({ id: 'shop', booked_on: '2024-10-13', merchant_raw: 'Shop Example', amount: 2000 });
  const summary = summariseMonth([cafe, deli, transfer, ignored, open], cats);
  assert.equal(summary.spendCents, 1250 + 1001 + 2000);
  assert.equal(summary.excludedCents, 5000 + 700);
  assert.equal(summary.rows.some((row) => row.id.startsWith('Exclude/')), false);
  assert.equal(summary.rows.find((row) => row.id === 'coffee')?.cents, 1750);
  assert.equal(summary.rows.find((row) => row.id === 'uncategorised')?.cents, 2000);
});

test('summariseMonth puts a user-created leaf under its group', () => {
  const matchaId = 'Food/Matcha';
  const catsWithLeaf: Category[] = [
    ...cats,
    {
      id: matchaId,
      group: 'Food',
      leaf: 'Matcha',
      tier: 'want',
      active: true,
      sheet_column: 'E',
      user_created: true
    }
  ];
  const cafe = tx({ id: 'cafe', booked_on: '2024-10-12', merchant_raw: 'Cafe Example', amount: 1250 });
  cafe.decision = {
    tx_id: 'cafe',
    verdict: { type: 'category', category: matchaId },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-12T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const summary = summariseMonth([cafe], catsWithLeaf);
  const row = summary.rows.find((item) => item.id === matchaId);
  assert.equal(row?.group, 'Food');
  assert.equal(row?.leaf, 'Matcha');
  assert.equal(row?.cents, 1250);
});

test('summariseMonth skips Paid for someone and nets a linked repayment', () => {
  const catsWithPaid: Category[] = [
    ...cats,
    {
      id: PAID_FOR_SOMEONE_ID,
      group: 'Exclude',
      leaf: 'Paid for someone',
      tier: 'want',
      active: true,
      sheet_column: null
    }
  ];
  const course = tx({ id: 'course', booked_on: '2024-10-10', merchant_raw: 'Example Course', amount: 18500 });
  course.decision = {
    tx_id: 'course',
    verdict: { type: 'category', category: PAID_FOR_SOMEONE_ID },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-10T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const dinner = tx({ id: 'dinner', booked_on: '2024-10-11', merchant_raw: 'Example Bistro', amount: 12000 });
  dinner.decision = {
    tx_id: 'dinner',
    verdict: {
      type: 'split',
      parts: [
        { category: 'coffee', amount_cents: 4000, currency: 'CHF' },
        { category: PAID_FOR_SOMEONE_ID, amount_cents: 8000, currency: 'CHF' }
      ]
    },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-11T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const payback = tx({ id: 'in', booked_on: '2024-10-12', merchant_raw: 'Example Transfer', amount: -18500 });
  payback.payback = {
    role: 'repayment',
    status: 'paid_back',
    owed_cents: 18500,
    linked_cents: 18500,
    overdue: false,
    links: []
  };
  payback.decision = {
    tx_id: 'in',
    verdict: { type: 'category', category: 'coffee' },
    note: null,
    remember_merchant: false,
    decided_at: '2024-10-12T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const summary = summariseMonth([course, dinner, payback], catsWithPaid);
  assert.equal(summary.spendCents, 4000);
  assert.equal(summary.rows.find((row) => row.id === 'coffee')?.cents, 4000);
  assert.equal(summary.rows.find((row) => row.id === PAID_FOR_SOMEONE_ID), undefined);
});

test('filterCards keeps needs-attention; all is unfiltered', () => {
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
  cafe.suggestion = {
    verdict: { type: 'category', category: 'coffee' },
    confidence: 0.9,
    reasons: [],
    flags: []
  };
  const shop = tx({ id: 'shop', booked_on: '2024-10-13', merchant_raw: 'Shop Example', amount: 2000 });
  const low = tx({ id: 'low', booked_on: '2024-10-14', merchant_raw: 'Kiosk Example', amount: 300 });
  low.suggestion = {
    verdict: { type: 'category', category: 'snacks' },
    confidence: 0.4,
    reasons: [],
    flags: []
  };
  const flagged = tx({ id: 'flagged', booked_on: '2024-10-15', merchant_raw: 'New Shop Example', amount: 800 });
  flagged.decision = {
    tx_id: 'flagged',
    verdict: { type: 'category', category: 'snacks' },
    note: null,
    remember_merchant: false,
    decided_at: '2024-10-15T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  flagged.suggestion = {
    verdict: { type: 'category', category: 'snacks' },
    confidence: 0.9,
    reasons: [],
    flags: ['new_merchant']
  };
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
  const cards: CardJson[] = [cafe, shop, low, flagged, flag, acked];
  assert.equal(filterCards(cards, 'all').length, 6);
  assert.equal(needsAttention(cafe), false);
  assert.equal(needsAttention(shop), true);
  assert.equal(needsAttention(low), true);
  assert.equal(needsAttention(flagged), true);
  assert.deepEqual(
    filterCards(cards, 'attention').map((card) => (card.kind === 'tx' ? card.tx.id : card.bill_id)),
    ['shop', 'low', 'flagged', 'example-rent']
  );

  const self = tx({ id: 'self', booked_on: '2024-10-16', merchant_raw: 'Vault Example', amount: 5000 });
  self.decision = {
    tx_id: 'self',
    verdict: { type: 'category', category: 'Exclude/Self-transfer' },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-16T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  self.suggestion = {
    verdict: { type: 'category', category: 'Exclude/Self-transfer' },
    confidence: 0.9,
    reasons: [],
    flags: []
  };
  const ignoreNoted = tx({ id: 'noted', booked_on: '2024-10-17', merchant_raw: 'Noise Example', amount: 100 });
  ignoreNoted.decision = {
    tx_id: 'noted',
    verdict: { type: 'category', category: 'Exclude/Ignore' },
    note: 'duplicate of a test row',
    remember_merchant: false,
    decided_at: '2024-10-17T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  const ignoreEmpty = tx({ id: 'empty', booked_on: '2024-10-18', merchant_raw: 'Skip Example', amount: 200 });
  ignoreEmpty.decision = {
    tx_id: 'empty',
    verdict: { type: 'category', category: 'Exclude/Ignore' },
    note: null,
    remember_merchant: false,
    decided_at: '2024-10-18T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
  assert.equal(needsAttention(self), false);
  assert.equal(needsAttention(ignoreNoted), false);
  assert.equal(needsAttention(ignoreEmpty), true);
});

function line(over: Partial<LedgerLineJson> & Pick<LedgerLineJson, 'line_id' | 'date' | 'source' | 'merchant' | 'category' | 'amount_cents'>): LedgerLineJson {
  return {
    month: '2024-10',
    currency: 'CHF',
    tx_id: over.tx_id ?? (over.source === 'fixed' ? null : over.line_id.replace(/:\d+$/, '')),
    splitwise_adjustment: over.splitwise_adjustment ?? null,
    reviewed: true,
    ...over
  };
}

test('breakdown totals equal the month summary for a bill, Splitwise adjustment, and negative row', () => {
  const cats: Category[] = [
    { id: 'Home/Rent', group: 'Home', leaf: 'Rent', tier: 'need', active: true, sheet_column: null },
    { id: 'Food/Groceries', group: 'Food', leaf: 'Groceries', tier: 'need', active: true, sheet_column: null }
  ];
  const lines: LedgerLineJson[] = [
    line({
      line_id: 'fixed:example-rent:2024-10',
      date: '2024-10-01',
      source: 'fixed',
      merchant: 'Example Rent',
      category: 'Home/Rent',
      amount_cents: 80000,
      tx_id: null
    }),
    line({
      line_id: 'tx-sw-rent:0',
      date: '2024-10-18',
      source: 'splitwise',
      merchant: 'Example Flatmate',
      category: 'Home/Rent',
      amount_cents: -20000
    }),
    line({
      line_id: 'tx-grocer:0',
      date: '2024-10-05',
      source: 'neon',
      merchant: 'Example Grocer',
      category: 'Food/Groceries',
      amount_cents: 4000,
      splitwise_adjustment: -1000
    }),
    line({
      line_id: 'tx-sw-groc:0',
      date: '2024-10-06',
      source: 'splitwise',
      merchant: 'Example Grocer lunch',
      category: 'Food/Groceries',
      amount_cents: -1000
    })
  ];
  const summary = summariseLedger(lines, cats);
  const home = groupBreakdown(summary, 'Home');
  const rent = leafBreakdown(summary, 'Home/Rent');
  const groceries = leafBreakdown(summary, 'Food/Groceries');

  assert.equal(rent?.cents, 60000);
  assert.equal(lineCentsSum(rent?.lines ?? []), rent?.cents);
  assert.equal(home?.cents, rent?.cents);
  assert.equal(lineCentsSum(home?.leaves.flatMap((row) => row.lines) ?? []), home?.cents);
  assert.equal(groceries?.cents, 3000);
  assert.equal(lineCentsSum(groceries?.lines ?? []), groceries?.cents);
  assert.equal(summary.spendCents, 63000);
  assert.equal(
    summary.groups.reduce((sum, group) => sum + group.cents, 0),
    summary.spendCents
  );

  assert.ok(rent?.lines.some((row) => row.source === 'fixed' && row.amount_cents === 80000));
  assert.ok(rent?.lines.some((row) => row.source === 'splitwise' && row.amount_cents < 0));
  assert.ok(groceries?.lines.some((row) => row.splitwise_adjustment === -1000));
  assert.deepEqual(
    rent?.lines.map((row) => row.date),
    ['2024-10-18', '2024-10-01']
  );
});

test('income is excluded from spend and shown separately with leftover and savings rate', () => {
  const catsWithIncome: Category[] = [
    ...cats,
    { id: 'Income/Salary', group: 'Income', leaf: 'Salary', tier: 'want', active: true, sheet_column: null, kind: 'income' }
  ];
  const salary = tx({
    id: 'salary',
    booked_on: '2024-10-25',
    merchant_raw: 'Example Employer AG',
    amount: -500000
  });
  salary.decision = {
    tx_id: 'salary',
    verdict: { type: 'category', category: 'Income/Salary' },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-25T00:00:00.000Z',
    decided_by: 'ui',
    rev: 1
  };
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
  const cardsSummary = summariseMonth([cafe, salary], catsWithIncome);
  assert.equal(cardsSummary.spendCents, 1250);
  assert.equal(cardsSummary.rows.find((row) => row.id === 'Income/Salary'), undefined);

  const lines: LedgerLineJson[] = [
    line({
      line_id: 'tx-cafe:0',
      date: '2024-10-12',
      source: 'neon',
      merchant: 'Cafe Example',
      category: 'coffee',
      amount_cents: 1250
    }),
    line({
      line_id: 'tx-salary:0',
      date: '2024-10-25',
      source: 'neon',
      merchant: 'Example Employer AG',
      category: 'Income/Salary',
      amount_cents: -500000
    })
  ];
  const expenses = summariseLedger(lines, catsWithIncome);
  const income = summariseIncome(lines, catsWithIncome);
  assert.equal(expenses.spendCents, 1250);
  assert.equal(expenses.groups.some((group) => group.group === 'Income'), false);
  assert.equal(income.spendCents, -500000);
  assert.equal(income.groups[0]?.leaves[0]?.id, 'Income/Salary');
  const header = monthHeader(expenses.spendCents, income.spendCents);
  assert.equal(header.incomeCents, 500000);
  assert.equal(header.expenseCents, 1250);
  assert.equal(header.leftoverCents, 498750);
  assert.equal(header.savingsRate, 498750 / 500000);
  assert.equal(monthHeader(1250, 0).savingsRate, null);
});
