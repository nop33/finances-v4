import {
  assertFixedBill,
  billPeriodMonths,
  cents,
  categoryId,
  yearMonth,
  type FixedAck,
  type FixedBill,
  type FixedFlagKind
} from '../../domain/index.js';
import type { Db } from '../connection.js';

export type StoredFixedBill = {
  billId: string;
  version: number;
  effectiveFrom: string;
  amount: number;
  category: string;
  label: string;
  periodMonths: number;
  renewalMonth?: number;
  merchantPatterns: string[];
  coverAnyAmount: boolean;
  shareOf: boolean;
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
  merchantPatterns?: string[];
  coverAnyAmount?: boolean;
  shareOf?: boolean;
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
  merchant_patterns: string;
  cover_any_amount: number;
  share_of: number;
  ended: number;
};

type AckRow = {
  month: string;
  bill_id: string;
  kind: FixedFlagKind;
  decided_at: string;
};

const BILL_SELECT = `SELECT bill_id, version, effective_from, amount_cents, category_id, label,
  period_months, renewal_month, merchant_patterns, cover_any_amount, share_of, ended
  FROM fixed_bill`;

function parsePatterns(raw: string): string[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed) || parsed.some((p) => typeof p !== 'string')) {
    throw new Error('invalid merchant_patterns');
  }
  return parsed;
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
    merchantPatterns: parsePatterns(row.merchant_patterns),
    coverAnyAmount: row.cover_any_amount === 1,
    shareOf: row.share_of === 1,
    ended: row.ended === 1
  };
  if (row.renewal_month != null) bill.renewalMonth = row.renewal_month;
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
    const bill: FixedBill = {
      billId: row.billId,
      version: row.version,
      effectiveFrom: yearMonth(row.effectiveFrom),
      amount: cents(row.amount),
      category: categoryId(row.category),
      label: row.label,
      periodMonths: row.periodMonths,
      merchantPatterns: row.merchantPatterns,
      coverAnyAmount: row.coverAnyAmount,
      shareOf: row.shareOf,
      ended: row.ended
    };
    if (row.renewalMonth != null) bill.renewalMonth = row.renewalMonth;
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
  merchantPatterns: string[];
  coverAnyAmount: boolean;
  shareOf: boolean;
  ended: boolean;
}): string {
  return JSON.stringify({
    amount: row.amount,
    category: row.category,
    label: row.label,
    periodMonths: row.periodMonths,
    renewalMonth: row.renewalMonth ?? null,
    merchantPatterns: row.merchantPatterns,
    coverAnyAmount: row.coverAnyAmount,
    shareOf: row.shareOf,
    ended: row.ended
  });
}

function normalizeInput(input: BillInput): StoredFixedBill {
  const draft: FixedBill = {
    billId: input.billId,
    version: 1,
    effectiveFrom: yearMonth(input.effectiveFrom),
    amount: cents(input.amount),
    category: categoryId(input.category),
    label: input.label,
    periodMonths: input.periodMonths,
    renewalMonth: input.renewalMonth,
    merchantPatterns: input.merchantPatterns ?? [],
    coverAnyAmount: !!input.coverAnyAmount,
    shareOf: !!input.shareOf,
    ended: !!input.ended
  };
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
    merchantPatterns: input.merchantPatterns ?? [],
    coverAnyAmount: !!input.coverAnyAmount,
    shareOf: !!input.shareOf,
    ended: !!input.ended
  };
  if (input.renewalMonth != null) stored.renewalMonth = input.renewalMonth;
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

export function upsertBill(db: Db, input: BillInput): StoredFixedBill {
  const next = normalizeInput(input);
  const current = listBillVersions(db, next.billId).at(-1);
  if (current && contentKey(current) === contentKey(next)) return current;
  const version = current ? current.version + 1 : 1;
  db.prepare(
    `INSERT INTO fixed_bill (
      bill_id, version, effective_from, amount_cents, category_id, label,
      period_months, renewal_month, merchant_patterns, cover_any_amount, share_of, ended
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    next.billId,
    version,
    next.effectiveFrom,
    next.amount,
    next.category,
    next.label,
    next.periodMonths,
    next.renewalMonth ?? null,
    JSON.stringify(next.merchantPatterns),
    next.coverAnyAmount ? 1 : 0,
    next.shareOf ? 1 : 0,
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
