import { addDays, daysBetween, isoDate, type IsoDate } from './dates.js';
import { categoryId, txId, type CategoryId, type TxId } from './ids.js';
import { cents, type Cents } from './money.js';
import type { Category, Decision, Verdict } from './types.js';

export type PaybackTx = {
  id: string;
  bookedOn: string;
  chf: { amount: number };
};

/** Non-spending bucket; no sheet column. Same Exclude group family as transfer/noise. */
export const PAID_FOR_SOMEONE_ID = categoryId('Exclude/Paid-for-someone');
export const PAID_FOR_SOMEONE_GROUP = 'Exclude';
export const PAID_FOR_SOMEONE_LEAF = 'Paid for someone';

export const PAYBACK_WINDOW_DAYS = 60;
export const PAYBACK_OVERDUE_DAYS = 30;

export const GIFT_GROUP = 'Gifts/Donations';
export const GENERIC_GIFT_ID = categoryId('Gifts/Donations/Gift');

const GENERIC_GIFT_LEAF = /^(gift|gifts|gifting)$/i;
const SPECIFIC_GIFT_LEAF = /sent-to|donation|verein|crypto/i;

export type PaybackLink = {
  id: string;
  repaymentTxId: TxId;
  outflowTxId: TxId;
  outflowPart: number;
  amount: Cents;
};

export type PaidPart = {
  txId: TxId;
  part: number;
  amount: Cents;
  bookedOn: IsoDate;
};

export type PaybackStatus = 'paid_back' | 'waiting';

export type PaybackView = {
  role: 'outflow' | 'repayment';
  status: PaybackStatus | null;
  owed: Cents;
  linked: Cents;
  overdue: boolean;
  links: PaybackLink[];
};

export function isPaidForSomeone(id: string | null | undefined): boolean {
  return id === PAID_FOR_SOMEONE_ID;
}

export function paidForSomeoneParts(tx: PaybackTx, decision: Decision | null): PaidPart[] {
  if (!decision) return [];
  if (decision.verdict.type === 'category' && isPaidForSomeone(decision.verdict.category)) {
    return [
      {
        txId: txId(tx.id),
        part: 0,
        amount: cents(Math.abs(tx.chf.amount)),
        bookedOn: isoDate(tx.bookedOn)
      }
    ];
  }
  if (decision.verdict.type !== 'split') return [];
  const out: PaidPart[] = [];
  decision.verdict.parts.forEach((part, i) => {
    if (!isPaidForSomeone(part.category)) return;
    out.push({
      txId: txId(tx.id),
      part: i,
      amount: cents(Math.abs(part.amount)),
      bookedOn: isoDate(tx.bookedOn)
    });
  });
  return out;
}

export function linkedToPart(
  links: readonly PaybackLink[],
  outflowTxId: TxId,
  part: number
): Cents {
  let sum = 0;
  for (const link of links) {
    if (link.outflowTxId === outflowTxId && link.outflowPart === part) sum += link.amount;
  }
  return cents(sum);
}

export function linkedFromRepayment(links: readonly PaybackLink[], repaymentTxId: TxId): Cents {
  let sum = 0;
  for (const link of links) {
    if (link.repaymentTxId === repaymentTxId) sum += link.amount;
  }
  return cents(sum);
}

export function remainingOf(owed: Cents, linked: Cents): Cents {
  return cents(Math.max(0, owed - linked));
}

export function paybackStatusOf(owed: Cents, linked: Cents): PaybackStatus | null {
  if (owed <= 0) return null;
  return linked >= owed ? 'paid_back' : 'waiting';
}

export function isPaybackOverdue(
  bookedOn: IsoDate,
  owed: Cents,
  linked: Cents,
  asOf: IsoDate
): boolean {
  if (owed <= 0 || linked >= owed) return false;
  return daysBetween(bookedOn, asOf) >= PAYBACK_OVERDUE_DAYS;
}

export function isIncoming(amount: number): boolean {
  return amount < 0;
}

export function inPaybackWindow(outflowOn: IsoDate, repaymentOn: IsoDate): boolean {
  const days = daysBetween(outflowOn, repaymentOn);
  return days >= 0 && days <= PAYBACK_WINDOW_DAYS;
}

export function paybackView(
  tx: PaybackTx,
  decision: Decision | null,
  links: readonly PaybackLink[],
  asOf: IsoDate
): PaybackView | null {
  const parts = paidForSomeoneParts(tx, decision);
  if (parts.length > 0) {
    const owed = cents(parts.reduce((sum, part) => sum + part.amount, 0));
    const mine = links.filter((link) => link.outflowTxId === tx.id);
    const linked = cents(mine.reduce((sum, link) => sum + link.amount, 0));
    const overdue = parts.some((part) =>
      isPaybackOverdue(part.bookedOn, part.amount, linkedToPart(mine, part.txId, part.part), asOf)
    );
    return {
      role: 'outflow',
      status: paybackStatusOf(owed, linked),
      owed,
      linked,
      overdue,
      links: mine
    };
  }
  const mine = links.filter((link) => link.repaymentTxId === tx.id);
  if (mine.length === 0) return null;
  const linked = cents(mine.reduce((sum, link) => sum + link.amount, 0));
  const owed = cents(Math.abs(tx.chf.amount));
  return {
    role: 'repayment',
    status: paybackStatusOf(owed, linked),
    owed,
    linked,
    overdue: false,
    links: mine
  };
}

