import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yearMonth } from './dates.js';
import { isoDate } from './dates.js';
import {
  amountsMatchBill,
  assertFixedBill,
  billPeriodMonths,
  billStatus,
  coveredBillShare,
  countedFromCharge,
  expectedChargeCents,
  fixedLineId,
  frequencyLabel,
  billNetCents,
  groupTotals,
  hasMerchantPattern,
  isBillActive,
  isBillDue,
  matchBills,
  matchesBillPattern,
  nextRenewalOnOrAfter,
  upcomingRenewals,
  type BillCharge,
  type FixedAck,
  type FixedBill
} from './fixed.js';
import { ledgerHash } from './hash.js';
import { categoryId, txId } from './ids.js';
import { cents } from './money.js';

const RENT = categoryId('living-rent');
const INSURANCE = categoryId('health-insurance');
const PHONE = categoryId('tech-phone');
const GYM = categoryId('living-gym');
const OCT = yearMonth('2024-10');
const MAR = yearMonth('2024-03');
const JAN = yearMonth('2024-01');
const FEB = yearMonth('2024-02');
const MAY = yearMonth('2024-05');
const JUN = yearMonth('2024-06');
const NOV = yearMonth('2024-11');

function bill(over: Partial<FixedBill> & Pick<FixedBill, 'billId' | 'label'>): FixedBill {
  return {
    version: 1,
    effectiveFrom: yearMonth('2020-01'),
    amount: cents(80000),
    category: RENT,
    ...over
  };
}

function charge(id: string, merchant: string, amount: number, bookedOn?: string): BillCharge {
  return {
    id: txId(id),
    merchant,
    amount: cents(amount),
    ...(bookedOn ? { bookedOn: isoDate(bookedOn) } : {})
  };
}

const EXAMPLE_RENT = bill({
  billId: 'example-rent',
  label: 'Example Rent',
  merchantPatterns: ['example landlord', 'example property']
});

const EXAMPLE_INSURANCE = bill({
  billId: 'example-insurance',
  label: 'Example Insurance',
  category: INSURANCE,
  amount: cents(9000),
  renewalMonth: 3,
  merchantPatterns: ['^example insurance.*co$']
});

const EXAMPLE_PHONE = bill({
  billId: 'example-phone-no-pattern',
  label: 'Example Phone',
  category: PHONE,
  amount: cents(5000)
});

const EXAMPLE_GYM = bill({
  billId: 'example-gym',
  label: 'Example Gym',
  category: GYM,
  amount: cents(7500),
  effectiveFrom: JUN
});

test('assertFixedBill rejects invalid period and renewal', () => {
  assert.throws(
    () => assertFixedBill(bill({ billId: 'x', label: 'X', renewalMonth: 13 })),
    /invalid renewalMonth/
  );
  assert.throws(
    () => assertFixedBill(bill({ billId: 'x', label: 'X', periodMonths: 3 })),
    /renewalMonth/
  );
  assert.throws(
    () => assertFixedBill(bill({ billId: 'x', label: 'X', amount: cents(0) })),
    /invalid amount/
  );
});

test('isBillActive uses effectiveFrom and ended', () => {
  const open = bill({ billId: 'x', label: 'X' });
  assert.equal(isBillActive(open, JAN), true);
  assert.equal(isBillActive(open, yearMonth('2024-12')), true);

  const fromJune = bill({ billId: 'x', label: 'X', effectiveFrom: JUN });
  assert.equal(isBillActive(fromJune, MAY), false);
  assert.equal(isBillActive(fromJune, JUN), true);
  assert.equal(isBillActive(fromJune, yearMonth('2024-07')), true);

  const ended = bill({ billId: 'x', label: 'X', ended: true, effectiveFrom: JUN });
  assert.equal(isBillActive(ended, JUN), false);
});

