import {
  billStatus,
  countedFromCharge,
  cents,
  isoDate,
  yearMonth,
  yearMonthOf,
  type BillGroup,
  type BillShare,
  type BillStatus,
  type IsoDate
} from '../domain/index.js';
import {
  listBillsAsOf,
  listBillVersions,
  listCurrentBills,
  toFixedBills,
  upsertBill,
  type BillInput,
  type Db,
  type StoredFixedBill
} from '../store/index.js';

export function utcToday(): IsoDate {
  return isoDate(new Date().toISOString().slice(0, 10));
}

export type BillWrite = {
  billId?: string;
  effectiveFrom: string;
  amount: number;
  category: string;
  label: string;
  periodMonths?: number;
  renewalMonth?: number | null;
  nextRenewal?: string | null;
  group?: BillGroup;
  merchantPatterns?: string[];
  coverAnyAmount?: boolean;
  shareOf?: boolean | BillShare;
  paidBackCents?: number;
  cancelledOn?: string | null;
  endsOn?: string | null;
  ended?: boolean;
};

function slugId(label: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'bill';
}

export function uniqueBillId(db: Db, label: string, requested?: string): string {
  const base = (requested && requested.trim()) || slugId(label);
  const taken = new Set(listBillVersions(db).map((row) => row.billId));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
  throw new Error('could not allocate bill id');
}

function fromStored(row: StoredFixedBill, over: Partial<BillWrite> = {}): BillInput {
  const cancelledOn = over.cancelledOn !== undefined ? over.cancelledOn : row.cancelledOn;
  const endsOn = over.endsOn !== undefined ? over.endsOn : row.endsOn;
  const nextRenewal = over.nextRenewal !== undefined ? over.nextRenewal : row.nextRenewal;
  const renewalMonth = over.renewalMonth !== undefined ? over.renewalMonth : row.renewalMonth;
  const shareOf =
    over.shareOf !== undefined
      ? over.shareOf
      : row.shareNumerator !== 1 || row.shareDenominator !== 1
        ? { numerator: row.shareNumerator, denominator: row.shareDenominator }
        : row.shareOf;
  const input: BillInput = {
    billId: row.billId,
    effectiveFrom: over.effectiveFrom ?? row.effectiveFrom,
    amount: over.amount ?? row.amount,
    category: over.category ?? row.category,
    label: over.label ?? row.label,
    periodMonths: over.periodMonths ?? row.periodMonths,
    group: over.group ?? row.group,
    merchantPatterns: over.merchantPatterns ?? row.merchantPatterns,
    coverAnyAmount: over.coverAnyAmount ?? row.coverAnyAmount,
    shareOf,
    paidBackCents: over.paidBackCents !== undefined ? over.paidBackCents : row.paidBackCents,
    ended: over.ended ?? row.ended
  };
  if (renewalMonth != null) input.renewalMonth = renewalMonth;
  if (nextRenewal) input.nextRenewal = nextRenewal;
  if (cancelledOn) input.cancelledOn = cancelledOn;
  if (endsOn) input.endsOn = endsOn;
  return input;
}

export function requireBill(db: Db, billId: string): StoredFixedBill {
  const current = listCurrentBills(db).find((row) => row.billId === billId);
  if (!current) throw new Error(`bill not found: ${billId}`);
  return current;
}

export function createBill(db: Db, write: BillWrite): StoredFixedBill {
  const billId = uniqueBillId(db, write.label, write.billId);
  return upsertBill(db, {
    billId,
    effectiveFrom: write.effectiveFrom,
    amount: write.amount,
    category: write.category,
    label: write.label,
    periodMonths: write.periodMonths,
    renewalMonth: write.renewalMonth ?? undefined,
    nextRenewal: write.nextRenewal ?? undefined,
    group: write.group,
    merchantPatterns: write.merchantPatterns,
    coverAnyAmount: write.coverAnyAmount,
    shareOf: write.shareOf,
    paidBackCents: write.paidBackCents,
    cancelledOn: write.cancelledOn ?? undefined,
    endsOn: write.endsOn ?? undefined,
    ended: write.ended
  });
}

export function newBillVersion(db: Db, billId: string, write: Partial<BillWrite>): StoredFixedBill {
  const current = requireBill(db, billId);
  if (!write.effectiveFrom) throw new Error('invalid effectiveFrom');
  return upsertBill(db, fromStored(current, write));
}

export function cancelBill(
  db: Db,
  billId: string,
  input: { cancelledOn: string; endsOn: string; effectiveFrom?: string }
): StoredFixedBill {
  const current = requireBill(db, billId);
  const cancelledOn = isoDate(input.cancelledOn);
  const endsOn = isoDate(input.endsOn);
  const effectiveFrom = input.effectiveFrom ?? yearMonthOf(cancelledOn);
  return upsertBill(
    db,
    fromStored(current, {
      effectiveFrom,
      cancelledOn,
      endsOn,
      ended: false
    })
  );
}

export function undoCancelBill(db: Db, billId: string, effectiveFrom: string): StoredFixedBill {
  const current = requireBill(db, billId);
  return upsertBill(
    db,
    fromStored(current, {
      effectiveFrom,
      cancelledOn: null,
      endsOn: null,
      ended: false
    })
  );
}

export function endBill(
  db: Db,
  billId: string,
  input: { endsOn?: string; effectiveFrom?: string }
): StoredFixedBill {
  const current = requireBill(db, billId);
  const endsOn = input.endsOn ? isoDate(input.endsOn) : undefined;
  const effectiveFrom = input.effectiveFrom ?? (endsOn ? yearMonthOf(endsOn) : current.effectiveFrom);
  return upsertBill(
    db,
    fromStored(current, {
      effectiveFrom,
      ended: true,
      endsOn: endsOn ?? current.endsOn ?? null
    })
  );
}

export function updateBillAmountFromMonth(
  db: Db,
  billId: string,
  month: string,
  chargeCents: number
): StoredFixedBill {
  const ym = yearMonth(month);
  const asOf = listBillsAsOf(db, ym).find((row) => row.billId === billId);
  if (!asOf) throw new Error(`bill not found: ${billId}`);
  const [domain] = toFixedBills([asOf]);
  if (!domain) throw new Error(`bill not found: ${billId}`);
  const amount = countedFromCharge(cents(chargeCents), domain);
  return upsertBill(db, fromStored(asOf, { effectiveFrom: ym, amount }));
}

export type BillListRow = {
  current: StoredFixedBill;
  versions: StoredFixedBill[];
  status: BillStatus;
};

export function listBillsForUi(db: Db, today: IsoDate): BillListRow[] {
  const versions = listBillVersions(db);
  const byId = new Map<string, StoredFixedBill[]>();
  for (const row of versions) {
    const list = byId.get(row.billId);
    if (list) list.push(row);
    else byId.set(row.billId, [row]);
  }
  const current = listCurrentBills(db);
  const domain = toFixedBills(current);
  const statusById = new Map(domain.map((bill) => [bill.billId, billStatus(bill, today)]));
  return current
    .map((row) => ({
      current: row,
      versions: byId.get(row.billId) ?? [row],
      status: statusById.get(row.billId) ?? billStatus(toFixedBills([row])[0]!, today)
    }))
    .sort(
      (a, b) => a.current.label.localeCompare(b.current.label) || a.current.billId.localeCompare(b.current.billId)
    );
}
