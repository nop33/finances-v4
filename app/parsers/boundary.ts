import { createHash } from 'node:crypto';
import { ParseError } from './error.js';
import { parseCurrency, parseIsoDate } from './money.js';
import { collapseMerchantWhitespace } from './text.js';
import { DraftRow, ParsedRow, Source } from './types.js';

const SOURCES = new Set<Source>(['cembra', 'swisscard', 'neon', 'revolut', 'sbb', 'splitwise']);

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function naturalKey(row: DraftRow): string {
  return [
    row.source,
    row.account,
    row.date,
    row.merchantRaw,
    String(row.originalAmountCents),
    row.originalCurrency
  ].join('\0');
}

export function toParsedRows(drafts: DraftRow[], expectedSource?: Source): ParsedRow[] {
  const counts = new Map<string, number>();
  return drafts.map((draft) => {
    if (expectedSource && draft.source !== expectedSource) {
      throw new ParseError(draft.row, `source ${draft.source} does not match ${expectedSource}`);
    }
    if (!SOURCES.has(draft.source)) {
      throw new ParseError(draft.row, `unknown source ${draft.source}`);
    }
    const date = parseIsoDate(draft.date);
    if (!date) throw new ParseError(draft.row, `invalid date ${draft.date}`);
    const merchantRaw = collapseMerchantWhitespace(draft.merchantRaw);
    if (!merchantRaw) throw new ParseError(draft.row, 'empty merchant');
    if (!Number.isInteger(draft.originalAmountCents)) {
      throw new ParseError(draft.row, 'amount is not integer cents');
    }
    const originalCurrency = parseCurrency(draft.originalCurrency);
    if (!originalCurrency) {
      throw new ParseError(draft.row, `invalid currency ${draft.originalCurrency}`);
    }
    const account = draft.account.trim();
    const description = draft.description.trim();
    const pending = Boolean(draft.pending);
    const key = naturalKey({ ...draft, date, merchantRaw, originalCurrency, account, description });
    const ordinal = (counts.get(key) ?? 0) + 1;
    counts.set(key, ordinal);
    return {
      date,
      source: draft.source,
      account,
      merchantRaw,
      description,
      originalAmountCents: draft.originalAmountCents,
      originalCurrency,
      kindHint: draft.kindHint,
      pending,
      fingerprint: sha256Hex(`${key}\0${ordinal}`)
    };
  });
}