test('isBillDue and expectedChargeCents follow periodMonths', () => {
  const monthly = bill({ billId: 'x', label: 'X' });
  assert.equal(isBillDue(monthly, JAN), true);
  assert.equal(isBillDue(monthly, yearMonth('2024-12')), true);
  assert.equal(expectedChargeCents(monthly), 80000);
  assert.equal(billPeriodMonths(monthly), 1);

  const annual = bill({ billId: 'x', label: 'X', amount: cents(9000), renewalMonth: 3 });
  assert.equal(isBillDue(annual, JAN), false);
  assert.equal(isBillDue(annual, MAR), true);
  assert.equal(isBillDue(annual, yearMonth('2024-12')), false);
  assert.equal(expectedChargeCents(annual), 108000);
  assert.equal(billPeriodMonths(annual), 12);

  const quarterly = bill({
    billId: 'x',
    label: 'X',
    amount: cents(3000),
    periodMonths: 3,
    renewalMonth: 1
  });
  assert.equal(isBillDue(quarterly, JAN), true);
  assert.equal(isBillDue(quarterly, FEB), false);
  assert.equal(isBillDue(quarterly, yearMonth('2024-04')), true);
  assert.equal(isBillDue(quarterly, yearMonth('2024-07')), true);
  assert.equal(isBillDue(quarterly, OCT), true);
  assert.equal(isBillDue(quarterly, yearMonth('2024-12')), false);
  assert.equal(billPeriodMonths(quarterly), 3);
  assert.equal(expectedChargeCents(quarterly), 9000);
});

test('matchesBillPattern and amountsMatchBill', () => {
  const none = bill({ billId: 'x', label: 'X' });
  assert.equal(matchesBillPattern('Any Merchant', none), false);
  assert.equal(hasMerchantPattern(none), false);
  assert.equal(hasMerchantPattern({ ...none, merchantPatterns: [] }), false);
  assert.equal(hasMerchantPattern({ ...none, merchantPatterns: ['example landlord'] }), true);

  const simple = bill({
    billId: 'x',
    label: 'X',
    merchantPatterns: ['example landlord', 'example property']
  });
  assert.equal(matchesBillPattern('Example Landlord Inc', simple), true);
  assert.equal(matchesBillPattern('Example Property Desk', simple), true);
  assert.equal(matchesBillPattern('Unrelated Kiosk', simple), false);

  const regex = bill({
    billId: 'x',
    label: 'X',
    merchantPatterns: ['^example insurance.*co$']
  });
  assert.equal(matchesBillPattern('Example Insurance Company Co', regex), true);
  assert.equal(matchesBillPattern('Example Insurance Co', regex), true);
  assert.equal(matchesBillPattern('Example Insurance Inc', regex), false);
  assert.equal(matchesBillPattern('Best Example Insurance Co', regex), false);

  assert.equal(amountsMatchBill(cents(400), cents(400)), true);
  assert.equal(amountsMatchBill(cents(440), cents(400)), true);
  assert.equal(amountsMatchBill(cents(360), cents(400)), true);
  assert.equal(amountsMatchBill(cents(2695), cents(400)), false);
  assert.equal(amountsMatchBill(cents(87200), cents(80000)), true);
  assert.equal(amountsMatchBill(cents(88800), cents(80000)), false);
});

test('matchBills emits a virtual line per active bill and does not invent charges', () => {
  const got = matchBills(OCT, [EXAMPLE_RENT, EXAMPLE_PHONE, EXAMPLE_INSURANCE], [], []);
  assert.equal(got.lines.length, 3);
  const rent = got.lines.find((line) => line.billId === 'example-rent');
  assert.ok(rent);
  assert.equal(rent.lineId, 'fixed:example-rent:2024-10');
  assert.equal(rent.amount, 80000);
  assert.equal(rent.category, RENT);
  assert.equal(rent.label, 'Example Rent');
  const phone = got.lines.find((line) => line.billId === 'example-phone-no-pattern');
  assert.ok(phone);
  assert.equal(phone.amount, 5000);
  assert.deepEqual(got.coverage, []);
});

