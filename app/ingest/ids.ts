import { ledgerHash, merchantKey, txId } from '../domain/index.js';
import type { ParsedRow } from '../parsers/types.js';
import { collapseMerchantWhitespace, repairMojibake } from '../parsers/text.js';

export const MERCHANT_KEY_VERSION = 1;

export type NaturalKey = {
  source: string;
  account: string;
  bookedOn: string;
  merchantRaw: string;
  amount: number;
  currency: string;
};

export function repairRow(row: ParsedRow): ParsedRow {
  const merchantRaw =
    collapseMerchantWhitespace(repairMojibake(row.merchantRaw)) ||
    collapseMerchantWhitespace(row.merchantRaw);
  return {
    ...row,
    merchantRaw,
    description: repairMojibake(row.description)
  };
}

export function naturalKeyOf(row: NaturalKey): string {
  return [
    row.source,
    row.account,
    row.bookedOn,
    row.merchantRaw,
    String(row.amount),
    row.currency
  ].join('\0');
}

export async function assignTxId(row: NaturalKey, ordinal: number): Promise<string> {
  const digest = await ledgerHash({
    source: row.source,
    account: row.account,
    bookedOn: row.bookedOn,
    merchantRaw: row.merchantRaw,
    amount: row.amount,
    currency: row.currency,
    ordinal
  });
  return txId(digest);
}

export async function assignIds(rows: ParsedRow[]): Promise<Array<{ row: ParsedRow; id: string; ordinal: number }>> {
  const counts = new Map<string, number>();
  const out: Array<{ row: ParsedRow; id: string; ordinal: number }> = [];
  for (const row of rows) {
    const key = naturalKeyOf({
      source: row.source,
      account: row.account,
      bookedOn: row.date,
      merchantRaw: row.merchantRaw,
      amount: row.originalAmountCents,
      currency: row.originalCurrency
    });
    const ordinal = (counts.get(key) ?? 0) + 1;
    counts.set(key, ordinal);
    const id = await assignTxId(
      {
        source: row.source,
        account: row.account,
        bookedOn: row.date,
        merchantRaw: row.merchantRaw,
        amount: row.originalAmountCents,
        currency: row.originalCurrency
      },
      ordinal
    );
    out.push({ row, id, ordinal });
  }
  return out;
}

export function merchantKeyOf(merchantRaw: string): string {
  return merchantKey(collapseMerchantWhitespace(merchantRaw));
}
