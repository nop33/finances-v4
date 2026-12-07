import { categoryId, type CategoryId } from './ids.js';
import type { CategoryKind, ExcludeReason, Verdict } from './types.js';

export const EXCLUDE_GROUP = 'Exclude';
export const SELF_TRANSFER_LEAF = 'Self transfer';
export const IGNORE_LEAF = 'Ignore';
export const SELF_TRANSFER_ID = categoryId('Exclude/Self-transfer');
export const IGNORE_ID = categoryId('Exclude/Ignore');

export const INCOME_GROUP = 'Income';
export const SALARY_ID = categoryId('Income/Salary');
export const CASHBACK_ID = categoryId('Income/Cashback-rewards');
export const SIGNUP_BONUS_ID = categoryId('Income/Sign-up-bonuses');
export const OTHER_INCOME_ID = categoryId('Income/Other-income');

const SELF_TRANSFER_REASONS = new Set<ExcludeReason>(['transfer', 'card-payment', 'top-up']);

export function isSelfTransfer(id: string | null | undefined): boolean {
  return id === SELF_TRANSFER_ID;
}

export function isIgnore(id: string | null | undefined): boolean {
  return id === IGNORE_ID;
}

export function isNonSpending(id: string | null | undefined): boolean {
  return Boolean(id?.startsWith(`${EXCLUDE_GROUP}/`));
}

export function isIncome(id: string | null | undefined): boolean {
  return Boolean(id?.startsWith(`${INCOME_GROUP}/`));
}

export function isExpenseCategory(id: string | null | undefined): boolean {
  return Boolean(id) && !isNonSpending(id) && !isIncome(id);
}

export function categoryKindOf(id: string | null | undefined): CategoryKind {
  return isIncome(id) ? 'income' : 'expense';
}

/** Ledger amounts are spend-positive / received-negative. Income totals flip that. */
export function asIncomeCents(ledgerAmount: number): number {
  return -ledgerAmount;
}

export function bucketIdForExcludeReason(reason: ExcludeReason): CategoryId {
  return SELF_TRANSFER_REASONS.has(reason) ? SELF_TRANSFER_ID : IGNORE_ID;
}

export function isSelfTransferVerdict(verdict: Verdict | null | undefined): boolean {
  if (!verdict) return false;
  if (verdict.type === 'category') return isSelfTransfer(verdict.category);
  if (verdict.type === 'exclude') return SELF_TRANSFER_REASONS.has(verdict.reason);
  return false;
}

export function isNonSpendingVerdict(verdict: Verdict | null | undefined): boolean {
  if (!verdict) return false;
  if (verdict.type === 'exclude') return true;
  if (verdict.type === 'category') return isNonSpending(verdict.category);
  return false;
}