test('matchBills skips a bill that is not yet effective or has ended', () => {
  assert.equal(matchBills(MAY, [EXAMPLE_GYM], [], []).lines.length, 0);
  const june = matchBills(JUN, [EXAMPLE_GYM], [], []).lines;
  assert.equal(june.length, 1);
  assert.equal(june[0]?.amount, 7500);

  const living = bill({ billId: 'example-parking', label: 'Example Parking', amount: cents(2500) });
  const ended = {
    ...living,
    version: 2,
    effectiveFrom: JUN,
    ended: true
  };
  assert.ok(matchBills(MAY, [living, ended], [], []).lines.find((l) => l.billId === 'example-parking'));
  assert.equal(matchBills(JUN, [living, ended], [], []).lines.length, 0);
});

test('matchBills covers an in-band Example Landlord charge in cents', () => {
  const txs = [charge('bank1', 'Example Landlord Inc', 80000)];
  const got = matchBills(OCT, [EXAMPLE_RENT], txs, []);
  assert.deepEqual(got.coverage, [{ txId: txId('bank1'), billId: 'example-rent' }]);
  assert.deepEqual(got.flags, []);
  assert.equal(got.lines[0]?.lineId, fixedLineId('example-rent', OCT));
});

test('matchBills covers a pattern match within 10% and flags a >2% change', () => {
  const inBand = matchBills(OCT, [EXAMPLE_RENT], [charge('bank1', 'Example Landlord Inc', 87200)], []);
  assert.deepEqual(inBand.coverage, [{ txId: txId('bank1'), billId: 'example-rent' }]);
  assert.deepEqual(inBand.flags, [{ billId: 'example-rent', kind: 'fixed_changed' }]);

  const tiny = matchBills(OCT, [EXAMPLE_RENT], [charge('bank1', 'Example Landlord Inc', 80800)], []);
  assert.deepEqual(tiny.coverage, [{ txId: txId('bank1'), billId: 'example-rent' }]);
  assert.deepEqual(tiny.flags, []);

  const off = matchBills(OCT, [EXAMPLE_RENT], [charge('bank1', 'Example Landlord Inc', 88800)], []);
  assert.deepEqual(off.coverage, []);
  assert.deepEqual(off.flags, [{ billId: 'example-rent', kind: 'missing' }]);
});

test('matchBills is missing only in a due month', () => {
  const jan = matchBills(JAN, [EXAMPLE_INSURANCE], [], []);
  assert.ok(jan.lines.find((l) => l.billId === 'example-insurance'));
  assert.deepEqual(jan.flags, []);

  const mar = matchBills(MAR, [EXAMPLE_INSURANCE], [], []);
  assert.deepEqual(mar.flags, [{ billId: 'example-insurance', kind: 'missing' }]);
  assert.equal(mar.lines[0]?.amount, 9000);

  const oct = matchBills(OCT, [EXAMPLE_INSURANCE], [], []);
  assert.deepEqual(oct.flags, []);
});

test('matchBills covers the annual Example Insurance charge at the yearly amount', () => {
  const txs = [charge('bank1', 'Example Insurance Company Co', 108000)];
  const got = matchBills(MAR, [EXAMPLE_INSURANCE], txs, []);
  assert.deepEqual(got.coverage, [{ txId: txId('bank1'), billId: 'example-insurance' }]);
  assert.deepEqual(got.flags, []);
  assert.equal(got.lines[0]?.amount, 9000);
});

test('quarterly bill is missing only in a due month', () => {
  const tax = bill({
    billId: 'example-tax',
    label: 'Example Quarterly Tax',
    category: PHONE,
    amount: cents(3000),
    periodMonths: 3,
    renewalMonth: 1,
    merchantPatterns: ['example tax office']
  });
  assert.deepEqual(matchBills(JAN, [tax], [], []).flags, [{ billId: 'example-tax', kind: 'missing' }]);
  assert.deepEqual(matchBills(FEB, [tax], [], []).flags, []);
});

