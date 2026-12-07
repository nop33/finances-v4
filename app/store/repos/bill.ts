import {
  assertFixedBill,
  billPeriodMonths,
  cents,
  categoryId,
  isoDate,
  yearMonth,
  type BillGroup,
  type BillShare,
  type FixedAck,
  type FixedBill,
  type FixedFlagKind
} from '../../domain/index.js';
import type { Db } from '../connection.js';
import { MonthClosedError } from '../types.js';
import { listMonths } from './month.js';

export type StoredFixedBill = {
  billId: string;
  version: number;
  effectiveFrom: string;
  amount: number;
  category: string;
  label: string;
  periodMonths: number;
  renewalMonth?: number;
  nextRenewal?: string;
  group: BillGroup;
  merchantPatterns: string[];
  coverAnyAmount: boolean;
  shareOf: boolean;
  shareNumerator: number;
  shareDenominator: number;
  paidBackCents: number;
  cancelledOn?: string;
  endsOn?: string;
  ended: boolean;
};

export type BillInput = {
  billId: string;
  effectiveFrom: string;
  amount: number;
  category: string;
  label: string;
  periodMonths?: number;
  renewalMonth?: number;
  nextRenewal?: string;
  group?: BillGroup;
  merchantPatterns?: string[];
  coverAnyAmount?: boolean;
  shareOf?: boolean | BillShare;
  paidBackCents?: number;
  cancelledOn?: string | null;
  endsOn?: string | null;
  ended?: boolean;
};

export type StoredAck = {
  month: string;
  billId: string;
  kind: FixedFlagKind;
  decidedAt: string;
};

type BillRow = {
  bill_id: string;
  version: number;
  effective_from: string;
  amount_cents: number;
  category_id: string;
  label: string;
  period_months: number;
  renewal_month: number | null;
  next_renewal: string | null;
  bill_group: BillGroup;
  merchant_patterns: string;
  cover_any_amount: number;
  share_of: number;
  share_numerator: number;
  share_denominator: number;
  paid_back_cents: number;
  cancelled_on: string | null;
  ends_on: string | null;
  ended: number;
};

type AckRow = {
  month: string;
  bill_id: string;
  kind: FixedFlagKind;
  decided_at: string;
};

const BILL_SELECT = `SELECT bill_id, version, effective_from, amount_cents, category_id, label,
  period_months, renewal_month, next_renewal, bill_group, merchant_patterns, cover_any_amount,
  share_of, share_numerator, share_denominator, paid_back_cents, cancelled_on, ends_on, ended
  FROM fixed_bill`;

function parsePatterns(raw: string): string[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed) || parsed.some((p) => typeof p !== 'string')) {
    throw new Error('invalid merchant_patterns');
  }
  return parsed;
}

function mapShare(row: StoredFixedBill): boolean | BillShare | undefined {
  if (row.shareNumerator !== 1 || row.shareDenominator !== 1) {
    return { numerator: row.shareNumerator, denominator: row.shareDenominator };
  }
  if (row.shareOf) return true;
  return undefined;
}

function mapBill(row: BillRow): StoredFixedBill {
  const bill: StoredFixedBill = {
    billId: row.bill_id,
    version: row.version,
    effectiveFrom: row.effective_from,
    amount: row.amount_cents,
    category: row.category_id,
    label: row.label,
    periodMonths: row.period_months,
    group: row.bill_group,
    merchantPatterns: parsePatterns(row.merchant_patterns),
    coverAnyAmount: row.cover_any_amount === 1,
    shareOf: row.share_of === 1,
    shareNumerator: row.share_numerator,
    shareDenominator: row.share_denominator,
    paidBackCents: row.paid_back_cents,
    ended: row.ended === 1
  };
  if (row.renewal_month != null) bill.renewalMonth = row.renewal_month;
  if (row.next_renewal) bill.nextRenewal = row.next_renewal;
  if (row.cancelled_on) bill.cancelledOn = row.cancelled_on;
  if (row.ends_on) bill.endsOn = row.ends_on;
  return bill;
}

function mapAck(row: AckRow): StoredAck {
  return {
    month: row.month,
    billId: row.bill_id,
    kind: row.kind,
    decidedAt: row.decided_at
  };
}

