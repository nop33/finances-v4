import type { Db } from '../connection.js';
import type { FxRate } from '../types.js';

type FxRow = {
  date: string;
  currency: string;
  rate_from_chf: number;
  fetched_at: string;
};

function mapFx(row: FxRow): FxRate {
  return {
    date: row.date,
    currency: row.currency,
    rateFromChf: row.rate_from_chf,
    fetchedAt: row.fetched_at
  };
}

export function getFxRate(db: Db, date: string, currency: string): FxRate | undefined {
  const row = db.prepare(
    'SELECT date, currency, rate_from_chf, fetched_at FROM fx_rate WHERE date = ? AND currency = ?'
  ).get(date, currency) as FxRow | undefined;
  return row ? mapFx(row) : undefined;
}

export function saveFxRate(db: Db, rate: FxRate): FxRate {
  db.prepare(
    `INSERT INTO fx_rate (date, currency, rate_from_chf, fetched_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (date, currency) DO NOTHING`
  ).run(rate.date, rate.currency, rate.rateFromChf, rate.fetchedAt);
  return getFxRate(db, rate.date, rate.currency)!;
}
