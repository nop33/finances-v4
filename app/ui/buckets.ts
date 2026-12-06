export const SELF_TRANSFER_ID = 'Exclude/Self-transfer';
export const IGNORE_ID = 'Exclude/Ignore';
export const PAID_FOR_SOMEONE_ID = 'Exclude/Paid-for-someone';

export function isSelfTransfer(id: string | null | undefined): boolean {
  return id === SELF_TRANSFER_ID;
}

export function isIgnore(id: string | null | undefined): boolean {
  return id === IGNORE_ID;
}

export function isNonSpending(id: string | null | undefined): boolean {
  return Boolean(id?.startsWith('Exclude/'));
}
