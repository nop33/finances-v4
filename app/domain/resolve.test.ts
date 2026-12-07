import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IGNORE_ID, SELF_TRANSFER_ID } from './buckets.js';
import { isoDate, yearMonth } from './dates.js';
import { buildExpencesRow } from './expences.js';
import { ledgerHash } from './hash.js';
import { categoryId, merchantKey, txId } from './ids.js';
import { buildLedger, roundToCentsSum } from './ledger.js';
import { cents } from './money.js';
import { PAID_FOR_SOMEONE_ID } from './payback.js';
import { resolveMonth, type ResolveMonthInput, type Rules } from './resolve.js';
import type { Category, Decision, RawTransaction } from './types.js';
import type { FixedAck, FixedBill } from './fixed.js';

const OCT = yearMonth('2024-10');
const NOV = yearMonth('2024-11');
const COFFEE = categoryId('coffee');
const SNACKS = categoryId('snacks');
const RENT = categoryId('living-rent');
const MISC = categoryId('misc-unmapped');

const CATEGORIES: Category[] = [
  { id: COFFEE, group: 'Food', leaf: 'Coffee', tier: 'want', active: true },
  { id: SNACKS, group: 'Food', leaf: 'Snacks', tier: 'want', active: true },
  { id: RENT, group: 'Living', leaf: 'Rent', tier: 'need', active: true },
  { id: MISC, group: 'Misc', leaf: 'Unmapped', tier: 'want', active: true },
  { id: SELF_TRANSFER_ID, group: 'Exclude', leaf: 'Self transfer', tier: 'want', active: true },
  { id: IGNORE_ID, group: 'Exclude', leaf: 'Ignore', tier: 'want', active: true }
];

const COLS = { coffee: 'C', snacks: 'D', 'living-rent': 'E' };

const EMPTY_RULES: Rules = { exclude: [], categorisation: [] };

function raw(over: Partial<Omit<RawTransaction, 'id'>> & { id: string }): RawTransaction {
  return {
    source: 'neon',
    account: 'neon-chf',
    bookedOn: isoDate('2024-10-12'),
    merchantRaw: 'Cafe Example',
    merchantKey: merchantKey('cafe example'),
    merchantKeyVersion: 1,
    original: { amount: cents(1250), currency: 'CHF' },
    chf: { amount: cents(1250), fx: null, status: 'ok' },
    pending: false,
    ...over,
    id: txId(over.id)
  };
}

function decided(
  id: string,
  verdict: Decision['verdict'],
  over: Partial<Decision> = {}
): Decision {
  return {
    txId: txId(id),
    verdict,
    rememberMerchant: true,
    decidedAt: '2024-10-20T08:00:00.000Z',
    decidedBy: 'ui',
    rev: 0,
    ...over
  };
}

function bill(over: Partial<FixedBill> = {}): FixedBill {
  return {
    billId: 'example-rent',
    version: 1,
    effectiveFrom: yearMonth('2024-01'),
    amount: cents(80000),
    category: RENT,
    label: 'Example Rent',
    merchantPatterns: ['example landlord'],
    ...over
  };
}

function input(over: Partial<ResolveMonthInput> = {}): ResolveMonthInput {
  return {
    month: OCT,
    raw: [],
    decisions: new Map(),
    memory: [],
    rules: EMPTY_RULES,
    bills: [],
    acks: [],
    categories: CATEGORIES,
    ...over
  };
}

function decisionMap(rows: Decision[]): Map<Decision['txId'], Decision> {
  return new Map(rows.map((row) => [row.txId, row]));
}

test('undecided rows are cards and blockers and are not filed into the ledger', () => {
  const tx = raw({ id: 'tx-cafe' });
  const view = resolveMonth(input({ raw: [tx] }));
  assert.equal(view.lines.length, 0);
  assert.equal(view.totals.counted, 0);
  assert.deepEqual(
    view.blockers.filter((b) => b.kind === 'undecided'),
    [{ kind: 'undecided', txId: tx.id }]
  );
  const card = view.cards.find((c) => c.kind === 'tx');
  assert.equal(card?.kind, 'tx');
  if (card?.kind === 'tx') {
    assert.equal(card.decision, null);
    assert.equal(card.suggestion.verdict.type, 'none');
  }
});

