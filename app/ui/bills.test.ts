import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BillJson } from './api.js';
import {
  billNetCents,
  billShareRowText,
  billShareSheetText,
  frequencyLabel,
  groupMonthlyTotal,
  monthlyFromCharge,
  paidBackRowHint,
  partitionBills,
  shareCaption,
  shareRowHint
} from './bills.js';

function bill(over: Partial<BillJson> & Pick<BillJson, 'bill_id' | 'label'>): BillJson {
  return {
    version: 1,
    effective_from: '2026-01',
    amount_cents: 1500,
    charge_cents: 1500,
    paid_back_cents: 0,
    net_cents: 1500,
    category: 'tech-phone',
    period_months: 1,
    renewal_month: null,
    next_renewal: null,
    group: 'apps',
    merchant_patterns: [],
    cover_any_amount: false,
    share_of: null,
    shared: false,
    cancelled_on: null,
    ends_on: null,
    ended: false,
    status: { kind: 'active', label: 'Active', chip: 'Active' },
    ...over
  };
}

test('frequencyLabel and monthlyFromCharge', () => {
  assert.equal(frequencyLabel(1), 'Monthly');
  assert.equal(frequencyLabel(12), 'Yearly');
  assert.equal(frequencyLabel(27), 'Every 27 months');
  assert.equal(monthlyFromCharge(2000, 1, { numerator: 1, denominator: 5 }), 400);
  assert.equal(monthlyFromCharge(108000, 12, null), 9000);
});

test('partitionBills splits groups and collapsed ended', () => {
  const rows = [
    bill({ bill_id: 'example-rent', label: 'Example Rent', group: 'bills', amount_cents: 80000, charge_cents: 80000 }),
    bill({
      bill_id: 'example-streaming',
      label: 'Example Streaming',
      group: 'apps',
      amount_cents: 1500,
      charge_cents: 1500
    }),
    bill({
      bill_id: 'example-pension',
      label: 'Example Pension',
      group: 'commitments',
      amount_cents: 20000,
      charge_cents: 20000
    }),
    bill({
      bill_id: 'example-old-gym',
      label: 'Example Old Gym',
      group: 'bills',
      ended: true,
      status: { kind: 'ended', label: 'Ended', chip: 'Ended' },
      amount_cents: 7500,
      charge_cents: 7500
    })
  ];
  const got = partitionBills(rows);
  assert.equal(got.live.bills.length, 1);
  assert.equal(got.live.apps.length, 1);
  assert.equal(got.live.commitments.length, 1);
  assert.equal(got.ended.length, 1);
  assert.equal(groupMonthlyTotal(got.live.bills), 80000);
});

test('share captions use the fraction and charge', () => {
  const music = bill({
    bill_id: 'example-family-music',
    label: 'Example Family Music',
    amount_cents: 400,
    charge_cents: 2000,
    net_cents: 400,
    shared: true,
    share_of: { numerator: 1, denominator: 5 }
  });
  assert.equal(shareCaption(music), 'Shared — your share 1/5');
  assert.equal(shareRowHint(music), 'Charge 20.00/mo · your share 4.00');
});

test('review share copy uses the counted share under the full charge', () => {
  const share = { share_cents: 449, charge_cents: 2695, bill_label: 'Example Family Stream' };
  assert.equal(billShareRowText(share), 'your share CHF 4.49');
  assert.equal(billShareSheetText(share), 'your share CHF 4.49 of 26.95 (bill: Example Family Stream)');
});

test('paidBack is distinct from shareOf and nets the owner share', () => {
  const rent = bill({
    bill_id: 'example-rent',
    label: 'Example Rent',
    group: 'bills',
    amount_cents: 300000,
    charge_cents: 300000,
    paid_back_cents: 180000,
    net_cents: 120000
  });
  assert.equal(billNetCents(rent), 120000);
  assert.equal(paidBackRowHint(rent), 'charge 3,000 · others pay back 1,800');
  assert.equal(shareCaption(rent), null);
  assert.equal(shareRowHint(rent), null);
  assert.equal(groupMonthlyTotal([rent]), 120000);
});