export function toFixedBills(rows: readonly StoredFixedBill[]): FixedBill[] {
  return rows.map((row) => {
    const share = mapShare(row);
    const bill: FixedBill = {
      billId: row.billId,
      version: row.version,
      effectiveFrom: yearMonth(row.effectiveFrom),
      amount: cents(row.amount),
      category: categoryId(row.category),
      label: row.label,
      periodMonths: row.periodMonths,
      group: row.group,
      merchantPatterns: row.merchantPatterns,
      coverAnyAmount: row.coverAnyAmount,
      ended: row.ended
    };
    if (row.renewalMonth != null) bill.renewalMonth = row.renewalMonth;
    if (row.nextRenewal) bill.nextRenewal = row.nextRenewal;
    if (share !== undefined) bill.shareOf = share;
    if (row.paidBackCents) bill.paidBackCents = cents(row.paidBackCents);
    if (row.cancelledOn) bill.cancelledOn = isoDate(row.cancelledOn);
    if (row.endsOn) bill.endsOn = isoDate(row.endsOn);
    return bill;
  });
}

export function toFixedAcks(rows: readonly StoredAck[]): FixedAck[] {
  return rows.map((row) => ({
    month: yearMonth(row.month),
    billId: row.billId,
    kind: row.kind,
    decidedAt: row.decidedAt
  }));
}

function contentKey(row: {
  amount: number;
  category: string;
  label: string;
  periodMonths: number;
  renewalMonth?: number | null;
  nextRenewal?: string | null;
  group: BillGroup;
  merchantPatterns: string[];
  coverAnyAmount: boolean;
  shareOf: boolean;
  shareNumerator: number;
  shareDenominator: number;
  paidBackCents: number;
  cancelledOn?: string | null;
  endsOn?: string | null;
  ended: boolean;
}): string {
  return JSON.stringify({
    amount: row.amount,
    category: row.category,
    label: row.label,
    periodMonths: row.periodMonths,
    renewalMonth: row.renewalMonth ?? null,
    nextRenewal: row.nextRenewal ?? null,
    group: row.group,
    merchantPatterns: row.merchantPatterns,
    coverAnyAmount: row.coverAnyAmount,
    shareOf: row.shareOf,
    shareNumerator: row.shareNumerator,
    shareDenominator: row.shareDenominator,
    paidBackCents: row.paidBackCents,
    cancelledOn: row.cancelledOn ?? null,
    endsOn: row.endsOn ?? null,
    ended: row.ended
  });
}

function shareFields(input: BillInput): { shared: boolean; numerator: number; denominator: number } {
  if (input.shareOf && typeof input.shareOf === 'object') {
    return {
      shared: true,
      numerator: input.shareOf.numerator,
      denominator: input.shareOf.denominator
    };
  }
  return { shared: !!input.shareOf, numerator: 1, denominator: 1 };
}

function normalizeInput(input: BillInput): StoredFixedBill {
  const share = shareFields(input);
  const draft: FixedBill = {
    billId: input.billId,
    version: 1,
    effectiveFrom: yearMonth(input.effectiveFrom),
    amount: cents(input.amount),
    category: categoryId(input.category),
    label: input.label,
    periodMonths: input.periodMonths,
    renewalMonth: input.renewalMonth,
    nextRenewal: input.nextRenewal,
    group: input.group ?? 'bills',
    merchantPatterns: input.merchantPatterns ?? [],
    coverAnyAmount: !!input.coverAnyAmount,
    shareOf:
      share.numerator !== 1 || share.denominator !== 1
        ? { numerator: share.numerator, denominator: share.denominator }
        : share.shared,
    paidBackCents: input.paidBackCents ? cents(input.paidBackCents) : undefined,
    ended: !!input.ended
  };
  if (input.cancelledOn) draft.cancelledOn = isoDate(input.cancelledOn);
  if (input.endsOn) draft.endsOn = isoDate(input.endsOn);
  assertFixedBill(draft);
  const periodMonths = billPeriodMonths(draft);
  const stored: StoredFixedBill = {
    billId: input.billId,
    version: 1,
    effectiveFrom: input.effectiveFrom,
    amount: input.amount,
    category: input.category,
    label: input.label,
    periodMonths,
    group: input.group ?? 'bills',
    merchantPatterns: input.merchantPatterns ?? [],
    coverAnyAmount: !!input.coverAnyAmount,
    shareOf: share.shared,
    shareNumerator: share.numerator,
    shareDenominator: share.denominator,
    paidBackCents: input.paidBackCents ?? 0,
    ended: !!input.ended
  };
  if (input.renewalMonth != null) stored.renewalMonth = input.renewalMonth;
  if (input.nextRenewal) stored.nextRenewal = input.nextRenewal;
  if (input.cancelledOn) stored.cancelledOn = input.cancelledOn;
  if (input.endsOn) stored.endsOn = input.endsOn;
  return stored;
}

