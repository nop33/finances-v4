import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SQLITE_MAGIC } from '../snapshot/backup.js';
import { openStore, type Db } from '../store/connection.js';
import {
  getSnapshotAck,
  insertImportBatch,
  insertRawTransaction,
  listSnapshotLogs,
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

function seedCategory(db: Db, id: string, leaf: string): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, 'Food', ?, 'want', 1, NULL)`
  ).run(id, leaf);
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-http-snap',
    sha256: 'a'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2024-10-15T12:00:00.000Z',
    minDate: '2024-10-12',
    maxDate: '2024-10-12',
    rowCount: 1,
    parseReport: '{"rows":1}'
  };
}

function sampleRaw(): RawTransaction {
  return {
    id: 'tx-cafe',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2024-10-12',
    merchantRaw: 'Cafe Example',
    merchantKey: 'cafe example',
    merchantKeyVersion: 1,
    original: { amount: 1250, currency: 'CHF' },
    chf: { amount: 1250, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-http-snap',
    enteredBy: 'import'
  };
}

function closeHttp(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
}

async function withServer(
  fn: (ctx: { db: Db; origin: string; token: string; dir: string }) => Promise<void>
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'finances-http-snap-'));
  const db = openStore();
  const server = await startServer({
    db,
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    fx: FAILING_FX,
    snapshotDir: dir
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('missing listen address');
    await fn({ db, origin: `http://127.0.0.1:${addr.port}`, token: TOKEN, dir });
  } finally {
    await closeHttp(server);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('GET /agent/v1/snapshot requires the bearer token and returns a plain sqlite file', async () => {
  await withServer(async ({ origin, token, db }) => {
    insertImportBatch(db, sampleBatch());
    seedCategory(db, 'coffee', 'Coffee');
    insertRawTransaction(db, sampleRaw());

    const missing = await fetch(`${origin}/agent/v1/snapshot`, { headers: { connection: 'close' } });
    assert.equal(missing.status, 401);
    const missingBody = (await missing.json()) as { error: { code: string } };
    assert.equal(missingBody.error.code, 'unauthorized');

    const wrong = await fetch(`${origin}/agent/v1/snapshot`, {
      headers: { authorization: `Bearer ${'w'.repeat(32)}`, connection: 'close' }
    });
    assert.equal(wrong.status, 401);

    const res = await fetch(`${origin}/agent/v1/snapshot`, {
      headers: { authorization: `Bearer ${token}`, connection: 'close' }
    });
    assert.equal(res.status, 200);
    const bytes = Buffer.from(await res.arrayBuffer());
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(res.headers.get('x-snapshot-sha256'), digest);
    assert.equal(res.headers.get('content-type'), 'application/vnd.sqlite3');
    assert.ok(bytes.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC));
    assert.match(bytes.toString('utf8'), /Cafe Example/);
    const logs = listSnapshotLogs(db);
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.kind, 'agent');
    assert.equal(logs[0]?.sha256, digest);
  });
});

test('PUT /agent/v1/snapshot/ack is idempotent on the same sha and uses a synthetic drive_ref', async () => {
  await withServer(async ({ origin, token, db }) => {
    const snap = await fetch(`${origin}/agent/v1/snapshot`, {
      headers: { authorization: `Bearer ${token}`, connection: 'close' }
    });
    const sha256 = snap.headers.get('x-snapshot-sha256');
    assert.ok(sha256);
    const body = { sha256, drive_ref: 'drive:synthetic-fixture-abc' };

    const first = await fetch(`${origin}/agent/v1/snapshot/ack`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        connection: 'close'
      },
      body: JSON.stringify(body)
    });
    assert.equal(first.status, 200);
    const firstJson = (await first.json()) as { status: string; sha256: string; drive_ref: string };
    assert.equal(firstJson.status, 'acked');
    assert.equal(firstJson.sha256, sha256);
    assert.equal(firstJson.drive_ref, 'drive:synthetic-fixture-abc');
    const stored = getSnapshotAck(db, sha256);
    assert.equal(stored?.driveRef, 'drive:synthetic-fixture-abc');

    const second = await fetch(`${origin}/agent/v1/snapshot/ack`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        connection: 'close'
      },
      body: JSON.stringify({ ...body, drive_ref: 'drive:synthetic-other' })
    });
    assert.equal(second.status, 200);
    const secondJson = (await second.json()) as { status: string; drive_ref: string };
    assert.equal(secondJson.status, 'noop');
    assert.equal(secondJson.drive_ref, 'drive:synthetic-fixture-abc');
    assert.deepEqual(getSnapshotAck(db, sha256), stored);

    const unauth = await fetch(`${origin}/agent/v1/snapshot/ack`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify(body)
    });
    assert.equal(unauth.status, 401);
  });
});
