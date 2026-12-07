import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { test } from 'node:test';
import { SALARY_ID } from '../domain/index.js';
import { openStore, type Db } from '../store/connection.js';
import {
  insertImportBatch,
  insertRawTransaction,
  saveCategorisationRule,
  saveDecision,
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

function seedCategory(db: Db, id: string, leaf: string, group = 'Food', sheetColumn: string | null = 'C'): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, ?, ?, 'want', 1, ?)`
  ).run(id, group, leaf, sheetColumn);
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-income',
    sha256: 'd'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2026-10-15T12:00:00.000Z',
    minDate: '2026-10-12',
    maxDate: '2026-10-12',
    rowCount: 2,
    parseReport: '{"rows":2}'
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
    batchId: 'batch-income',
    enteredBy: 'import',
    ...over
  };
}

function closeHttp(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
}

async function withServer(fn: (ctx: { db: Db; origin: string; token: string }) => Promise<void>): Promise<void> {
  const db = openStore();
  seedCategory(db, 'coffee', 'Coffee');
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

test('income is excluded from expense total and sheet mirror; report returns it separately', async () => {
  await withServer(async ({ origin, token, db }) => {
    insertImportBatch(db, sampleBatch());
    insertRawTransaction(db, sampleRaw());
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-salary',
        merchantRaw: 'Example Employer AG',
        merchantKey: 'example employer ag',
        original: { amount: -500000, currency: 'CHF' },
        chf: { amount: -500000, fx: null, status: 'ok' }
      })
    );
    saveDecision(db, {
      txId: 'tx-cafe',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2026-10-20T08:00:00.000Z',
      decidedBy: 'ui'
    });
    saveDecision(db, {
      txId: 'tx-salary',
      verdict: { type: 'category', category: SALARY_ID },
      rememberMerchant: true,
      decidedAt: '2026-10-20T08:00:00.000Z',
      decidedBy: 'ui'
    });

    const report = await call(origin, '/agent/v1/report?from=2026-10&to=2026-10', { token });
    assert.equal(report.status, 200);
    const month = (
      report.json as {
        months: Array<{
          total_cents?: number;
          categories?: Record<string, number>;
          income_cents?: number;
          income?: Record<string, number>;
        }>;
        series: Array<{ category: string }>;
      }
    ).months[0]!;
    assert.equal(month.total_cents, 1250);
    assert.equal(month.categories?.coffee, 1250);
    assert.equal(month.categories?.[SALARY_ID], undefined);
    assert.equal(month.income_cents, 500000);
    assert.equal(month.income?.[SALARY_ID], 500000);
    const series = (report.json as { series: Array<{ category: string }> }).series;
    assert.equal(series.some((row) => row.category === SALARY_ID), false);
    assert.equal(series.some((row) => row.category === 'coffee'), true);

    const mirror = await call(origin, '/agent/v1/months/2026-10/mirror', { token });
    assert.equal(mirror.status, 200);
    const mirrorBody = mirror.json as {
      ledger_rows: Record<string, { category: string; amount_cents: number }>;
      expences_row: Record<string, number>;
      unmapped: unknown[];
    };
    assert.equal(mirrorBody.ledger_rows['tx-cafe:0']?.amount_cents, 1250);
    assert.equal(mirrorBody.ledger_rows['tx-salary:0'], undefined);
    assert.equal(mirrorBody.expences_row.C, 1250);
    assert.deepEqual(mirrorBody.unmapped, []);

    const uiLedger = await call(origin, '/ui/v1/months/2026-10/ledger');
    assert.equal(uiLedger.status, 200);
    const lines = (uiLedger.json as { lines: Array<{ category: string; amount_cents: number }> }).lines;
    assert.ok(lines.some((line) => line.category === 'coffee' && line.amount_cents === 1250));
    assert.ok(lines.some((line) => line.category === SALARY_ID && line.amount_cents === -500000));

    const cats = await call(origin, '/ui/v1/categories');
    const listed = (cats.json as { categories: Array<{ id: string; kind: string; sheet_column: string | null }> })
      .categories;
    const salary = listed.find((row) => row.id === SALARY_ID);
    assert.equal(salary?.kind, 'income');
    assert.equal(salary?.sheet_column, null);
  });
});

test('a salary merchant rule categorises incoming pay', async () => {
  await withServer(async ({ origin, db }) => {
    insertImportBatch(db, sampleBatch());
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-salary',
        merchantRaw: 'Example Employer AG',
        merchantKey: 'example employer ag',
        original: { amount: -500000, currency: 'CHF' },
        chf: { amount: -500000, fx: null, status: 'ok' }
      })
    );
    saveCategorisationRule(db, {
      id: 'rule-salary',
      pattern: 'example employer',
      category: SALARY_ID
    });
    const queue = await call(origin, '/ui/v1/months/2026-10/queue?mode=full');
    assert.equal(queue.status, 200);
    const card = (
      queue.json as {
        cards: Array<{
          kind: string;
          tx?: { id: string };
          suggestion: { verdict: { type: string; category?: string } };
        }>;
      }
    ).cards.find((row) => row.kind === 'tx' && row.tx?.id === 'tx-salary');
    assert.equal(card?.suggestion.verdict.type, 'category');
    assert.equal(card?.suggestion.verdict.category, SALARY_ID);
  });
});