test('shareOf covers a larger family-plan charge without fixed_changed', () => {
  const phone = bill({
    billId: 'example-phone',
    label: 'Example Phone Share',
    category: PHONE,
    amount: cents(4000),
    merchantPatterns: ['example carrier'],
    shareOf: true
  });
  const got = matchBills(OCT, [phone], [charge('bank1', 'Example Carrier Family', 24000)], []);
  assert.deepEqual(got.coverage, [{ txId: txId('bank1'), billId: 'example-phone' }]);
  assert.deepEqual(got.flags, []);
  assert.equal(got.lines[0]?.amount, 4000);
});

test('shareOf does not cover a matching charge smaller than the bill', () => {
  const phone = bill({
    billId: 'example-phone',
    label: 'Example Phone Share',
    category: PHONE,
    amount: cents(4000),
    merchantPatterns: ['example carrier'],
    shareOf: true
  });
  const got = matchBills(OCT, [phone], [charge('bank1', 'Example Carrier Family', 2400)], []);
  assert.deepEqual(got.coverage, []);
  assert.deepEqual(got.flags, [{ billId: 'example-phone', kind: 'missing' }]);
});

test('coverAnyAmount covers an off-band charge and flags fixed_changed', () => {
  const rent = { ...EXAMPLE_RENT, coverAnyAmount: true };
  const got = matchBills(OCT, [rent], [charge('bank1', 'Example Landlord 2400', 240000)], []);
  assert.deepEqual(got.coverage, [{ txId: txId('bank1'), billId: 'example-rent' }]);
  assert.deepEqual(got.flags, [{ billId: 'example-rent', kind: 'fixed_changed' }]);
});

test('a single off-band same-merchant purchase is not covered', () => {
  const tools = bill({
    billId: 'example-tools',
    label: 'Example Yearly Tools',
    category: PHONE,
    amount: cents(1000),
    renewalMonth: 10,
    merchantPatterns: ['^example tool']
  });
  const oct = matchBills(OCT, [tools], [charge('bank1', 'Example Tool 50', 5000)], []);
  assert.deepEqual(oct.coverage, []);
  assert.deepEqual(oct.flags, [{ billId: 'example-tools', kind: 'missing' }]);

  const nov = matchBills(NOV, [tools], [charge('bank1', 'Example Tool 50', 5000)], []);
  assert.deepEqual(nov.coverage, []);
  assert.deepEqual(nov.flags, []);
});

test('in-band match covers one charge and leaves an extra same-merchant purchase', () => {
  const phone = bill({
    billId: 'example-phone',
    label: 'Example Phone Share',
    category: PHONE,
    amount: cents(400),
    merchantPatterns: ['example carrier']
  });
  const got = matchBills(
    OCT,
    [phone],
    [charge('bank1', 'Example Carrier Family', 400), charge('bank2', 'Example Carrier Family', 2700)],
    []
  );
  assert.deepEqual(got.coverage, [{ txId: txId('bank1'), billId: 'example-phone' }]);
  assert.deepEqual(got.flags, []);
});

test('matchBills does not guess which off-amount charge is the bill', () => {
  const got = matchBills(
    OCT,
    [EXAMPLE_RENT],
    [charge('bank1', 'Example Landlord A', 240000), charge('bank2', 'Example Landlord B', 160000)],
    []
  );
  assert.deepEqual(got.coverage, []);
  assert.deepEqual(got.flags, [{ billId: 'example-rent', kind: 'missing' }]);
});

test('coverAnyAmount covers every matching charge in the month', () => {
  const rent = { ...EXAMPLE_RENT, coverAnyAmount: true };
  const got = matchBills(
    OCT,
    [rent],
    [charge('bank1', 'Example Landlord A', 240000), charge('bank2', 'Example Landlord B', 160000)],
    []
  );
  assert.deepEqual(got.coverage, [
    { txId: txId('bank1'), billId: 'example-rent' },
    { txId: txId('bank2'), billId: 'example-rent' }
  ]);
  assert.deepEqual(got.flags, [{ billId: 'example-rent', kind: 'fixed_changed' }]);
  assert.equal(got.lines.length, 1);
  assert.equal(got.lines[0]?.amount, 80000);
});

