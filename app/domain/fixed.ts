import type { IsoDate, YearMonth } from './dates.js';
import {
  addDays,
  addMonths,
  addMonthsToDate,
  formatDayMonth,
  isoDate,
  monthIndex,
  parseNextRenewal,
  yearMonthOf
} from './dates.js';
import type { CategoryId, TxId } from './ids.js';
import { cents, type Cents } from './money.js';

export type FixedFlagKind = 'missing' | 'fixed_changed';

export type BillGroup = 'bills' | 'apps' | 'commitments';

export const BILL_GROUPS: readonly BillGroup[] = ['bills', 'apps', 'commitments'];

export type BillShare = { numerator: number; denominator: number };

export type BillStatusKind = 'active' | 'cancelled' | 'ended';

export type BillStatus = {
  kind: BillStatusKind;
  label: string;
  chip: string;
};

export type FixedBill = {
  billId: string;
  version: number;
  effectiveFrom: YearMonth;
  amount: Cents;
  category: CategoryId;
  label: string;
  periodMonths?: number;
  renewalMonth?: number;
  nextRenewal?: string;
  group?: BillGroup;
  merchantPatterns?: string[];
  coverAnyAmount?: boolean;
  shareOf?: boolean | BillShare;
  paidBackCents?: Cents;
  cancelledOn?: IsoDate;
  endsOn?: IsoDate;
  ended?: boolean;
};

export type BillCharge = {
  id: TxId;
  merchant: string;
  amount: Cents;
  bookedOn?: IsoDate;
};

export type FixedAck = {
  month: YearMonth;
  billId: string;
  kind: FixedFlagKind;
  decidedAt?: string;
};

export type FixedLine = {
  lineId: string;
  billId: string;
  month: YearMonth;
  amount: Cents;
  category: CategoryId;
  label: string;
};

export type FixedCoverage = {
  txId: TxId;
  billId: string;
  coversMonth?: YearMonth;
  paidLate?: boolean;
};

export type FixedFlag = {
  billId: string;
  kind: FixedFlagKind;
};

export type MatchBillsResult = {
  lines: FixedLine[];
  coverage: FixedCoverage[];
  flags: FixedFlag[];
};

export type GroupTotals = {
  bills: Cents;
  apps: Cents;
  commitments: Cents;
  total: Cents;
};

export function fixedLineId(billId: string, month: YearMonth): string {
  return `fixed:${billId}:${month}`;
}

export function hasMerchantPattern(bill: FixedBill): boolean {
  return !!bill.merchantPatterns && bill.merchantPatterns.length > 0;
}

export function billPeriodMonths(bill: FixedBill): number {
  if (bill.periodMonths !== undefined) return bill.periodMonths;
  return bill.renewalMonth ? 12 : 1;
}

export function billGroupOf(bill: FixedBill): BillGroup {
  return bill.group ?? 'bills';
}

export function billShareOf(bill: FixedBill): BillShare {
  if (bill.shareOf && typeof bill.shareOf === 'object') return bill.shareOf;
  return { numerator: 1, denominator: 1 };
}

export function isSharedBill(bill: FixedBill): boolean {
  if (bill.shareOf === true) return true;
  if (bill.shareOf && typeof bill.shareOf === 'object') return true;
  return false;
}

export type CoveredBillShare = {
  shareCents: Cents;
  chargeCents: Cents;
  billLabel: string;
};

/** Owner share counted on the ledger when a covered charge is a shared bill. */
export function coveredBillShare(bill: FixedBill, chargeCents: Cents): CoveredBillShare | null {
  if (!isSharedBill(bill)) return null;
  const charge = cents(Math.abs(chargeCents));
  if (bill.amount >= charge) return null;
  return { shareCents: bill.amount, chargeCents: charge, billLabel: bill.label };
}

export function billPaidBackCents(bill: FixedBill): Cents {
  return cents(bill.paidBackCents ?? 0);
}

/** Owner monthly net for Bills summaries only. Ledger lines still use `amount`. */
export function billNetCents(bill: FixedBill): Cents {
  return cents(bill.amount - billPaidBackCents(bill));
}

export function expectedChargeCents(bill: FixedBill): Cents {
  const period = billPeriodMonths(bill);
  const share = billShareOf(bill);
  return cents(Math.round((bill.amount * period * share.denominator) / share.numerator));
}

export function countedFromCharge(charge: Cents, bill: FixedBill): Cents {
  const period = billPeriodMonths(bill);
  const share = billShareOf(bill);
  return cents(Math.round((charge * share.numerator) / share.denominator / period));
}

export function frequencyLabel(period: number): string {
  if (period === 1) return 'Monthly';
  if (period === 12) return 'Yearly';
  return `Every ${period} months`;
}

