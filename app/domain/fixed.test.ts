import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yearMonth } from './dates.js';
import {
  amountsMatchBill,
  assertFixedBill,
  billPeriodMonths,
  expectedChargeCents,
  fixedLineId,
  hasMerchantPattern,
  isBillActive,
  isBillDue,
  matchBills,
  matchesBillPattern,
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

function charge(id: string, merchant: string, amount: number): BillCharge {
  return { id: txId(id), merchant, amount: cents(amount) };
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

test('coverAnyAmount covers the closest charge when several matches are off band', () => {
  const rent = { ...EXAMPLE_RENT, coverAnyAmount: true };
  const got = matchBills(
    OCT,
    [rent],
    [charge('bank1', 'Example Landlord A', 240000), charge('bank2', 'Example Landlord B', 160000)],
    []
  );
  assert.deepEqual(got.coverage, [{ txId: txId('bank2'), billId: 'example-rent' }]);
  assert.deepEqual(got.flags, [{ billId: 'example-rent', kind: 'fixed_changed' }]);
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
