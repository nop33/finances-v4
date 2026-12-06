import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isoDate } from './dates.js';
import { categoryId, merchantKey, txId } from './ids.js';
import { cents } from './money.js';
import {
  GENERIC_GIFT_ID,
  PAID_FOR_SOMEONE_ID,
  fullyLinkedRepayment,
  giftCategoryId,
  isPaidForSomeone,
  isPaybackOverdue,
  paidForSomeoneParts,
  paybackStatusOf,
  paybackView,
  remainingOf,
  replacePaidPartWithGift,
  repaymentCandidates,
  repaymentNetAmount
} from './payback.js';
import type { Category, Decision, RawTransaction } from './types.js';

const GIFT = GENERIC_GIFT_ID;
const MOM = categoryId('Gifts/Donations/Sent-to-mom');
const COFFEE = categoryId('coffee');

function raw(over: Partial<Omit<RawTransaction, 'id'>> & { id: string }): RawTransaction {
  return {
    source: 'neon',
    account: 'neon-chf',
    bookedOn: isoDate('2026-11-10'),
    merchantRaw: 'Example Course',
    merchantKey: merchantKey('example course'),
    merchantKeyVersion: 1,
    original: { amount: cents(18500), currency: 'CHF' },
    chf: { amount: cents(18500), fx: null, status: 'ok' },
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
    decidedAt: '2026-11-10T12:00:00.000Z',
    decidedBy: 'ui',
    rev: 0
  };
}

test('Paid for someone is the Exclude/Paid-for-someone bucket', () => {
  assert.equal(isPaidForSomeone(PAID_FOR_SOMEONE_ID), true);
  assert.equal(isPaidForSomeone('coffee'), false);
  assert.equal(isPaidForSomeone(undefined), false);
});

test('paidForSomeoneParts covers a whole tx and split parts', () => {
  const whole = raw({ id: 'tx-course' });
  assert.deepEqual(
    paidForSomeoneParts(whole, decided('tx-course', { type: 'category', category: PAID_FOR_SOMEONE_ID })),
    [{ txId: whole.id, part: 0, amount: 18500, bookedOn: whole.bookedOn }]
  );
  const dinner = raw({
    id: 'tx-dinner',
    merchantRaw: 'Example Bistro',
    merchantKey: merchantKey('example bistro'),
    original: { amount: cents(12000), currency: 'CHF' },
    chf: { amount: cents(12000), fx: null, status: 'ok' }
  });
  const parts = paidForSomeoneParts(
    dinner,
    decided('tx-dinner', {
      type: 'split',
      parts: [
        { category: COFFEE, amount: cents(4000) },
        { category: PAID_FOR_SOMEONE_ID, amount: cents(8000) }
      ]
    })
  );
  assert.deepEqual(parts, [
    { txId: dinner.id, part: 1, amount: 8000, bookedOn: dinner.bookedOn }
  ]);
  assert.deepEqual(paidForSomeoneParts(whole, decided('tx-course', { type: 'exclude', reason: 'other' })), []);
});

test('status is paid_back when linked >= owed, else waiting', () => {
  assert.equal(paybackStatusOf(cents(8000), cents(8000)), 'paid_back');
  assert.equal(paybackStatusOf(cents(8000), cents(9000)), 'paid_back');
  assert.equal(paybackStatusOf(cents(8000), cents(0)), 'waiting');
  assert.equal(paybackStatusOf(cents(8000), cents(1000)), 'waiting');
  assert.equal(paybackStatusOf(cents(0), cents(0)), null);
  assert.equal(remainingOf(cents(8000), cents(3000)), 5000);
});

test('payback_overdue is warn-ready at 30 days without a full payback', () => {
  const booked = isoDate('2026-11-01');
  assert.equal(isPaybackOverdue(booked, cents(5000), cents(0), isoDate('2026-11-30')), false);
  assert.equal(isPaybackOverdue(booked, cents(5000), cents(0), isoDate('2026-12-01')), true);
  assert.equal(isPaybackOverdue(booked, cents(5000), cents(5000), isoDate('2026-12-10')), false);
  assert.equal(isPaybackOverdue(booked, cents(5000), cents(1000), isoDate('2026-12-01')), true);
});

test('paybackView flags overdue outflows and treats linked incoming as repayment', () => {
  const outflow = raw({ id: 'tx-course', bookedOn: isoDate('2026-11-01') });
  const decision = decided('tx-course', { type: 'category', category: PAID_FOR_SOMEONE_ID });
  const waiting = paybackView(outflow, decision, [], isoDate('2026-11-10'));
  assert.equal(waiting?.role, 'outflow');
  assert.equal(waiting?.status, 'waiting');
  assert.equal(waiting?.overdue, false);
  const overdue = paybackView(outflow, decision, [], isoDate('2026-12-06'));
  assert.equal(overdue?.overdue, true);
  const paid = paybackView(
    outflow,
    decision,
    [
      {
        id: 'link-1',
        repaymentTxId: txId('tx-in'),
        outflowTxId: outflow.id,
        outflowPart: 0,
        amount: cents(18500)
      }
    ],
    isoDate('2026-12-06')
  );
  assert.equal(paid?.status, 'paid_back');
  assert.equal(paid?.overdue, false);

  const incoming = raw({
    id: 'tx-in',
    bookedOn: isoDate('2026-11-12'),
    merchantRaw: 'Example Transfer',
    merchantKey: merchantKey('example transfer'),
    original: { amount: cents(-18500), currency: 'CHF' },
    chf: { amount: cents(-18500), fx: null, status: 'ok' }
  });
  const asRepayment = paybackView(
    incoming,
    null,
    [
      {
        id: 'link-1',
        repaymentTxId: incoming.id,
        outflowTxId: outflow.id,
        outflowPart: 0,
        amount: cents(18500)
      }
    ],
    isoDate('2026-12-06')
  );
  assert.equal(asRepayment?.role, 'repayment');
  assert.equal(asRepayment?.status, 'paid_back');
});