test('a category decision becomes one ledger line with lineId txId:0', () => {
  const tx = raw({ id: 'tx-cafe', chf: { amount: cents(1250), fx: null, status: 'ok' } });
  const view = resolveMonth(
    input({
      raw: [tx],
      decisions: decisionMap([decided('tx-cafe', { type: 'category', category: COFFEE })])
    })
  );
  assert.equal(view.lines.length, 1);
  assert.equal(view.lines[0]?.lineId, 'tx-cafe:0');
  assert.equal(view.lines[0]?.amount, 1250);
  assert.equal(view.lines[0]?.category, COFFEE);
  assert.equal(view.lines[0]?.txId, tx.id);
  assert.equal(view.totals.counted, 1250);
  assert.equal(view.blockers.length, 0);
});

test('a split decision becomes one line per part that sum to the transaction CHF cents', () => {
  const tx = raw({
    id: 'tx-split',
    merchantRaw: 'Example Market',
    merchantKey: merchantKey('example market'),
    original: { amount: cents(3700), currency: 'CHF' },
    chf: { amount: cents(3700), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [tx],
      decisions: decisionMap([
        decided('tx-split', {
          type: 'split',
          parts: [
            { category: COFFEE, amount: cents(1250) },
            { category: SNACKS, amount: cents(2450) }
          ]
        })
      ])
    })
  );
  assert.deepEqual(
    view.lines.map((line) => ({ id: line.lineId, amount: line.amount, category: line.category })),
    [
      { id: 'tx-split:0', amount: 1250, category: COFFEE },
      { id: 'tx-split:1', amount: 2450, category: SNACKS }
    ]
  );
  assert.equal(
    view.lines.reduce((s, line) => s + line.amount, 0),
    tx.chf.amount
  );
  assert.equal(view.totals.counted, 3700);
});

test('same-day identical purchases stay two lines', () => {
  const a = raw({ id: 'tx-cafe-a', bookedOn: isoDate('2024-10-12') });
  const b = raw({ id: 'tx-cafe-b', bookedOn: isoDate('2024-10-12') });
  const view = resolveMonth(
    input({
      raw: [a, b],
      decisions: decisionMap([
        decided('tx-cafe-a', { type: 'category', category: COFFEE }),
        decided('tx-cafe-b', { type: 'category', category: COFFEE })
      ])
    })
  );
  assert.deepEqual(
    view.lines.map((line) => line.lineId),
    ['tx-cafe-a:0', 'tx-cafe-b:0']
  );
  assert.equal(view.totals.counted, 2500);
});

test('an excluded transaction is absent from counted lines, totals, and Expences cells', () => {
  const cafe = raw({ id: 'tx-cafe' });
  const wallet = raw({
    id: 'tx-wallet',
    merchantRaw: 'Example Wallet',
    merchantKey: merchantKey('example wallet'),
    original: { amount: cents(9000), currency: 'CHF' },
    chf: { amount: cents(9000), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [cafe, wallet],
      decisions: decisionMap([
        decided('tx-cafe', { type: 'category', category: COFFEE }),
        decided('tx-wallet', { type: 'exclude', reason: 'top-up' })
      ])
    })
  );
  assert.equal(view.lines.length, 1);
  assert.equal(view.lines[0]?.lineId, 'tx-cafe:0');
  assert.equal(view.totals.counted, 1250);
  const row = buildExpencesRow(view, COLS);
  assert.equal(row.cells.C, 1250);
  assert.equal(
    Object.values(row.cells).reduce((s, n) => s + n, 0) + row.unmapped.reduce((s, u) => s + u.amount, 0),
    1250
  );
});

test('Self transfer and Ignore buckets are absent from counted lines, totals, and Expences', () => {
  const cafe = raw({ id: 'tx-cafe' });
  const xfer = raw({
    id: 'tx-xfer',
    merchantRaw: 'Example Vault',
    merchantKey: merchantKey('example vault'),
    original: { amount: cents(5000), currency: 'CHF' },
    chf: { amount: cents(5000), fx: null, status: 'ok' }
  });
  const noise = raw({
    id: 'tx-noise',
    merchantRaw: 'Example Duplicate',
    merchantKey: merchantKey('example duplicate'),
    original: { amount: cents(1200), currency: 'CHF' },
    chf: { amount: cents(1200), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [cafe, xfer, noise],
      decisions: decisionMap([
        decided('tx-cafe', { type: 'category', category: COFFEE }),
        decided('tx-xfer', { type: 'category', category: SELF_TRANSFER_ID }),
        decided('tx-noise', { type: 'category', category: IGNORE_ID })
      ])
    })
  );
  assert.equal(view.lines.length, 1);
  assert.equal(view.lines[0]?.lineId, 'tx-cafe:0');
  assert.equal(view.totals.counted, 1250);
  const row = buildExpencesRow(view, COLS);
  assert.equal(row.cells.C, 1250);
  assert.equal(row.unmapped.length, 0);
});

