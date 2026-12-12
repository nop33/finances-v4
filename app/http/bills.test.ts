import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { test } from 'node:test';
import { openStore, type Db } from '../store/connection.js';
import {
  insertImportBatch,
  insertMonth,
  insertRawTransaction,
  saveDecision,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { startServer } from './server.js';

const TOKEN = 't'.repeat(32);
const FAILING_FX = {
  async getRate() {
    return null;
  }
};

function seedCategory(db: Db, id: string, leaf: string, group = 'Living'): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, ?, ?, 'need', 1, NULL)`
  ).run(id, group, leaf);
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
    seedCategory(db, 'living-rent', 'Rent');
    seedCategory(db, 'tech-phone', 'Phone', 'Tech');
    seedCategory(db, 'health-gym', 'Gym', 'Health');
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
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

test('agent bills CRUD: create, list status, version, cancel, undo, end', async () => {
  await withServer(async ({ origin, token }) => {
    const denied = await call(origin, '/agent/v1/bills');
    assert.equal(denied.status, 401);

    const created = await call(origin, '/agent/v1/bills', {
      method: 'POST',
      token,
      body: {
        label: 'Example Streaming',
        category: 'tech-phone',
        amount_cents: 1500,
        effective_from: '2026-01',
        period_months: 1,
        group: 'apps',
        next_renewal: '2026-12-20',
        merchant_patterns: ['example stream']
      }
    });
    assert.equal(created.status, 200);
    const createdBody = created.json as { bill: { bill_id: string; group: string; amount_cents: number } };
    assert.equal(createdBody.bill.group, 'apps');
    assert.equal(createdBody.bill.amount_cents, 1500);
    const id = createdBody.bill.bill_id;

    await call(origin, '/agent/v1/bills', {
      method: 'POST',
      token,
      body: {
        bill_id: 'example-family-music',
        label: 'Example Family Music',
        category: 'tech-phone',
        amount_cents: 400,
        effective_from: '2026-01',
        group: 'apps',
        share_of: { numerator: 1, denominator: 5 },
        merchant_patterns: ['example music family']
      }
    });
    await call(origin, '/agent/v1/bills', {
      method: 'POST',
      token,
      body: {
        bill_id: 'example-rent',
        label: 'Example Rent',
        category: 'living-rent',
        amount_cents: 80000,
        effective_from: '2026-01',
        group: 'bills'
      }
    });
    await call(origin, '/agent/v1/bills', {
      method: 'POST',
      token,
      body: {
        bill_id: 'example-pension',
        label: 'Example Pension',
        category: 'living-rent',
        amount_cents: 20000,
        effective_from: '2026-01',
        group: 'commitments'
      }
    });

    const listed = await call(origin, '/agent/v1/bills', { token });
    assert.equal(listed.status, 200);
    const listBody = listed.json as {
      totals: { bills_cents: number; apps_cents: number; commitments_cents: number; total_cents: number };
      bills: Array<{ bill_id: string; status: { kind: string }; share_of: unknown; charge_cents: number }>;
    };
    assert.equal(listBody.totals.bills_cents, 80000);
    assert.equal(listBody.totals.commitments_cents, 20000);
    assert.equal(listBody.totals.total_cents, 100000);
    assert.equal(listBody.totals.apps_cents, 1500 + 400);
    const music = listBody.bills.find((row) => row.bill_id === 'example-family-music');
    assert.deepEqual(music?.share_of, { numerator: 1, denominator: 5 });
    assert.equal(music?.charge_cents, 2000);
    assert.equal((music as { paid_back_cents?: number; net_cents?: number } | undefined)?.paid_back_cents, 0);
    assert.equal((music as { net_cents?: number } | undefined)?.net_cents, 400);

    const versioned = await call(origin, `/agent/v1/bills/${id}/versions`, {
      method: 'POST',
      token,
      body: { effective_from: '2026-06', amount_cents: 1600 }
    });
    assert.equal(versioned.status, 200);
    const versionBody = versioned.json as { bill: { version: number; amount_cents: number } };
    assert.equal(versionBody.bill.version, 2);
    assert.equal(versionBody.bill.amount_cents, 1600);

    const cancelled = await call(origin, `/agent/v1/bills/${id}/cancel`, {
      method: 'POST',
      token,
      body: { ends_on: '2027-04-03', cancelled_on: '2026-12-07' }
    });
    assert.equal(cancelled.status, 200);
    const cancelBody = cancelled.json as { bill: { cancelled_on: string; ends_on: string } };
    assert.equal(cancelBody.bill.cancelled_on, '2026-12-07');
    assert.equal(cancelBody.bill.ends_on, '2027-04-03');

    const undone = await call(origin, `/agent/v1/bills/${id}/cancel/undo`, { method: 'POST', token });
    assert.equal(undone.status, 200);
    const undoBody = undone.json as { bill: { cancelled_on: string | null } };
    assert.equal(undoBody.bill.cancelled_on, null);

    const ended = await call(origin, `/agent/v1/bills/${id}/end`, {
      method: 'POST',
      token,
      body: { ends_on: '2026-12-01' }
    });
    assert.equal(ended.status, 200);
    const endBody = ended.json as { bill: { ended: boolean } };
    assert.equal(endBody.bill.ended, true);

    const afterEnd = await call(origin, '/agent/v1/bills', { token });
    const afterBody = afterEnd.json as {
      totals: { apps_cents: number };
      bills: Array<{ bill_id: string; status: { kind: string } }>;
    };
    assert.equal(afterBody.bills.find((row) => row.bill_id === id)?.status.kind, 'ended');
    assert.equal(afterBody.totals.apps_cents, 400);
  });
});

test('agent bill version can take effect on a closed month', async () => {
  await withServer(async ({ origin, token, db }) => {
    await call(origin, '/agent/v1/bills', {
      method: 'POST',
      token,
      body: {
        bill_id: 'example-gym',
        label: 'Example Gym',
        category: 'health-gym',
        amount_cents: 7500,
        effective_from: '2026-01'
      }
    });
    insertMonth(db, {
      ym: '2026-03',
      kind: 'transactional',
      state: 'closed',
      currentVersion: 1
    });
    const updated = await call(origin, '/agent/v1/bills/example-gym/versions', {
      method: 'POST',
      token,
      body: { effective_from: '2026-03', amount_cents: 8000 }
    });
    assert.equal(updated.status, 200);
    const body = updated.json as { bill: { amount_cents: number; effective_from: string; version: number } };
    assert.equal(body.bill.amount_cents, 8000);
    assert.equal(body.bill.effective_from, '2026-03');
    assert.equal(body.bill.version, 2);
  });
});

test('ui bills list is unauthenticated and update-from-month acks the change', async () => {
  await withServer(async ({ origin, token, db }) => {
    void token;
    const created = await call(origin, '/ui/v1/bills', {
      method: 'POST',
      body: {
        bill_id: 'example-rent',
        label: 'Example Rent',
        category: 'living-rent',
        amount_cents: 80000,
        effective_from: '2026-10',
        merchant_patterns: ['example landlord']
      }
    });
    assert.equal(created.status, 200);
    const listed = await call(origin, '/ui/v1/bills');
    assert.equal(listed.status, 200);
    const updated = await call(origin, '/ui/v1/bills/example-rent/update-from-month', {
      method: 'POST',
      body: { month: '2026-10', charge_cents: 85000 }
    });
    assert.equal(updated.status, 200);
    const body = updated.json as { bill: { amount_cents: number; version: number } };
    assert.equal(body.bill.amount_cents, 85000);
    assert.equal(body.bill.version, 2);
    void db;
  });
});

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-rent',
    sha256: 'b'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2026-10-15T12:00:00.000Z',
    minDate: '2026-10-01',
    maxDate: '2026-10-28',
    rowCount: 2,
    parseReport: '{"rows":2}'
  };
}

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
  return {
    id: 'tx-flatmate-a',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2026-10-05',
    merchantRaw: 'Example Flatmate A',
    merchantKey: 'example flatmate a',
    merchantKeyVersion: 1,
    original: { amount: -90000, currency: 'CHF' },
    chf: { amount: -90000, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-rent',
    enteredBy: 'import',
    ...over
  };
}

test('agent bills list nets paid_back_cents; versioning stores it', async () => {
  await withServer(async ({ origin, token }) => {
    const created = await call(origin, '/agent/v1/bills', {
      method: 'POST',
      token,
      body: {
        bill_id: 'example-rent',
        label: 'Example Rent',
        category: 'living-rent',
        amount_cents: 300000,
        paid_back_cents: 180000,
        effective_from: '2026-01',
        group: 'bills',
        merchant_patterns: ['example landlord']
      }
    });
    assert.equal(created.status, 200);
    const createdBody = created.json as {
      bill: { amount_cents: number; paid_back_cents: number; net_cents: number; charge_cents: number };
    };
    assert.equal(createdBody.bill.amount_cents, 300000);
    assert.equal(createdBody.bill.paid_back_cents, 180000);
    assert.equal(createdBody.bill.net_cents, 120000);
    assert.equal(createdBody.bill.charge_cents, 300000);

    const listed = await call(origin, '/agent/v1/bills', { token });
    assert.equal(listed.status, 200);
    const listBody = listed.json as {
      totals: { bills_cents: number; total_cents: number };
      bills: Array<{ bill_id: string; amount_cents: number; paid_back_cents: number; net_cents: number }>;
    };
    assert.equal(listBody.totals.bills_cents, 120000);
    assert.equal(listBody.totals.total_cents, 120000);
    const rent = listBody.bills.find((row) => row.bill_id === 'example-rent');
    assert.equal(rent?.amount_cents, 300000);
    assert.equal(rent?.paid_back_cents, 180000);
    assert.equal(rent?.net_cents, 120000);

    const versioned = await call(origin, '/agent/v1/bills/example-rent/versions', {
      method: 'POST',
      token,
      body: { effective_from: '2026-06', paid_back_cents: 160000 }
    });
    assert.equal(versioned.status, 200);
    const versionBody = versioned.json as {
      bill: { version: number; amount_cents: number; paid_back_cents: number; net_cents: number };
    };
    assert.equal(versionBody.bill.version, 2);
    assert.equal(versionBody.bill.amount_cents, 300000);
    assert.equal(versionBody.bill.paid_back_cents, 160000);
    assert.equal(versionBody.bill.net_cents, 140000);
  });
});

test('month report totals are unchanged when paidBack is set', async () => {
  await withServer(async ({ origin, token, db }) => {
    await call(origin, '/agent/v1/bills', {
      method: 'POST',
      token,
      body: {
        bill_id: 'example-rent',
        label: 'Example Rent',
        category: 'living-rent',
        amount_cents: 300000,
        effective_from: '2026-10',
        group: 'bills',
        merchant_patterns: ['example landlord']
      }
    });
    insertImportBatch(db, sampleBatch());
    insertRawTransaction(db, sampleRaw());
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-flatmate-b',
        merchantRaw: 'Example Flatmate B',
        merchantKey: 'example flatmate b',
        bookedOn: '2026-10-06'
      })
    );
    saveDecision(db, {
      txId: 'tx-flatmate-a',
      verdict: { type: 'category', category: 'living-rent' },
      rememberMerchant: false,
      decidedAt: '2026-10-20T08:00:00.000Z',
      decidedBy: 'agent'
    });
    saveDecision(db, {
      txId: 'tx-flatmate-b',
      verdict: { type: 'category', category: 'living-rent' },
      rememberMerchant: false,
      decidedAt: '2026-10-20T08:00:00.000Z',
      decidedBy: 'agent'
    });
    insertMonth(db, { ym: '2026-10', kind: 'transactional', state: 'open', currentVersion: 0 });

    const before = await call(origin, '/agent/v1/report?from=2026-10&to=2026-10', { token });
    assert.equal(before.status, 200);
    const beforeBody = before.json as {
      months: Array<{ ym: string; total_cents?: number; categories?: Record<string, number> }>;
    };
    const beforeMonth = beforeBody.months.find((row) => row.ym === '2026-10');
    assert.equal(beforeMonth?.total_cents, 120000);
    assert.equal(beforeMonth?.categories?.['living-rent'], 120000);

    const versioned = await call(origin, '/agent/v1/bills/example-rent/versions', {
      method: 'POST',
      token,
      body: { effective_from: '2026-10', paid_back_cents: 180000 }
    });
    assert.equal(versioned.status, 200);

    const after = await call(origin, '/agent/v1/report?from=2026-10&to=2026-10', { token });
    assert.equal(after.status, 200);
    const afterBody = after.json as {
      months: Array<{ ym: string; total_cents?: number; categories?: Record<string, number> }>;
    };
    assert.deepEqual(afterBody, beforeBody);

    const listed = await call(origin, '/agent/v1/bills', { token });
    const listBody = listed.json as { totals: { bills_cents: number } };
    assert.equal(listBody.totals.bills_cents, 120000);
  });
});