function latestByBillId(rows: StoredFixedBill[]): StoredFixedBill[] {
  const seen = new Set<string>();
  const out: StoredFixedBill[] = [];
  for (const row of rows) {
    if (seen.has(row.billId)) continue;
    seen.add(row.billId);
    out.push(row);
  }
  return out;
}

export function listBillVersions(db: Db, billId?: string): StoredFixedBill[] {
  if (billId) {
    return (db.prepare(`${BILL_SELECT} WHERE bill_id = ? ORDER BY version`).all(billId) as BillRow[]).map(
      mapBill
    );
  }
  return (db.prepare(`${BILL_SELECT} ORDER BY bill_id, version`).all() as BillRow[]).map(mapBill);
}

export function listCurrentBills(db: Db): StoredFixedBill[] {
  return latestByBillId(
    (db.prepare(`${BILL_SELECT} ORDER BY bill_id, version DESC`).all() as BillRow[]).map(mapBill)
  );
}

export function listBillsAsOf(db: Db, month: string): StoredFixedBill[] {
  yearMonth(month);
  return latestByBillId(
    (
      db.prepare(
        `${BILL_SELECT} WHERE effective_from <= ? ORDER BY bill_id, effective_from DESC, version DESC`
      ).all(month) as BillRow[]
    ).map(mapBill)
  );
}

export function assertBillWriteOpen(db: Db, effectiveFrom: string): void {
  const from = yearMonth(effectiveFrom);
  for (const month of listMonths(db)) {
    if (month.state === 'closed' && month.ym >= from) {
      throw new MonthClosedError(month.ym);
    }
  }
}

export function upsertBill(db: Db, input: BillInput): StoredFixedBill {
  const next = normalizeInput(input);
  const current = listBillVersions(db, next.billId).at(-1);
  if (current && contentKey(current) === contentKey(next)) return current;
  assertBillWriteOpen(db, next.effectiveFrom);
  const version = current ? current.version + 1 : 1;
  db.prepare(
    `INSERT INTO fixed_bill (
      bill_id, version, effective_from, amount_cents, category_id, label,
      period_months, renewal_month, next_renewal, bill_group, merchant_patterns,
      cover_any_amount, share_of, share_numerator, share_denominator, paid_back_cents,
      cancelled_on, ends_on, ended
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    next.billId,
    version,
    next.effectiveFrom,
    next.amount,
    next.category,
    next.label,
    next.periodMonths,
    next.renewalMonth ?? null,
    next.nextRenewal ?? null,
    next.group,
    JSON.stringify(next.merchantPatterns),
    next.coverAnyAmount ? 1 : 0,
    next.shareOf ? 1 : 0,
    next.shareNumerator,
    next.shareDenominator,
    next.paidBackCents,
    next.cancelledOn ?? null,
    next.endsOn ?? null,
    next.ended ? 1 : 0
  );
  return { ...next, version };
}

export function listAcks(db: Db, month?: string): StoredAck[] {
  if (month) {
    yearMonth(month);
    return (
      db.prepare(
        'SELECT month, bill_id, kind, decided_at FROM fixed_ack WHERE month = ? ORDER BY bill_id, kind'
      ).all(month) as AckRow[]
    ).map(mapAck);
  }
  return (
    db.prepare(
      'SELECT month, bill_id, kind, decided_at FROM fixed_ack ORDER BY month, bill_id, kind'
    ).all() as AckRow[]
  ).map(mapAck);
}

export function saveAck(db: Db, ack: StoredAck): StoredAck {
  yearMonth(ack.month);
  if (ack.kind !== 'missing' && ack.kind !== 'fixed_changed') {
    throw new Error(`invalid ack kind: ${ack.kind}`);
  }
  db.prepare(
    `INSERT INTO fixed_ack (month, bill_id, kind, decided_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(month, bill_id, kind) DO UPDATE SET decided_at = excluded.decided_at`
  ).run(ack.month, ack.billId, ack.kind, ack.decidedAt);
  return ack;
}