export type RepaymentCandidate = {
  txId: string;
  bookedOn: string;
  remaining: Cents;
  matchDelta: number;
};

export type OutflowCandidate = {
  part: PaidPart;
  remaining: Cents;
  matchDelta: number;
};

export function repaymentCandidates(
  outflow: PaybackTx,
  remainingOwed: Cents,
  incoming: readonly PaybackTx[],
  remainingByTx: ReadonlyMap<string, Cents>
): RepaymentCandidate[] {
  if (remainingOwed <= 0) return [];
  const rows: RepaymentCandidate[] = [];
  for (const tx of incoming) {
    if (!isIncoming(tx.chf.amount)) continue;
    if (!inPaybackWindow(isoDate(outflow.bookedOn), isoDate(tx.bookedOn))) continue;
    const remaining = remainingByTx.get(tx.id) ?? cents(Math.abs(tx.chf.amount));
    if (remaining <= 0) continue;
    rows.push({
      txId: tx.id,
      bookedOn: tx.bookedOn,
      remaining,
      matchDelta: Math.abs(remaining - remainingOwed)
    });
  }
  return rows.sort(
    (a, b) =>
      a.matchDelta - b.matchDelta ||
      a.bookedOn.localeCompare(b.bookedOn) ||
      a.txId.localeCompare(b.txId)
  );
}

export function outflowCandidates(
  repayment: PaybackTx,
  remainingRepayment: Cents,
  parts: readonly PaidPart[],
  remainingByPart: ReadonlyMap<string, Cents>
): OutflowCandidate[] {
  if (remainingRepayment <= 0 || !isIncoming(repayment.chf.amount)) return [];
  const rows: OutflowCandidate[] = [];
  for (const part of parts) {
    if (!inPaybackWindow(part.bookedOn, isoDate(repayment.bookedOn))) continue;
    const remaining = remainingByPart.get(`${part.txId}:${part.part}`) ?? part.amount;
    if (remaining <= 0) continue;
    rows.push({
      part,
      remaining,
      matchDelta: Math.abs(remaining - remainingRepayment)
    });
  }
  return rows.sort(
    (a, b) =>
      a.matchDelta - b.matchDelta ||
      a.part.bookedOn.localeCompare(b.part.bookedOn) ||
      a.part.txId.localeCompare(b.part.txId) ||
      a.part.part - b.part.part
  );
}

/**
 * Prefer the generic Gift leaf. The icon map has no generic Gift leaf
 * (only Sent-to-*, Donations, Verein, Crypto-gifts), so we look up
 * `Gifts/Donations/Gift` first, then a Gift/Gifts leaf, then the first
 * non-person-specific leaf in `Gifts/Donations`.
 */
export function giftCategoryId(categories: readonly Category[]): CategoryId | undefined {
  const active = categories.filter((row) => row.active);
  const exact = active.find((row) => row.id === GENERIC_GIFT_ID);
  if (exact) return exact.id;
  const inGroup = active.filter(
    (row) => row.group === GIFT_GROUP || row.id === GIFT_GROUP || row.id.startsWith(`${GIFT_GROUP}/`)
  );
  const generic = inGroup
    .filter((row) => GENERIC_GIFT_LEAF.test(row.leaf))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (generic[0]) return generic[0].id;
  const unspecific = inGroup
    .filter((row) => !SPECIFIC_GIFT_LEAF.test(row.leaf) && !SPECIFIC_GIFT_LEAF.test(row.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (unspecific[0]) return unspecific[0].id;
  const fallback = [...inGroup].sort((a, b) => a.id.localeCompare(b.id));
  return fallback[0]?.id;
}

export function replacePaidPartWithGift(
  verdict: Verdict,
  gift: CategoryId,
  part?: number
): Verdict | null {
  if (verdict.type === 'category') {
    if (!isPaidForSomeone(verdict.category)) return null;
    return { type: 'category', category: gift };
  }
  if (verdict.type !== 'split') return null;
  let changed = false;
  const parts = verdict.parts.map((row, i) => {
    if (!isPaidForSomeone(row.category)) return row;
    if (part !== undefined && i !== part) return row;
    changed = true;
    return { category: gift, amount: row.amount };
  });
  if (!changed) return null;
  return { type: 'split', parts };
}

export function repaymentNetAmount(amount: Cents, linkedIn: Cents): Cents | null {
  if (linkedIn <= 0 || amount >= 0) return amount;
  const remaining = amount + linkedIn;
  if (remaining >= 0) return null;
  return cents(remaining);
}

export function fullyLinkedRepayment(amount: number, linkedIn: number): boolean {
  return amount < 0 && linkedIn > 0 && linkedIn >= Math.abs(amount);
}

export function overdueAfter(bookedOn: IsoDate): IsoDate {
  return addDays(bookedOn, PAYBACK_OVERDUE_DAYS);
}