export function isBillActive(bill: FixedBill, month: YearMonth): boolean {
  if (bill.effectiveFrom > month) return false;
  if (bill.endsOn) {
    return month <= yearMonthOf(bill.endsOn);
  }
  if (bill.ended) return false;
  return true;
}

export function isBillDue(bill: FixedBill, month: YearMonth): boolean {
  const period = billPeriodMonths(bill);
  if (period === 1) return true;
  if (bill.nextRenewal) {
    const anchor = monthIndex(parseNextRenewal(bill.nextRenewal).ym);
    const cur = monthIndex(month);
    return (((cur - anchor) % period) + period) % period === 0;
  }
  const monthNum = Number(month.slice(5, 7));
  const anchor = bill.renewalMonth;
  if (!anchor) return true;
  return (((monthNum - anchor) % period) + period) % period === 0;
}

export function amountsMatchBill(amount: Cents, expected: Cents): boolean {
  if (expected === 0) return amount === 0;
  const diff = Math.abs(amount - expected);
  const limit = Math.round(Math.abs(expected) * 0.1);
  return diff <= limit;
}

export function matchesBillPattern(merchant: string, bill: FixedBill): boolean {
  if (!bill.merchantPatterns || bill.merchantPatterns.length === 0) return false;
  const merchantLower = merchant.toLowerCase();
  for (const pattern of bill.merchantPatterns) {
    const patternLower = pattern.toLowerCase();
    try {
      if (new RegExp(patternLower, 'i').test(merchantLower)) return true;
    } catch {
      if (merchantLower.includes(patternLower)) return true;
    }
  }
  return false;
}

export function assertFixedBill(bill: FixedBill): void {
  if (!bill.billId) throw new Error('bill missing id');
  if (!bill.label) throw new Error(`bill ${bill.billId} missing label`);
  if (!Number.isSafeInteger(bill.amount) || bill.amount <= 0) {
    throw new Error(`bill ${bill.billId} has invalid amount`);
  }
  const period = billPeriodMonths(bill);
  if (!Number.isInteger(period) || period < 1 || period > 60) {
    throw new Error(`bill ${bill.billId} has invalid periodMonths`);
  }
  if (period > 1 && bill.renewalMonth === undefined && !bill.nextRenewal) {
    throw new Error(`bill ${bill.billId} needs renewalMonth when periodMonths is ${period}`);
  }
  if (bill.renewalMonth !== undefined) {
    if (!Number.isInteger(bill.renewalMonth) || bill.renewalMonth < 1 || bill.renewalMonth > 12) {
      throw new Error(`bill ${bill.billId} has invalid renewalMonth`);
    }
  }
  if (bill.nextRenewal) parseNextRenewal(bill.nextRenewal);
  if (bill.group && !BILL_GROUPS.includes(bill.group)) {
    throw new Error(`bill ${bill.billId} has invalid group`);
  }
  if (bill.cancelledOn) isoDate(bill.cancelledOn);
  if (bill.endsOn) isoDate(bill.endsOn);
  if (bill.shareOf && typeof bill.shareOf === 'object') {
    const { numerator, denominator } = bill.shareOf;
    if (
      !Number.isInteger(numerator) ||
      !Number.isInteger(denominator) ||
      numerator < 1 ||
      denominator < 1 ||
      numerator > denominator
    ) {
      throw new Error(`bill ${bill.billId} has invalid shareOf`);
    }
  }
  if (bill.paidBackCents !== undefined) {
    if (!Number.isSafeInteger(bill.paidBackCents) || bill.paidBackCents < 0) {
      throw new Error(`bill ${bill.billId} has invalid paidBackCents`);
    }
  }
  if (bill.version !== undefined && (!Number.isInteger(bill.version) || bill.version < 1)) {
    throw new Error(`bill ${bill.billId} has invalid version`);
  }
}

export function effectiveBills(month: YearMonth, bills: readonly FixedBill[]): FixedBill[] {
  const grouped = new Map<string, FixedBill[]>();
  for (const bill of bills) {
    if (bill.effectiveFrom > month) continue;
    const list = grouped.get(bill.billId);
    if (list) list.push(bill);
    else grouped.set(bill.billId, [bill]);
  }
  const selected: FixedBill[] = [];
  for (const versions of grouped.values()) {
    versions.sort(compareBillVersions);
    const chosen = versions[0];
    if (!chosen || !isBillActive(chosen, month)) continue;
    selected.push(chosen);
  }
  selected.sort((a, b) => a.billId.localeCompare(b.billId));
  return selected;
}

