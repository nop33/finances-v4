import type { Brand } from './brand.js';

export type TxId = Brand<string, 'TxId'>;
export type CategoryId = Brand<string, 'CategoryId'>;
export type MerchantKey = Brand<string, 'MerchantKey'>;

const TX_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CATEGORY_ID = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const CONTROL = /[\u0000-\u001F\u007F]/;

export function txId(s: string): TxId {
  if (!TX_ID.test(s)) throw new Error(`invalid TxId: ${s}`);
  return s as TxId;
}

export function categoryId(s: string): CategoryId {
  if (!CATEGORY_ID.test(s)) throw new Error(`invalid CategoryId: ${s}`);
  return s as CategoryId;
}

export function merchantKey(s: string): MerchantKey {
  if (s.length === 0 || s.length > 256 || s !== s.trim() || CONTROL.test(s)) {
    throw new Error(`invalid MerchantKey: ${s}`);
  }
  return s as MerchantKey;
}
