import type { YearMonth } from './dates.js';
import type { CategoryId, TxId } from './ids.js';
import { cents, type Cents } from './money.js';

export type FixedFlagKind = 'missing' | 'fixed_changed';

export type FixedBill = {
  billId: string;
  version: number;
  effectiveFrom: YearMonth;
  amount: Cents;
  category: CategoryId;
  label: string;
  periodMonths?: number;
  renewalMonth?: number;
  merchantPatterns?: string[];
  coverAnyAmount?: boolean;
  shareOf?: boolean;
  ended?: boolean;
};

export type BillCharge = {
  id: TxId;
  merchant: string;
  amount: Cents;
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

export function expectedChargeCents(bill: FixedBill): Cents {
  return cents(bill.amount * billPeriodMonths(bill));
}

export function isBillActive(bill: FixedBill, month: YearMonth): boolean {
  if (bill.effectiveFrom > month) return false;
  if (bill.ended) return false;
  return true;
}

export function isBillDue(bill: FixedBill, month: YearMonth): boolean {
  const period = billPeriodMonths(bill);
  if (period === 1) return true;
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
  if (!Number.isInteger(period) || period < 1 || period > 12) {
    throw new Error(`bill ${bill.billId} has invalid periodMonths`);
  }
  if (period > 1 && bill.renewalMonth === undefined) {
    throw new Error(`bill ${bill.billId} needs renewalMonth when periodMonths is ${period}`);
  }
  if (bill.renewalMonth !== undefined) {
    if (!Number.isInteger(bill.renewalMonth) || bill.renewalMonth < 1 || bill.renewalMonth > 12) {
      throw new Error(`bill ${bill.billId} has invalid renewalMonth`);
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
    if (!chosen || chosen.ended) continue;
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

    const picked = pickCoverage(bill, txs, month, coveredIds);
    if (picked.cover) {
      coveredIds.add(picked.cover.id);
      coverage.push({ txId: picked.cover.id, billId: bill.billId });
    }
    if (picked.missing) pushFlag(flags, acked, bill.billId, 'missing');
    if (picked.changed) pushFlag(flags, acked, bill.billId, 'fixed_changed');
  }

  lines.sort((a, b) => a.lineId.localeCompare(b.lineId));
  coverage.sort((a, b) => a.txId.localeCompare(b.txId) || a.billId.localeCompare(b.billId));
  flags.sort((a, b) => a.billId.localeCompare(b.billId) || a.kind.localeCompare(b.kind));
  return { lines, coverage, flags };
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

function pickCoverage(
  bill: FixedBill,
  txs: readonly BillCharge[],
  month: YearMonth,
  coveredIds: Set<string>
): { cover?: BillCharge; missing: boolean; changed: boolean } {
  const due = isBillDue(bill, month);
  const expected = expectedChargeCents(bill);
  const patternMatches = txs.filter(
    (tx) => !coveredIds.has(tx.id) && matchesBillPattern(tx.merchant, bill)
  );
  const inBand = patternMatches.filter((tx) => amountsMatchBill(tx.amount, expected));

  if (inBand.length > 0) {
    const cover = closestCharge(inBand, expected);
    return {
      cover,
      missing: false,
      changed: percentOff(cover.amount, expected) > 2
    };
  }

  const offBand = patternMatches.filter(
    (tx) => bill.coverAnyAmount || (bill.shareOf && tx.amount >= expected)
  );
  if (offBand.length > 0) {
    const cover = closestCharge(offBand, expected);
    return {
      cover,
      missing: false,
      changed: !bill.shareOf
    };
  }

  return { missing: due, changed: false };
}