test('a covered charge is absent from counted lines; the virtual fixed line is counted', () => {
  const charge = raw({
    id: 'tx-rent',
    merchantRaw: 'Example Landlord Inc',
    merchantKey: merchantKey('example landlord inc'),
    bookedOn: isoDate('2024-10-05'),
    original: { amount: cents(80000), currency: 'CHF' },
    chf: { amount: cents(80000), fx: null, status: 'ok' }
  });
  const uncovered = resolveMonth(input({ raw: [charge], bills: [bill()] }));
  assert.ok(!uncovered.lines.some((line) => line.txId === charge.id));
  assert.ok(uncovered.blockers.some((b) => b.kind === 'undecided' && b.txId === charge.id));

  const view = resolveMonth(
    input({
      raw: [charge],
      bills: [bill()],
      decisions: decisionMap([decided('tx-rent', { type: 'category', category: RENT })])
    })
  );
  assert.ok(!view.lines.some((line) => line.txId === charge.id));
  const fixed = view.lines.find((line) => line.lineId === 'fixed:example-rent:2024-10');
  assert.ok(fixed);
  assert.equal(fixed?.source, 'fixed');
  assert.equal(fixed?.amount, 80000);
  assert.equal(fixed?.category, RENT);
  assert.equal(fixed?.txId, null);
  assert.equal(view.totals.counted, 80000);
  assert.equal(
    view.blockers.filter((b) => b.kind === 'undecided').length,
    0
  );
  const card = view.cards.find((c) => c.kind === 'tx');
  assert.equal(card?.kind, 'tx');
});

test('unacked missing and fixed_changed flags are blockers; acked flags are not', () => {
  const missing = resolveMonth(input({ bills: [bill()] }));
  assert.deepEqual(
    missing.blockers.filter((b) => b.kind === 'fixed_flag'),
    [{ kind: 'fixed_flag', billId: 'example-rent', flagKind: 'missing' }]
  );

  const acks: FixedAck[] = [
    { month: OCT, billId: 'example-rent', kind: 'missing', decidedAt: '2024-10-21T08:00:00.000Z' }
  ];
  const acked = resolveMonth(input({ bills: [bill()], acks }));
  assert.equal(
    acked.blockers.filter((b) => b.kind === 'fixed_flag').length,
    0
  );
});

test('missing FX and a split that does not sum are blockers', () => {
  const fx = raw({
    id: 'tx-fx',
    chf: { amount: cents(0), fx: null, status: 'fx_missing' },
    original: { amount: cents(1000), currency: 'EUR' }
  });
  const split = raw({
    id: 'tx-split',
    original: { amount: cents(3700), currency: 'CHF' },
    chf: { amount: cents(3700), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [fx, split],
      decisions: decisionMap([
        decided('tx-fx', { type: 'category', category: COFFEE }),
        decided('tx-split', {
          type: 'split',
          parts: [
            { category: COFFEE, amount: cents(1000) },
            { category: SNACKS, amount: cents(1000) }
          ]
        })
      ])
    })
  );
  assert.ok(view.blockers.some((b) => b.kind === 'fx_missing' && b.txId === fx.id));
  assert.ok(view.blockers.some((b) => b.kind === 'split_sum' && b.txId === split.id));
});

test('ledgerHash is stable for the same lines, changes if a line is added, and resolveMonth is deterministic', async () => {
  const tx = raw({ id: 'tx-cafe' });
  const once = resolveMonth(
    input({
      raw: [tx],
      decisions: decisionMap([decided('tx-cafe', { type: 'category', category: COFFEE })])
    })
  );
  const twice = resolveMonth(
    input({
      raw: [tx],
      decisions: decisionMap([decided('tx-cafe', { type: 'category', category: COFFEE })])
    })
  );
  assert.deepEqual(once.lines, twice.lines);
  const h1 = await ledgerHash({ lines: once.lines });
  const h2 = await ledgerHash({ lines: twice.lines });
  assert.equal(h1, h2);
  const shuffled = await ledgerHash({
    lines: once.lines.map((line) => ({
      splitwiseAdjustment: line.splitwiseAdjustment,
      reviewed: line.reviewed,
      txId: line.txId,
      amount: line.amount,
      category: line.category,
      merchant: line.merchant,
      source: line.source,
      date: line.date,
      month: line.month,
      lineId: line.lineId
    }))
  });
  assert.equal(shuffled, h1);
  const extra = [...once.lines, { ...once.lines[0]!, lineId: 'tx-other:0' }];
  assert.notEqual(await ledgerHash({ lines: extra }), h1);
});