test('turning off coverAnyAmount uncovers an off-band charge', () => {
  const tools = bill({
    billId: 'example-tools',
    label: 'Example Tools',
    category: PHONE,
    amount: cents(1000),
    merchantPatterns: ['example tool'],
    coverAnyAmount: true
  });
  const txs = [charge('bank1', 'Example Tool Shop', 5000)];
  const covered = matchBills(OCT, [tools], txs, []);
  assert.equal(covered.coverage.length, 1);
  const uncovered = matchBills(OCT, [{ ...tools, coverAnyAmount: false }], txs, []);
  assert.deepEqual(uncovered.coverage, []);
  assert.deepEqual(uncovered.flags, [{ billId: 'example-tools', kind: 'missing' }]);
});

test('a pattern-less bill never covers a charge', () => {
  const txs = [charge('phone-charge', 'Example Carrier Co', 5000)];
  const got = matchBills(OCT, [EXAMPLE_PHONE], txs, []);
  assert.deepEqual(got.coverage, []);
  assert.deepEqual(got.flags, []);
  assert.equal(got.lines.length, 1);
});

test('unrelated merchants are not covered', () => {
  const got = matchBills(OCT, [EXAMPLE_RENT], [charge('bank1', 'Example Grocery', 15000)], []);
  assert.deepEqual(got.coverage, []);
});

test('an ack suppresses the matching flag and leaves the other', () => {
  const txs = [charge('bank1', 'Example Landlord Inc', 84000)];
  const missing = matchBills(OCT, [EXAMPLE_RENT], [], []);
  assert.deepEqual(missing.flags, [{ billId: 'example-rent', kind: 'missing' }]);
  const ackedMissing: FixedAck[] = [{ month: OCT, billId: 'example-rent', kind: 'missing' }];
  assert.deepEqual(matchBills(OCT, [EXAMPLE_RENT], [], ackedMissing).flags, []);

  const changed = matchBills(OCT, [EXAMPLE_RENT], txs, []);
  assert.deepEqual(changed.flags, [{ billId: 'example-rent', kind: 'fixed_changed' }]);
  const ackedChanged: FixedAck[] = [{ month: OCT, billId: 'example-rent', kind: 'fixed_changed' }];
  assert.deepEqual(matchBills(OCT, [EXAMPLE_RENT], txs, ackedChanged).flags, []);
  assert.equal(matchBills(OCT, [EXAMPLE_RENT], txs, ackedChanged).coverage.length, 1);

  const otherMonth: FixedAck[] = [{ month: NOV, billId: 'example-rent', kind: 'missing' }];
  assert.deepEqual(matchBills(OCT, [EXAMPLE_RENT], [], otherMonth).flags, [
    { billId: 'example-rent', kind: 'missing' }
  ]);
});

test('a later bill version does not change an earlier month hash', async () => {
  const v1 = bill({
    billId: 'example-rent',
    label: 'Example Rent',
    amount: cents(80000),
    merchantPatterns: ['example landlord'],
    version: 1,
    effectiveFrom: JAN
  });
  const txs = [charge('bank1', 'Example Landlord Inc', 80000)];
  const first = matchBills(MAR, [v1], txs, []);
  const hash1 = await ledgerHash({ lines: first.lines, coverage: first.coverage });
  const v2 = {
    ...v1,
    version: 2,
    effectiveFrom: JUN,
    amount: cents(90000)
  };
  const second = matchBills(MAR, [v1, v2], txs, []);
  assert.deepEqual(second, first);
  assert.equal(await ledgerHash({ lines: second.lines, coverage: second.coverage }), hash1);
  const june = matchBills(JUN, [v1, v2], txs, []);
  assert.equal(june.lines[0]?.amount, 90000);
  assert.notEqual(await ledgerHash({ lines: june.lines, coverage: june.coverage }), hash1);
});

test('matchBills is idempotent', () => {
  const txs = [charge('bank1', 'Example Landlord Inc', 80000)];
  const a = matchBills(OCT, [EXAMPLE_RENT, EXAMPLE_PHONE], txs, []);
  const b = matchBills(OCT, [EXAMPLE_RENT, EXAMPLE_PHONE], txs, []);
  assert.deepEqual(a, b);
});

