import { cents } from '../domain/index.js';
import type { Db } from '../store/connection.js';
import { getFxRate, saveFxRate } from '../store/repos/fx.js';
import type { FxApplied, FxRate, FxStatus, RawTransaction } from '../store/types.js';

export type FxPort = {
  getRate(date: string, currency: string): Promise<number | null>;
};

export type ConvertedChf = {
  amount: number;
  fx: FxApplied | null;
  status: FxStatus;
};

export const FX_MISSING: ConvertedChf = { amount: 0, fx: null, status: 'fx_missing' };

export function chfFromRate(originalCents: number, rateFromChf: number): number {
  if (!(rateFromChf > 0) || !Number.isFinite(rateFromChf)) {
    throw new Error('invalid fx rate');
  }
  return cents(Math.round(originalCents / rateFromChf));
}

export function convertOriginal(
  originalCents: number,
  currency: string,
  rate: FxRate | null
): ConvertedChf {
  if (currency === 'CHF') {
    return { amount: cents(originalCents), fx: null, status: 'ok' };
  }
  if (!rate) return FX_MISSING;
  return {
    amount: chfFromRate(originalCents, rate.rateFromChf),
    fx: { rate: rate.rateFromChf, asOf: rate.date },
    status: 'ok'
  };
}

export async function resolveRate(
  db: Db,
  fx: FxPort,
  date: string,
  currency: string,
  memo: Map<string, FxRate | null>,
  pendingWrites: FxRate[]
): Promise<FxRate | null> {
  if (currency === 'CHF') return null;
  const key = `${date}:${currency}`;
  if (memo.has(key)) return memo.get(key) ?? null;
  const cached = getFxRate(db, date, currency);
  if (cached) {
    memo.set(key, cached);
    return cached;
  }
  const fetched = await fx.getRate(date, currency);
  if (fetched == null || !(fetched > 0) || !Number.isFinite(fetched)) {
    memo.set(key, null);
    return null;
  }
  const rate: FxRate = {
    date,
    currency,
    rateFromChf: fetched,
    fetchedAt: new Date().toISOString()
  };
  memo.set(key, rate);
  pendingWrites.push(rate);
  return rate;
}

export function applyRateWrites(db: Db, rates: readonly FxRate[]): void {
  for (const rate of rates) saveFxRate(db, rate);
}

export function withChf(tx: RawTransaction, converted: ConvertedChf): RawTransaction {
  return { ...tx, chf: converted };
}