test('money is integer cents throughout the counted ledger and Expences row', () => {
  const tx = raw({ id: 'tx-cafe' });
  const view = resolveMonth(
    input({
      raw: [tx],
      decisions: decisionMap([decided('tx-cafe', { type: 'category', category: COFFEE })])
    })
  );
  for (const line of view.lines) {
    assert.equal(Number.isSafeInteger(line.amount), true);
  }
  assert.equal(Number.isSafeInteger(view.totals.counted), true);
  const row = buildExpencesRow(view, COLS);
  for (const amount of Object.values(row.cells)) {
    assert.equal(Number.isSafeInteger(amount), true);
  }
});

test('buildLedger returns the MonthView lines', () => {
  const tx = raw({ id: 'tx-cafe' });
  const view = resolveMonth(
    input({
      raw: [tx],
      decisions: decisionMap([decided('tx-cafe', { type: 'category', category: COFFEE })])
    })
  );
  assert.deepEqual(buildLedger(view), view.lines);
});

test('splitwise: what he owes is an expense; what he is owed is negative; linking is display-only', () => {
  const bank = raw({
    id: 'tx-grocer',
    merchantRaw: 'Example Grocer',
    merchantKey: merchantKey('example grocer'),
    bookedOn: isoDate('2024-10-05'),
    original: { amount: cents(4000), currency: 'CHF' },
    chf: { amount: cents(4000), fx: null, status: 'ok' }
  });
  const owed = raw({
    id: 'tx-sw-owed',
    source: 'splitwise',
    merchantRaw: 'Example Grocer lunch',
    merchantKey: merchantKey('example grocer lunch'),
    bookedOn: isoDate('2024-10-06'),
    original: { amount: cents(-1000), currency: 'CHF' },
    chf: { amount: cents(-1000), fx: null, status: 'ok' }
  });
  const owes = raw({
    id: 'tx-sw-owes',
    source: 'splitwise',
    merchantRaw: 'Example Dinner',
    merchantKey: merchantKey('example dinner'),
    bookedOn: isoDate('2024-10-07'),
    original: { amount: cents(1500), currency: 'CHF' },
    chf: { amount: cents(1500), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [bank, owed, owes],
      decisions: decisionMap([
        decided('tx-grocer', { type: 'category', category: COFFEE }),
        decided('tx-sw-owed', { type: 'category', category: COFFEE }),
        decided('tx-sw-owes', { type: 'category', category: COFFEE })
      ])
    })
  );
  const bankLine = view.lines.find((line) => line.txId === bank.id);
  const owedLine = view.lines.find((line) => line.txId === owed.id);
  const owesLine = view.lines.find((line) => line.txId === owes.id);
  assert.equal(bankLine?.amount, 4000);
  assert.equal(bankLine?.splitwiseAdjustment, -1000);
  assert.equal(owedLine?.amount, -1000);
  assert.equal(owedLine?.splitwiseAdjustment, null);
  assert.equal(owesLine?.amount, 1500);
  assert.equal(view.totals.counted, 4500);
});

test('largest-remainder: Expences cells plus unmapped equal the counted ledger total', () => {
  const parts = roundToCentsSum([33, 33, 33], 100);
  assert.equal(parts.reduce((s, n) => s + n, 0), 100);
  const split = raw({
    id: 'tx-split',
    original: { amount: cents(100), currency: 'CHF' },
    chf: { amount: cents(100), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [split],
      decisions: decisionMap([
        decided('tx-split', {
          type: 'split',
          parts: [
            { category: COFFEE, amount: cents(parts[0]!) },
            { category: SNACKS, amount: cents(parts[1]!) },
            { category: MISC, amount: cents(parts[2]!) }
          ]
        })
      ])
    })
  );
  assert.equal(
    view.lines.reduce((s, line) => s + line.amount, 0),
    100
  );
  const row = buildExpencesRow(view, COLS);
  const cellSum = Object.values(row.cells).reduce((s, n) => s + n, 0);
  const unmappedSum = row.unmapped.reduce((s, u) => s + u.amount, 0);
  assert.equal(cellSum + unmappedSum, view.totals.counted);
});