test('repayment candidates stay in the 60-day window and sort by closest amount then date', () => {
  const outflow = raw({ id: 'tx-out' });
  const close = raw({
    id: 'tx-close',
    bookedOn: isoDate('2026-11-20'),
    merchantRaw: 'Close Match',
    merchantKey: merchantKey('close match'),
    original: { amount: cents(-18000), currency: 'CHF' },
    chf: { amount: cents(-18000), fx: null, status: 'ok' }
  });
  const exactLater = raw({
    id: 'tx-exact',
    bookedOn: isoDate('2026-11-25'),
    merchantRaw: 'Exact Match',
    merchantKey: merchantKey('exact match'),
    original: { amount: cents(-18500), currency: 'CHF' },
    chf: { amount: cents(-18500), fx: null, status: 'ok' }
  });
  const tooLate = raw({
    id: 'tx-late',
    bookedOn: isoDate('2027-01-20'),
    merchantRaw: 'Too Late',
    merchantKey: merchantKey('too late'),
    original: { amount: cents(-18500), currency: 'CHF' },
    chf: { amount: cents(-18500), fx: null, status: 'ok' }
  });
  const before = raw({
    id: 'tx-before',
    bookedOn: isoDate('2026-11-01'),
    merchantRaw: 'Earlier',
    merchantKey: merchantKey('earlier'),
    original: { amount: cents(-18500), currency: 'CHF' },
    chf: { amount: cents(-18500), fx: null, status: 'ok' }
  });
  const ids = repaymentCandidates(outflow, cents(18500), [tooLate, close, exactLater, before], new Map()).map(
    (row) => row.txId
  );
  assert.deepEqual(ids, ['tx-exact', 'tx-close']);
});

test('gift conversion prefers Gifts/Donations/Gift then a generic Gift leaf', () => {
  const cats: Category[] = [
    { id: MOM, group: 'Gifts/Donations', leaf: 'Sent-to-mom', tier: 'gifting', active: true },
    { id: GIFT, group: 'Gifts/Donations', leaf: 'Gift', tier: 'gifting', active: true },
    { id: categoryId('Gifts/Donations/Donations'), group: 'Gifts/Donations', leaf: 'Donations', tier: 'gifting', active: true }
  ];
  assert.equal(giftCategoryId(cats), GIFT);
  const withoutExact: Category[] = [
    { id: MOM, group: 'Gifts/Donations', leaf: 'Sent-to-mom', tier: 'gifting', active: true },
    {
      id: categoryId('Gifts/Donations/Gifts'),
      group: 'Gifts/Donations',
      leaf: 'Gifts',
      tier: 'gifting',
      active: true
    }
  ];
  assert.equal(giftCategoryId(withoutExact), 'Gifts/Donations/Gifts');
  const ambiguous: Category[] = [
    { id: MOM, group: 'Gifts/Donations', leaf: 'Sent-to-mom', tier: 'gifting', active: true },
    {
      id: categoryId('Gifts/Donations/Donations'),
      group: 'Gifts/Donations',
      leaf: 'Donations',
      tier: 'gifting',
      active: true
    }
  ];
  assert.equal(giftCategoryId(ambiguous), 'Gifts/Donations/Donations');
});

test('replacePaidPartWithGift moves a whole tx or one split part', () => {
  assert.deepEqual(
    replacePaidPartWithGift({ type: 'category', category: PAID_FOR_SOMEONE_ID }, GIFT),
    { type: 'category', category: GIFT }
  );
  assert.equal(replacePaidPartWithGift({ type: 'category', category: COFFEE }, GIFT), null);
  assert.deepEqual(
    replacePaidPartWithGift(
      {
        type: 'split',
        parts: [
          { category: COFFEE, amount: cents(4000) },
          { category: PAID_FOR_SOMEONE_ID, amount: cents(8000) }
        ]
      },
      GIFT,
      1
    ),
    {
      type: 'split',
      parts: [
        { category: COFFEE, amount: 4000 },
        { category: GIFT, amount: 8000 }
      ]
    }
  );
});

test('repayment netting zeros a fully linked incoming and leaves a remainder', () => {
  assert.equal(repaymentNetAmount(cents(-18500), cents(18500)), null);
  assert.equal(repaymentNetAmount(cents(-18500), cents(10000)), -8500);
  assert.equal(repaymentNetAmount(cents(18500), cents(18500)), 18500);
  assert.equal(fullyLinkedRepayment(-18500, 18500), true);
  assert.equal(fullyLinkedRepayment(-18500, 10000), false);
  assert.equal(fullyLinkedRepayment(18500, 18500), false);
});