test('periodMonths allows 1..60 and nextRenewal derives due months', () => {
  assert.throws(
    () => assertFixedBill(bill({ billId: 'x', label: 'X', periodMonths: 61, nextRenewal: '2024-01' })),
    /invalid periodMonths/
  );
  const deal = bill({
    billId: 'example-phone-deal',
    label: 'Example Phone Deal',
    category: PHONE,
    amount: cents(2900),
    periodMonths: 27,
    nextRenewal: '2024-01-15'
  });
  assertFixedBill(deal);
  assert.equal(billPeriodMonths(deal), 27);
  assert.equal(isBillDue(deal, JAN), true);
  assert.equal(isBillDue(deal, FEB), false);
  assert.equal(isBillDue(deal, yearMonth('2026-04')), true);
  assert.equal(isBillDue(deal, yearMonth('2026-05')), false);
  assert.equal(frequencyLabel(27), 'Every 27 months');
});

test('isBillDue keeps renewalMonth behaviour when nextRenewal is absent', () => {
  const annual = bill({ billId: 'x', label: 'X', amount: cents(9000), renewalMonth: 3 });
  assert.equal(isBillDue(annual, MAR), true);
  assert.equal(isBillDue(annual, JAN), false);
});

test('billStatus derives active, cancelled-until-end, and ended', () => {
  const today = isoDate('2026-12-07');
  const active = bill({
    billId: 'example-streaming',
    label: 'Example Streaming',
    nextRenewal: '2027-03-12'
  });
  assert.equal(billStatus(active, today).kind, 'active');
  assert.equal(billStatus(active, today).chip, 'Renews 12 Mar');

  const cancelled = bill({
    billId: 'example-vpn',
    label: 'Example VPN',
    cancelledOn: isoDate('2026-12-01'),
    endsOn: isoDate('2027-04-03')
  });
  assert.equal(billStatus(cancelled, today).kind, 'cancelled');
  assert.equal(billStatus(cancelled, today).chip, 'Cancelled · ends 3 Apr');
  assert.equal(billStatus(cancelled, isoDate('2027-04-04')).kind, 'ended');

  const endedFlag = bill({
    billId: 'example-gym',
    label: 'Example Gym',
    ended: true
  });
  assert.equal(billStatus(endedFlag, today).kind, 'ended');
  assert.equal(billStatus(endedFlag, today).chip, 'Ended');
});

test('cancelled bills count in matchBills through endsOn month only', () => {
  const vpn = bill({
    billId: 'example-vpn',
    label: 'Example VPN',
    category: PHONE,
    amount: cents(800),
    cancelledOn: isoDate('2026-03-01'),
    endsOn: isoDate('2026-04-03')
  });
  assert.equal(matchBills(yearMonth('2026-04'), [vpn], [], []).lines.length, 1);
  assert.equal(matchBills(yearMonth('2026-05'), [vpn], [], []).lines.length, 0);
  assert.equal(isBillActive(vpn, yearMonth('2026-04')), true);
  assert.equal(isBillActive(vpn, yearMonth('2026-05')), false);
});

test('groupTotals use owner share, exclude ended, include cancelled-until-end', () => {
  const today = isoDate('2026-12-07');
  const rent = bill({
    billId: 'example-rent',
    label: 'Example Rent',
    amount: cents(80000),
    group: 'bills'
  });
  const streaming = bill({
    billId: 'example-streaming',
    label: 'Example Streaming',
    amount: cents(400),
    category: PHONE,
    group: 'apps',
    shareOf: { numerator: 1, denominator: 5 }
  });
  const pension = bill({
    billId: 'example-pension',
    label: 'Example Pension',
    amount: cents(20000),
    group: 'commitments'
  });
  const ended = bill({
    billId: 'example-old-gym',
    label: 'Example Old Gym',
    amount: cents(7500),
    category: GYM,
    ended: true,
    group: 'bills'
  });
  const cancelled = bill({
    billId: 'example-vpn',
    label: 'Example VPN',
    amount: cents(800),
    category: PHONE,
    group: 'apps',
    cancelledOn: isoDate('2026-12-01'),
    endsOn: isoDate('2027-01-15')
  });
  const got = groupTotals([rent, streaming, pension, ended, cancelled], today);
  assert.equal(got.bills, 80000);
  assert.equal(got.apps, 400 + 800);
  assert.equal(got.commitments, 20000);
  assert.equal(got.total, 80000 + 20000);
});