test('Paid for someone is absent from counted lines, totals, and Expences cells', () => {
  const cafe = raw({ id: 'tx-cafe' });
  const course = raw({
    id: 'tx-course',
    merchantRaw: 'Example Course',
    merchantKey: merchantKey('example course'),
    original: { amount: cents(18500), currency: 'CHF' },
    chf: { amount: cents(18500), fx: null, status: 'ok' }
  });
  const dinner = raw({
    id: 'tx-dinner',
    merchantRaw: 'Example Bistro',
    merchantKey: merchantKey('example bistro'),
    original: { amount: cents(12000), currency: 'CHF' },
    chf: { amount: cents(12000), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [cafe, course, dinner],
      decisions: decisionMap([
        decided('tx-cafe', { type: 'category', category: COFFEE }),
        decided('tx-course', { type: 'category', category: PAID_FOR_SOMEONE_ID }),
        decided('tx-dinner', {
          type: 'split',
          parts: [
            { category: COFFEE, amount: cents(4000) },
            { category: PAID_FOR_SOMEONE_ID, amount: cents(8000) }
          ]
        })
      ])
    })
  );
  assert.deepEqual(
    view.lines.map((line) => ({ id: line.lineId, amount: line.amount, category: line.category })),
    [
      { id: 'tx-cafe:0', amount: 1250, category: COFFEE },
      { id: 'tx-dinner:0', amount: 4000, category: COFFEE }
    ]
  );
  assert.equal(view.totals.counted, 5250);
  const row = buildExpencesRow(view, COLS);
  assert.equal(row.cells.C, 5250);
  assert.equal(row.unmapped.length, 0);
});

test('a linked repayment nets the paid-for-someone pair to zero spending', () => {
  const course = raw({
    id: 'tx-course',
    merchantRaw: 'Example Course',
    merchantKey: merchantKey('example course'),
    original: { amount: cents(18500), currency: 'CHF' },
    chf: { amount: cents(18500), fx: null, status: 'ok' }
  });
  const payback = raw({
    id: 'tx-in',
    merchantRaw: 'Example Transfer',
    merchantKey: merchantKey('example transfer'),
    bookedOn: isoDate('2024-10-20'),
    original: { amount: cents(-18500), currency: 'CHF' },
    chf: { amount: cents(-18500), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [course, payback],
      decisions: decisionMap([
        decided('tx-course', { type: 'category', category: PAID_FOR_SOMEONE_ID }),
        decided('tx-in', { type: 'category', category: COFFEE })
      ]),
      paybacks: [
        {
          id: 'link-1',
          repaymentTxId: payback.id,
          outflowTxId: course.id,
          outflowPart: 0,
          amount: cents(18500)
        }
      ]
    })
  );
  assert.equal(view.lines.length, 0);
  assert.equal(view.totals.counted, 0);
  const row = buildExpencesRow(view, COLS);
  assert.equal(row.cells.C, 0);
});

test('splitwise matching is unchanged when a paid-for-someone row is present', () => {
  const bank = raw({
    id: 'tx-grocer',
    merchantRaw: 'Example Grocer',
    merchantKey: merchantKey('example grocer'),
    bookedOn: isoDate('2024-10-05'),
    original: { amount: cents(4000), currency: 'CHF' },
    chf: { amount: cents(4000), fx: null, status: 'ok' }
  });
  const owed = raw({
    id: 'tx-sw-owed',
    source: 'splitwise',
    merchantRaw: 'Example Grocer lunch',
    merchantKey: merchantKey('example grocer lunch'),
    bookedOn: isoDate('2024-10-06'),
    original: { amount: cents(-1000), currency: 'CHF' },
    chf: { amount: cents(-1000), fx: null, status: 'ok' }
  });
  const course = raw({
    id: 'tx-course',
    merchantRaw: 'Example Course',
    merchantKey: merchantKey('example course'),
    original: { amount: cents(18500), currency: 'CHF' },
    chf: { amount: cents(18500), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [bank, owed, course],
      decisions: decisionMap([
        decided('tx-grocer', { type: 'category', category: COFFEE }),
        decided('tx-sw-owed', { type: 'category', category: COFFEE }),
        decided('tx-course', { type: 'category', category: PAID_FOR_SOMEONE_ID })
      ])
    })
  );
  const bankLine = view.lines.find((line) => line.txId === bank.id);
  assert.equal(bankLine?.splitwiseAdjustment, -1000);
  assert.equal(view.lines.some((line) => line.txId === course.id), false);
  assert.equal(view.totals.counted, 3000);
});