export function matchBills(
  month: YearMonth,
  bills: readonly FixedBill[],
  txs: readonly BillCharge[],
  acks: readonly FixedAck[] = []
): MatchBillsResult {
  const lines: FixedLine[] = [];
  const coverage: FixedCoverage[] = [];
  const flags: FixedFlag[] = [];
  const coveredIds = new Set<string>();
  const acked = ackKeys(month, acks);
  const prev = addMonths(month, -1);
  const next = addMonths(month, 1);
  const prevBills = new Map(effectiveBills(prev, bills).map((row) => [row.billId, row]));

  for (const bill of effectiveBills(month, bills)) {
    assertFixedBill(bill);
    lines.push({
      lineId: fixedLineId(bill.billId, month),
      billId: bill.billId,
      month,
      amount: bill.amount,
      category: bill.category,
      label: bill.label
    });

    if (!hasMerchantPattern(bill)) continue;

    const picked = pickCoverage(bill, txs, month, coveredIds, prevBills.get(bill.billId), prev, next);
    for (const row of picked.covers) {
      coveredIds.add(row.tx.id);
      const item: FixedCoverage = { txId: row.tx.id, billId: bill.billId };
      if (row.paidLate) {
        item.coversMonth = row.coversMonth;
        item.paidLate = true;
      }
      coverage.push(item);
    }
    if (picked.missing) pushFlag(flags, acked, bill.billId, 'missing');
    if (picked.changed) pushFlag(flags, acked, bill.billId, 'fixed_changed');
  }

  lines.sort((a, b) => a.lineId.localeCompare(b.lineId));
  coverage.sort((a, b) => a.txId.localeCompare(b.txId) || a.billId.localeCompare(b.billId));
  flags.sort((a, b) => a.billId.localeCompare(b.billId) || a.kind.localeCompare(b.kind));
  return { lines, coverage, flags };
}

export function billStatus(bill: FixedBill, today: IsoDate): BillStatus {
  const end = bill.endsOn ? isoDate(bill.endsOn) : undefined;
  if (bill.ended && !end) {
    return { kind: 'ended', label: 'Ended', chip: 'Ended' };
  }
  if (end && end < today) {
    return { kind: 'ended', label: 'Ended', chip: 'Ended' };
  }
  if (bill.cancelledOn) {
    const when = end ? formatDayMonth(end) : undefined;
    return {
      kind: 'cancelled',
      label: when ? `Cancelled — ends ${when}` : 'Cancelled',
      chip: when ? `Cancelled · ends ${when}` : 'Cancelled'
    };
  }
  const next = nextRenewalOnOrAfter(bill, today);
  if (next) {
    const text = formatDayMonth(next);
    return { kind: 'active', label: `Renews ${text}`, chip: `Renews ${text}` };
  }
  return { kind: 'active', label: 'Active', chip: 'Active' };
}

export function isEndedStatus(status: BillStatus): boolean {
  return status.kind === 'ended';
}

export function nextRenewalOnOrAfter(bill: FixedBill, today: IsoDate): IsoDate | undefined {
  const period = billPeriodMonths(bill);
  if (bill.nextRenewal) {
    let date = parseNextRenewal(bill.nextRenewal).date;
    let guard = 0;
    while (date < today && guard < 240) {
      date = addMonthsToDate(date, period);
      guard += 1;
    }
    return date < today ? undefined : date;
  }
  if (period === 1) return undefined;
  if (bill.renewalMonth) {
    const year = Number(today.slice(0, 4));
    const candidate = isoDate(
      `${year}-${String(bill.renewalMonth).padStart(2, '0')}-01`
    );
    if (candidate >= today) return candidate;
    return isoDate(`${year + 1}-${String(bill.renewalMonth).padStart(2, '0')}-01`);
  }
  return undefined;
}

export function upcomingRenewals(
  bills: readonly FixedBill[],
  today: IsoDate,
  withinDays = 30
): Array<{ bill: FixedBill; date: IsoDate }> {
  const end = addDays(today, withinDays);
  const out: Array<{ bill: FixedBill; date: IsoDate }> = [];
  for (const bill of bills) {
    if (billStatus(bill, today).kind === 'ended') continue;
    const date = nextRenewalOnOrAfter(bill, today);
    if (!date || date > end) continue;
    out.push({ bill, date });
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.bill.label.localeCompare(b.bill.label));
  return out;
}

export function groupTotals(bills: readonly FixedBill[], today: IsoDate): GroupTotals {
  let billsSum = 0;
  let appsSum = 0;
  let commitmentsSum = 0;
  for (const bill of bills) {
    if (billStatus(bill, today).kind === 'ended') continue;
    const group = billGroupOf(bill);
    const net = billNetCents(bill);
    if (group === 'apps') appsSum += net;
    else if (group === 'commitments') commitmentsSum += net;
    else billsSum += net;
  }
  return {
    bills: cents(billsSum),
    apps: cents(appsSum),
    commitments: cents(commitmentsSum),
    total: cents(billsSum + commitmentsSum)
  };
}

export function yearlyFromMonthly(monthly: Cents): Cents {
  return cents(monthly * 12);
}