test('groupTotals counts the owner share not the family-plan charge', () => {
  const today = isoDate('2026-12-07');
  const music = bill({
    billId: 'example-family-music',
    label: 'Example Family Music',
    amount: cents(400),
    category: PHONE,
    group: 'apps',
    shareOf: { numerator: 1, denominator: 5 }
  });
  const got = groupTotals([music], today);
  assert.equal(got.apps, 400);
  assert.equal(got.bills, 0);
  assert.equal(got.total, 0);
});

test('groupTotals subtract paidBack and leave matchBills on the full charge', () => {
  const today = isoDate('2026-12-07');
  const rent = bill({
    billId: 'example-rent',
    label: 'Example Rent',
    amount: cents(300000),
    paidBackCents: cents(180000),
    merchantPatterns: ['example landlord']
  });
  assert.equal(billNetCents(rent), 120000);
  assert.equal(expectedChargeCents(rent), 300000);
  const got = groupTotals([rent], today);
  assert.equal(got.bills, 120000);
  assert.equal(got.total, 120000);
  const matched = matchBills(OCT, [rent], [charge('bank1', 'Example Landlord Inc', 300000)], []);
  assert.equal(matched.lines[0]?.amount, 300000);
  assert.deepEqual(matched.coverage, [{ txId: txId('bank1'), billId: 'example-rent' }]);
  assert.deepEqual(matched.flags, []);
});

test('assertFixedBill rejects negative paidBackCents', () => {
  assert.throws(
    () => assertFixedBill(bill({ billId: 'x', label: 'X', paidBackCents: cents(-1) })),
    /invalid paidBackCents/
  );
});

test('shareOf fraction matches the full charge and counts the owner share', () => {
  const music = bill({
    billId: 'example-family-music',
    label: 'Example Family Music',
    category: PHONE,
    amount: cents(400),
    merchantPatterns: ['example music family'],
    shareOf: { numerator: 1, denominator: 5 }
  });
  assert.equal(expectedChargeCents(music), 2000);
  assert.equal(countedFromCharge(cents(2000), music), 400);
  const got = matchBills(OCT, [music], [charge('bank1', 'Example Music Family Plan', 2000)], []);
  assert.deepEqual(got.coverage, [{ txId: txId('bank1'), billId: 'example-family-music' }]);
  assert.deepEqual(got.flags, []);
  assert.equal(got.lines[0]?.amount, 400);
});

test('coveredBillShare is the ledger owner share when it is less than the charge', () => {
  const stream = bill({
    billId: 'example-family-stream',
    label: 'Example Family Stream',
    category: PHONE,
    amount: cents(449),
    merchantPatterns: ['example stream family'],
    shareOf: { numerator: 1, denominator: 6 }
  });
  assert.deepEqual(coveredBillShare(stream, cents(2695)), {
    shareCents: 449,
    chargeCents: 2695,
    billLabel: 'Example Family Stream'
  });
  assert.equal(coveredBillShare(EXAMPLE_RENT, cents(80000)), null);

  const booleanShare = bill({
    billId: 'example-phone',
    label: 'Example Phone Share',
    category: PHONE,
    amount: cents(4000),
    shareOf: true
  });
  assert.deepEqual(coveredBillShare(booleanShare, cents(24000)), {
    shareCents: 4000,
    chargeCents: 24000,
    billLabel: 'Example Phone Share'
  });
  assert.equal(coveredBillShare(booleanShare, cents(4000)), null);

  const equalShare = bill({
    billId: 'example-equal-share',
    label: 'Example Equal Share',
    category: PHONE,
    amount: cents(1500),
    shareOf: { numerator: 1, denominator: 1 }
  });
  assert.equal(coveredBillShare(equalShare, cents(1500)), null);
});

