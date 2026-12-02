import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { test } from 'node:test';
import { openStore, type Db } from '../store/connection.js';
import {
  insertImportBatch,
  insertMonth,
  insertRawTransaction,
  listAggregateChanges,
  listAggregateMonths,
  listRawTransactions,
  upsertCategory,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { startServer } from './server.js';

process.env.HISTORY_START = '2000-01';

const TOKEN = 't'.repeat(32);
const FAILING_FX = {
  async getRate() {
    return null;
  }
};

function neon(rows: Array<[string, string, string]>): string {
  const header =
    '"Date";"Amount";"Original amount";"Original currency";"Exchange rate";"Description";"Subject";"Category"';
  const body = rows.map(
    ([date, amount, merchant]) => `${date};${amount};${amount};CHF;1.00;${merchant};item;Food`
  );
  return [header, ...body].join('\n');
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function seedCategories(db: Db): void {
  upsertCategory(db, {
    id: 'coffee',
    group: 'Food',
    leaf: 'Coffee',
    tier: 'want',
    active: true,
    sheetColumn: 'C'
  });
  upsertCategory(db, {
    id: 'snacks',
    group: 'Food',
    leaf: 'Snacks',
    tier: 'want',
    active: true,
    sheetColumn: 'D'
  });
  upsertCategory(db, {
    id: 'misc-unmapped',
    group: 'Misc',
    leaf: 'Unmapped',
    tier: 'want',
    active: true,
    sheetColumn: null
  });
}

function closeHttp(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
}

async function withServer(
  fn: (ctx: { db: Db; origin: string; token: string }) => Promise<void>
): Promise<void> {
  const db = openStore();
  seedCategories(db);
  const server = await startServer({
    db,
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    fx: FAILING_FX
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('missing listen address');
    await fn({ db, origin: `http://127.0.0.1:${addr.port}`, token: TOKEN });
  } finally {
    await closeHttp(server);
    db.close();
  }
}

type Envelope = { error: { code: string; message: string; details?: unknown } };

async function call(
  origin: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; json: unknown }> {
  const headers = new Headers({ connection: 'close' });
  if (opts.token) headers.set('authorization', `Bearer ${opts.token}`);
  let body: string | undefined;
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers.set('content-type', 'application/json');
  }
  const res = await fetch(`${origin}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json };
}

function envelopeOf(json: unknown): Envelope['error'] {
  assert.ok(json && typeof json === 'object' && 'error' in json);
  const error = (json as Envelope).error;
  assert.equal(typeof error.code, 'string');
  return error;
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-agg',
    sha256: 'c'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2026-10-15T12:00:00.000Z',
    minDate: '2026-10-12',
    maxDate: '2026-10-12',
    rowCount: 1,
    parseReport: '{"rows":1}'
  };
}

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
  return {
    id: 'tx-cafe',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2026-10-12',
    merchantRaw: 'Cafe Example',
    merchantKey: 'cafe example',
    merchantKeyVersion: 1,
    original: { amount: 1250, currency: 'CHF' },
    chf: { amount: 1250, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-agg',
    enteredBy: 'import',
    ...over
  };
}

test('PUT aggregate twice is a no-op; a changed body replaces and records it', async () => {
  await withServer(async ({ origin, token, db }) => {
    const body = { categories: { coffee: 5000, snacks: 2100 }, note: 'sheet row' };
    const first = await call(origin, '/agent/v1/aggregate/2026-07', { method: 'PUT', token, body });
    assert.equal(first.status, 200);
    const firstBody = first.json as {
      status: string;
      ym: string;
      total_cents: number;
      updated_at: string;
      note: string | null;
      categories: { coffee: number; snacks: number };
      unmapped: unknown[];
    };
    assert.equal(firstBody.status, 'replaced');
    assert.equal(firstBody.ym, '2026-07');
    assert.equal(firstBody.total_cents, 7100);
    assert.equal(firstBody.note, 'sheet row');
    assert.deepEqual(firstBody.categories, { coffee: 5000, snacks: 2100 });
    assert.deepEqual(firstBody.unmapped, []);
    assert.ok(Number.isInteger(firstBody.total_cents));
    assert.equal(listAggregateChanges(db, '2026-07').length, 1);

    const second = await call(origin, '/agent/v1/aggregate/2026-07', { method: 'PUT', token, body });
    assert.equal(second.status, 200);
    const secondBody = second.json as { status: string; updated_at: string; total_cents: number };
    assert.equal(secondBody.status, 'noop');
    assert.equal(secondBody.updated_at, firstBody.updated_at);
    assert.equal(secondBody.total_cents, 7100);
    assert.equal(listAggregateChanges(db, '2026-07').length, 1);
    assert.equal(listAggregateMonths(db, '2026-07').length, 2);

    const third = await call(origin, '/agent/v1/aggregate/2026-07', {
      method: 'PUT',
      token,
      body: { categories: { coffee: 4000, 'misc-unmapped': 800 } }
    });
    assert.equal(third.status, 200);
    const thirdBody = third.json as {
      status: string;
      total_cents: number;
      updated_at: string;
      note: string | null;
      categories: Record<string, number>;
      unmapped: Array<{ category: string; amount_cents: number }>;
    };
    assert.equal(thirdBody.status, 'replaced');
    assert.equal(thirdBody.total_cents, 4800);
    assert.equal(thirdBody.note, null);
    assert.notEqual(thirdBody.updated_at, firstBody.updated_at);
    assert.deepEqual(thirdBody.categories, { coffee: 4000, 'misc-unmapped': 800 });
    assert.deepEqual(thirdBody.unmapped, [{ category: 'misc-unmapped', amount_cents: 800 }]);
    assert.equal(listAggregateChanges(db, '2026-07').length, 2);
    assert.deepEqual(
      listAggregateMonths(db, '2026-07').map((row) => row.category).sort(),
      ['coffee', 'misc-unmapped']
    );
  });
});

test('PUT aggregate unknown category is 400 with the id; non-integer cents are 400; token is required', async () => {
  await withServer(async ({ origin, token, db }) => {
    const missing = await call(origin, '/agent/v1/aggregate/2026-07', {
      method: 'PUT',
      body: { categories: { coffee: 5000 } }
    });
    assert.equal(missing.status, 401);
    assert.equal(envelopeOf(missing.json).code, 'unauthorized');
    assert.equal(listAggregateMonths(db).length, 0);

    const unknown = await call(origin, '/agent/v1/aggregate/2026-07', {
      method: 'PUT',
      token,
      body: { categories: { coffee: 5000, ghost: 100, nope: 2 } }
    });
    assert.equal(unknown.status, 400);
    const err = envelopeOf(unknown.json);
    assert.equal(err.code, 'unknown_category');
    assert.deepEqual((err.details as { unknown: string[] }).unknown, ['ghost', 'nope']);
    assert.equal(listAggregateMonths(db).length, 0);
    assert.equal(listAggregateChanges(db).length, 0);

    const notInt = await call(origin, '/agent/v1/aggregate/2026-07', {
      method: 'PUT',
      token,
      body: { categories: { coffee: 12.5 } }
    });
    assert.equal(notInt.status, 400);
    assert.equal(envelopeOf(notInt.json).code, 'invalid_body');
    assert.equal(listAggregateMonths(db).length, 0);
  });
});

test('month with transactions rejects an aggregate; month with an aggregate rejects ingest; nothing is written', async () => {
  await withServer(async ({ origin, token, db }) => {
    insertImportBatch(db, sampleBatch());
    insertRawTransaction(db, sampleRaw());
    const againstTx = await call(origin, '/agent/v1/aggregate/2026-10', {
      method: 'PUT',
      token,
      body: { categories: { coffee: 5000 } }
    });
    assert.equal(againstTx.status, 409);
    const txErr = envelopeOf(againstTx.json);
    assert.equal(txErr.code, 'month_has_transactions');
    assert.deepEqual((txErr.details as { ym: string }).ym, '2026-10');
    assert.equal(listAggregateMonths(db).length, 0);
    assert.equal(listRawTransactions(db).length, 1);

    insertMonth(db, { ym: '2026-11', kind: 'transactional', state: 'closed', currentVersion: 1 });
    const againstClosed = await call(origin, '/agent/v1/aggregate/2026-11', {
      method: 'PUT',
      token,
      body: { categories: { coffee: 5000 } }
    });
    assert.equal(againstClosed.status, 409);
    assert.equal(envelopeOf(againstClosed.json).code, 'month_has_transactions');
    assert.equal(listAggregateMonths(db, '2026-11').length, 0);

    const put = await call(origin, '/agent/v1/aggregate/2026-07', {
      method: 'PUT',
      token,
      body: { categories: { coffee: 5000 } }
    });
    assert.equal(put.status, 200);
    const text = neon([['2026-07-15', '-12.50', 'Cafe Example']]);
    const ingest = await call(origin, '/agent/v1/ingest', {
      method: 'POST',
      token,
      body: { files: [{ name: 'neon-synthetic.csv', content_text: text, sha256: sha256(text) }] }
    });
    assert.equal(ingest.status, 409);
    const ingestErr = envelopeOf(ingest.json);
    assert.equal(ingestErr.code, 'month_is_aggregate');
    assert.deepEqual((ingestErr.details as { ym: string }).ym, '2026-07');
    assert.equal(listRawTransactions(db).length, 1);
    assert.equal(listRawTransactions(db).filter((tx) => tx.bookedOn.startsWith('2026-07')).length, 0);
    assert.deepEqual(listAggregateMonths(db, '2026-07'), [{ ym: '2026-07', category: 'coffee', amount: 5000 }]);

    const manual = await call(origin, '/agent/v1/manual-entries', {
      method: 'POST',
      token,
      body: { booked_on: '2026-07-20', merchant_raw: 'Shop Example', amount_cents: 400 }
    });
    assert.equal(manual.status, 409);
    assert.equal(envelopeOf(manual.json).code, 'month_is_aggregate');
    assert.equal(listRawTransactions(db).length, 1);
  });
});

test('GET aggregate lists month totals; combined report marks origins, cents, gap, and unmapped', async () => {
  await withServer(async ({ origin, token, db }) => {
    const missing = await call(origin, '/agent/v1/aggregate');
    assert.equal(missing.status, 401);

    const put = await call(origin, '/agent/v1/aggregate/2026-07', {
      method: 'PUT',
      token,
      body: { categories: { coffee: 5000, 'misc-unmapped': 800 } }
    });
    assert.equal(put.status, 200);

    const listed = await call(origin, '/agent/v1/aggregate', { token });
    assert.equal(listed.status, 200);
    const listBody = listed.json as {
      months: Array<{
        ym: string;
        total_cents: number;
        updated_at: string;
        categories: Record<string, number>;
        unmapped: Array<{ category: string; amount_cents: number }>;
      }>;
    };
    assert.equal(listBody.months.length, 1);
    assert.equal(listBody.months[0]?.ym, '2026-07');
    assert.equal(listBody.months[0]?.total_cents, 5800);
    assert.ok(listBody.months[0]?.updated_at);
    assert.deepEqual(listBody.months[0]?.categories, { coffee: 5000, 'misc-unmapped': 800 });
    assert.deepEqual(listBody.months[0]?.unmapped, [{ category: 'misc-unmapped', amount_cents: 800 }]);
    assert.ok(!('lines' in (listBody.months[0] ?? {})));

    insertImportBatch(db, sampleBatch());
    insertRawTransaction(db, sampleRaw());
    const decided = await call(origin, '/agent/v1/decisions', {
      method: 'POST',
      token,
      body: {
        items: [
          {
            tx_id: 'tx-cafe',
            expected_rev: 0,
            verdict: { type: 'category', category: 'misc-unmapped' }
          }
        ]
      }
    });
    assert.equal(decided.status, 200);

    const report = await call(origin, '/agent/v1/report?from=2026-07&to=2026-10', { token });
    assert.equal(report.status, 200);
    const body = report.json as {
      from: string;
      to: string;
      months: Array<{
        ym: string;
        origin: string;
        total_cents?: number;
        categories?: Record<string, number>;
        unmapped?: Array<{ category: string; amount_cents: number }>;
      }>;
      series: Array<{ category: string; by_month: Record<string, number> }>;
    };
    assert.equal(body.from, '2026-07');
    assert.equal(body.to, '2026-10');
    assert.deepEqual(
      body.months.map((row) => ({ ym: row.ym, origin: row.origin })),
      [
        { ym: '2026-07', origin: 'aggregate' },
        { ym: '2026-08', origin: 'gap' },
        { ym: '2026-09', origin: 'gap' },
        { ym: '2026-10', origin: 'transactions' }
      ]
    );
    const gap = body.months.find((row) => row.origin === 'gap');
    assert.equal(gap?.total_cents, undefined);
    assert.equal(gap?.categories, undefined);
    const agg = body.months.find((row) => row.ym === '2026-07')!;
    assert.equal(agg.total_cents, 5800);
    assert.equal(agg.categories?.coffee, 5000);
    assert.deepEqual(agg.unmapped, [{ category: 'misc-unmapped', amount_cents: 800 }]);
    const tx = body.months.find((row) => row.ym === '2026-10')!;
    assert.equal(tx.origin, 'transactions');
    assert.equal(tx.total_cents, 1250);
    assert.equal(tx.categories?.['misc-unmapped'], 1250);
    assert.deepEqual(tx.unmapped, [{ category: 'misc-unmapped', amount_cents: 1250 }]);
    const coffee = body.series.find((row) => row.category === 'coffee');
    assert.deepEqual(coffee?.by_month, { '2026-07': 5000 });
    assert.ok(!('2026-08' in (coffee?.by_month ?? {})));
    assert.ok(!('2026-09' in (coffee?.by_month ?? {})));
    const unmapped = body.series.find((row) => row.category === 'misc-unmapped');
    assert.deepEqual(unmapped?.by_month, { '2026-07': 800, '2026-10': 1250 });
    assert.ok(body.series.every((row) => Object.values(row.by_month).every(Number.isInteger)));

    const cats = await call(origin, '/agent/v1/categories', { token });
    assert.equal(cats.status, 200);
    const catBody = cats.json as { categories: Array<{ id: string; sheet_column: string | null }> };
    assert.ok(catBody.categories.some((row) => row.id === 'coffee' && row.sheet_column === 'C'));
    assert.ok(catBody.categories.some((row) => row.id === 'misc-unmapped' && row.sheet_column === null));
  });
});