function compareBillVersions(a: FixedBill, b: FixedBill): number {
  if (a.effectiveFrom !== b.effectiveFrom) return a.effectiveFrom < b.effectiveFrom ? 1 : -1;
  return b.version - a.version;
}

function ackKeys(month: YearMonth, acks: readonly FixedAck[]): Set<string> {
  const keys = new Set<string>();
  for (const ack of acks) {
    if (ack.month !== month) continue;
    keys.add(`${ack.billId}:${ack.kind}`);
  }
  return keys;
}

function pushFlag(
  flags: FixedFlag[],
  acked: Set<string>,
  billId: string,
  kind: FixedFlagKind
): void {
  if (acked.has(`${billId}:${kind}`)) return;
  flags.push({ billId, kind });
}

function percentOff(amount: Cents, expected: Cents): number {
  if (expected === 0) return amount === 0 ? 0 : Infinity;
  return (Math.abs(amount - expected) / expected) * 100;
}

function closestCharge(txs: readonly BillCharge[], expected: Cents): BillCharge {
  return txs.reduce((best, tx) =>
    Math.abs(tx.amount - expected) < Math.abs(best.amount - expected) ? tx : best
  );
}

function chargeMonth(tx: BillCharge, fallback: YearMonth): YearMonth {
  return tx.bookedOn ? yearMonthOf(tx.bookedOn) : fallback;
}

function byBookedThenId(a: BillCharge, b: BillCharge): number {
  return (a.bookedOn ?? '').localeCompare(b.bookedOn ?? '') || a.id.localeCompare(b.id);
}

function eligibleCharges(
  bill: FixedBill,
  txs: readonly BillCharge[],
  coveredIds: Set<string>
): BillCharge[] {
  const expected = expectedChargeCents(bill);
  const patternMatches = txs.filter(
    (tx) => !coveredIds.has(tx.id) && matchesBillPattern(tx.merchant, bill)
  );
  if (bill.coverAnyAmount) return patternMatches;
  const inBand = patternMatches.filter((tx) => amountsMatchBill(tx.amount, expected));
  if (inBand.length > 0) return inBand;
  return patternMatches.filter((tx) => isSharedBill(bill) && tx.amount >= expected);
}

function localCovers(bill: FixedBill, eligible: readonly BillCharge[]): BillCharge[] {
  if (eligible.length === 0) return [];
  if (bill.coverAnyAmount) return [...eligible];
  return [closestCharge(eligible, expectedChargeCents(bill))];
}

function changedOf(bill: FixedBill, covers: readonly BillCharge[]): boolean {
  if (covers.length === 0) return false;
  const expected = expectedChargeCents(bill);
  const inBand = covers.filter((tx) => amountsMatchBill(tx.amount, expected));
  if (inBand.length > 0) {
    return percentOff(closestCharge(inBand, expected).amount, expected) > 2;
  }
  return !isSharedBill(bill);
}

type PickedCover = { tx: BillCharge; coversMonth: YearMonth; paidLate: boolean };

function pickCoverage(
  bill: FixedBill,
  txs: readonly BillCharge[],
  month: YearMonth,
  coveredIds: Set<string>,
  prevBill: FixedBill | undefined,
  prev: YearMonth,
  next: YearMonth
): { covers: PickedCover[]; missing: boolean; changed: boolean } {
  const due = isBillDue(bill, month);
  const currEligible = eligibleCharges(
    bill,
    txs.filter((tx) => chargeMonth(tx, month) === month),
    coveredIds
  );

  let late: BillCharge | undefined;
  let pool = currEligible;
  const datedCurr = currEligible.filter((tx) => tx.bookedOn);
  if (prevBill && hasMerchantPattern(prevBill) && isBillDue(prevBill, prev) && datedCurr.length >= 2) {
    const prevEligible = eligibleCharges(
      prevBill,
      txs.filter((tx) => chargeMonth(tx, month) === prev),
      coveredIds
    );
    if (localCovers(prevBill, prevEligible).length === 0) {
      late = [...datedCurr].sort(byBookedThenId)[0];
      pool = currEligible.filter((tx) => tx.id !== late!.id);
    }
  }

  const local = localCovers(bill, pool);
  const nextEligible = eligibleCharges(
    bill,
    txs.filter((tx) => chargeMonth(tx, month) === next && tx.bookedOn),
    coveredIds
  );
  const coveredByLateNext = due && local.length === 0 && nextEligible.length >= 2;

  const covers: PickedCover[] = local.map((tx) => ({ tx, coversMonth: month, paidLate: false }));
  if (late) covers.push({ tx: late, coversMonth: prev, paidLate: true });

  return {
    covers,
    missing: due && local.length === 0 && !coveredByLateNext,
    changed: changedOf(bill, local)
  };
}