test('upcomingRenewals lists nextRenewal dates in the next 30 days', () => {
  const today = isoDate('2026-12-07');
  const soon = bill({
    billId: 'example-streaming',
    label: 'Example Streaming',
    nextRenewal: '2026-12-20'
  });
  const later = bill({
    billId: 'example-insurance',
    label: 'Example Insurance',
    nextRenewal: '2027-03-12'
  });
  const got = upcomingRenewals([soon, later], today, 30);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.bill.billId, 'example-streaming');
  assert.equal(nextRenewalOnOrAfter(soon, today), '2026-12-20');
});

test('late payment: surplus in M+1 covers missing M with the earliest charge', () => {
  const health = bill({
    billId: 'example-health',
    label: 'Example Health',
    category: INSURANCE,
    amount: cents(10000),
    coverAnyAmount: true,
    merchantPatterns: ['example health fund']
  });
  const txs = [
    charge('health-late', 'Example Health Fund', 10000, '2024-11-02'),
    charge('health-nov', 'Example Health Fund', 10000, '2024-11-30')
  ];
  const oct = matchBills(OCT, [health], txs, []);
  assert.equal(oct.lines.length, 1);
  assert.equal(oct.lines[0]?.amount, 10000);
  assert.deepEqual(oct.coverage, []);
  assert.deepEqual(oct.flags, []);

  const nov = matchBills(NOV, [health], txs, []);
  assert.equal(nov.lines.length, 1);
  assert.equal(nov.lines[0]?.amount, 10000);
  assert.deepEqual(nov.flags, []);
  assert.deepEqual(nov.coverage, [
    { txId: txId('health-late'), billId: 'example-health', coversMonth: OCT, paidLate: true },
    { txId: txId('health-nov'), billId: 'example-health' }
  ]);
});

test('coverAnyAmount covers three in-month cleaning charges', () => {
  const cleaning = bill({
    billId: 'example-cleaning',
    label: 'Example Cleaning',
    category: GYM,
    amount: cents(8000),
    effectiveFrom: OCT,
    coverAnyAmount: true,
    merchantPatterns: ['example tidy crew']
  });
  const txs = [
    charge('clean-1', 'Example Tidy Crew', 4500, '2024-10-05'),
    charge('clean-2', 'Example Tidy Crew', 9200, '2024-10-19'),
    charge('clean-3', 'Example Tidy Crew', 11000, '2024-10-31')
  ];
  const got = matchBills(OCT, [cleaning], txs, []);
  assert.equal(got.lines.length, 1);
  assert.equal(got.lines[0]?.amount, 8000);
  assert.deepEqual(
    got.coverage.map((row) => row.txId),
    [txId('clean-1'), txId('clean-2'), txId('clean-3')]
  );
  assert.deepEqual(got.flags, [{ billId: 'example-cleaning', kind: 'fixed_changed' }]);
});

test('a surplus charge stays uncovered when the previous month is not missing', () => {
  const phone = bill({
    billId: 'example-phone',
    label: 'Example Phone',
    category: PHONE,
    amount: cents(4000),
    merchantPatterns: ['example carrier']
  });
  const txs = [
    charge('oct-phone', 'Example Carrier', 4000, '2024-10-28'),
    charge('nov-phone-a', 'Example Carrier', 4000, '2024-11-05'),
    charge('nov-phone-b', 'Example Carrier', 4000, '2024-11-20')
  ];
  const oct = matchBills(OCT, [phone], txs, []);
  assert.deepEqual(oct.coverage, [{ txId: txId('oct-phone'), billId: 'example-phone' }]);
  assert.deepEqual(oct.flags, []);

  const nov = matchBills(NOV, [phone], txs, []);
  assert.deepEqual(nov.coverage, [{ txId: txId('nov-phone-a'), billId: 'example-phone' }]);
  assert.deepEqual(nov.flags, []);
});