test('late health payment covers missing October and is not extra November spend', () => {
  const HEALTH = categoryId('health-insurance');
  const health: FixedBill = {
    billId: 'example-health',
    version: 1,
    effectiveFrom: yearMonth('2024-01'),
    amount: cents(10000),
    category: HEALTH,
    label: 'Example Health',
    merchantPatterns: ['example health fund'],
    coverAnyAmount: true
  };
  const late = raw({
    id: 'tx-health-late',
    bookedOn: isoDate('2024-11-02'),
    merchantRaw: 'Example Health Fund',
    merchantKey: merchantKey('example health fund'),
    original: { amount: cents(10000), currency: 'CHF' },
    chf: { amount: cents(10000), fx: null, status: 'ok' }
  });
  const onTime = raw({
    id: 'tx-health-nov',
    bookedOn: isoDate('2024-11-30'),
    merchantRaw: 'Example Health Fund',
    merchantKey: merchantKey('example health fund'),
    original: { amount: cents(10000), currency: 'CHF' },
    chf: { amount: cents(10000), fx: null, status: 'ok' }
  });
  const categories: Category[] = [
    ...CATEGORIES,
    { id: HEALTH, group: 'Health', leaf: 'Insurance', tier: 'need', active: true }
  ];
  const decisions = decisionMap([
    decided('tx-health-late', { type: 'category', category: HEALTH }),
    decided('tx-health-nov', { type: 'category', category: HEALTH })
  ]);

  const oct = resolveMonth(
    input({ month: OCT, raw: [late, onTime], bills: [health], decisions, categories })
  );
  assert.equal(oct.blockers.filter((b) => b.kind === 'fixed_flag').length, 0);
  assert.deepEqual(
    oct.lines.map((line) => ({ source: line.source, amount: line.amount, txId: line.txId })),
    [{ source: 'fixed', amount: 10000, txId: null }]
  );
  assert.equal(oct.totals.counted, 10000);

  const nov = resolveMonth(
    input({ month: NOV, raw: [late, onTime], bills: [health], decisions, categories })
  );
  assert.equal(nov.lines.filter((line) => line.source === 'fixed').length, 1);
  assert.ok(!nov.lines.some((line) => line.txId === late.id || line.txId === onTime.id));
  assert.equal(nov.totals.counted, 10000);
  const lateCard = nov.cards.find((card) => card.kind === 'tx' && card.tx.id === late.id);
  assert.equal(lateCard?.kind, 'tx');
  if (lateCard?.kind === 'tx') {
    assert.equal(lateCard.explanation, 'covers example-health for 2024-10 (paid late)');
  }
});

test('coverAnyAmount cleaning charges in one month are all covered; bill line stays the bill amount', () => {
  const CLEAN = categoryId('living-cleaning');
  const cleaning: FixedBill = {
    billId: 'example-cleaning',
    version: 1,
    effectiveFrom: OCT,
    amount: cents(8000),
    category: CLEAN,
    label: 'Example Cleaning',
    merchantPatterns: ['example tidy crew'],
    coverAnyAmount: true
  };
  function tidy(id: string, day: string, amount: number): RawTransaction {
    return raw({
      id,
      bookedOn: isoDate(`2024-10-${day}`),
      merchantRaw: 'Example Tidy Crew',
      merchantKey: merchantKey('example tidy crew'),
      original: { amount: cents(amount), currency: 'CHF' },
      chf: { amount: cents(amount), fx: null, status: 'ok' }
    });
  }
  const a = tidy('tx-clean-1', '05', 4500);
  const b = tidy('tx-clean-2', '19', 9200);
  const c = tidy('tx-clean-3', '31', 11000);
  const categories: Category[] = [
    ...CATEGORIES,
    { id: CLEAN, group: 'Living', leaf: 'Cleaning', tier: 'need', active: true }
  ];
  const view = resolveMonth(
    input({
      raw: [a, b, c],
      bills: [cleaning],
      categories,
      decisions: decisionMap([
        decided('tx-clean-1', { type: 'category', category: CLEAN }),
        decided('tx-clean-2', { type: 'category', category: CLEAN }),
        decided('tx-clean-3', { type: 'category', category: CLEAN })
      ])
    })
  );
  assert.equal(view.lines.length, 1);
  assert.equal(view.lines[0]?.source, 'fixed');
  assert.equal(view.lines[0]?.amount, 8000);
  assert.equal(view.totals.counted, 8000);
  assert.ok(!view.lines.some((line) => line.txId != null));
});
