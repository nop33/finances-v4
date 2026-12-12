import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildLedger, ledgerHash } from '../domain/index.js';
import { openStore, type Db } from '../store/connection.js';
import {
  getDecision,
  getMirrorAck,
  insertImportBatch,
  insertRawTransaction,
  listRawTransactions,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { resolveStoredMonth } from '../services/resolve.js';
import { buildInfo } from './build.js';
import {
  APP_VERSION,
  SCHEMA_VERSION,
  createFinancesServer,
  requireAgentToken,
  startServer
} from './server.js';
import { mapError } from './errors.js';
import { SchemaError } from './schemas.js';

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

function seedCategory(db: Db, id: string, leaf: string, sheetColumn: string | null = null): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, 'Food', ?, 'want', 1, ?)`
  ).run(id, leaf, sheetColumn);
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-1',
    sha256: 'b'.repeat(64),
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

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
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
    batchId: 'batch-1',
    enteredBy: 'import',
    ...over
  };
}

function seedCloseable(db: Db): void {
  insertImportBatch(db, sampleBatch());
  seedCategory(db, 'coffee', 'Coffee', 'C');
  seedCategory(db, 'snacks', 'Snacks', 'D');
  insertRawTransaction(db, sampleRaw());
}

function closeHttp(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
}

async function withServer(
  fn: (ctx: { db: Db; origin: string; token: string; server: Server }) => Promise<void>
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
    await fn({ db, origin: `http://127.0.0.1:${addr.port}`, token: TOKEN, server });
  } finally {
    await closeHttp(server);
    db.close();
  }
}

type Envelope = { error: { code: string; message: string; details?: unknown } };

async function call(
  origin: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; raw?: string } = {}
): Promise<{ status: number; headers: Headers; text: string; json: unknown }> {
  const headers = new Headers({ connection: 'close' });
  if (opts.token) headers.set('authorization', `Bearer ${opts.token}`);
  let body: string | undefined;
  if (opts.raw !== undefined) {
    body = opts.raw;
    headers.set('content-type', 'application/json');
  } else if (opts.body !== undefined) {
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
  return { status: res.status, headers: res.headers, text, json };
}

function envelopeOf(json: unknown): Envelope['error'] {
  assert.ok(json && typeof json === 'object' && 'error' in json);
  const error = (json as Envelope).error;
  assert.equal(typeof error.code, 'string');
  assert.equal(typeof error.message, 'string');
  return error;
}

test('one listener: source has a single createServer and listen; bind is 127.0.0.1', async () => {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const src = readdirSync(dir)
    .filter((name) => name.endsWith('.js') && !name.endsWith('.test.js'))
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .join('\n');
  assert.equal([...src.matchAll(/createServer\(/g)].length, 1);
  assert.equal([...src.matchAll(/\.listen\(/g)].length, 1);
  await withServer(async ({ origin, server }) => {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    assert.equal(addr.address, '127.0.0.1');
    assert.ok(addr.port > 0);
    const health = await call(origin, '/healthz');
    assert.equal(health.status, 200);
  });
});

test('refuses to start if AGENT_TOKEN is missing or shorter than 32 characters', () => {
  const db = openStore();
  try {
    assert.throws(() => requireAgentToken(undefined), /AGENT_TOKEN/);
    assert.throws(() => requireAgentToken('x'.repeat(31)), /AGENT_TOKEN/);
    assert.equal(requireAgentToken(TOKEN), TOKEN);
    assert.throws(() =>
      createFinancesServer({
        db,
        token: 'short',
        host: '127.0.0.1',
        port: 0,
        fx: FAILING_FX
      })
    );
  } finally {
    db.close();
  }
});

test('agent routes without a token or with a wrong token are 401; healthz and UI do not need one', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);
    const missing = await call(origin, '/agent/v1/status?month=2024-10');
    assert.equal(missing.status, 401);
    assert.equal(envelopeOf(missing.json).code, 'unauthorized');

    const wrong = await call(origin, '/agent/v1/status?month=2024-10', { token: 'w'.repeat(32) });
    assert.equal(wrong.status, 401);
    assert.equal(envelopeOf(wrong.json).code, 'unauthorized');

    const ok = await call(origin, '/agent/v1/status?month=2024-10', { token });
    assert.equal(ok.status, 200);

    const health = await call(origin, '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true });

    const version = await call(origin, '/version');
    assert.equal(version.status, 200);
    assert.deepEqual(version.json, buildInfo());
    assert.equal(typeof (version.json as { git_sha: string }).git_sha, 'string');
    assert.equal(typeof (version.json as { build_date: string }).build_date, 'string');

    const months = await call(origin, '/ui/v1/months');
    assert.equal(months.status, 200);
    const body = months.json as { months: Array<{ ym: string }> };
    assert.ok(body.months.some((row) => row.ym === '2024-10'));
  });
});

test('UI paths do not serve ingest or close', async () => {
  await withServer(async ({ origin }) => {
    const ingest = await call(origin, '/ui/v1/ingest', { method: 'POST', body: { files: [] } });
    assert.equal(ingest.status, 404);
    assert.equal(envelopeOf(ingest.json).code, 'not_found');

    const closeUi = await call(origin, '/ui/v1/months/2024-10/close', { method: 'POST', body: {} });
    assert.equal(closeUi.status, 404);
    assert.equal(envelopeOf(closeUi.json).code, 'not_found');
  });
});

test('ingest happy path returns the service report; same bytes are duplicate_batch', async () => {
  await withServer(async ({ origin, token, db }) => {
    const text = neon([['2024-10-15', '-12.50', 'Cafe Example']]);
    const digest = sha256(text);
    const first = await call(origin, '/agent/v1/ingest', {
      method: 'POST',
      token,
      body: { files: [{ name: 'neon-synthetic.csv', content_text: text, sha256: digest }] }
    });
    assert.equal(first.status, 200);
    const firstBody = first.json as { files: Array<Record<string, unknown>> };
    assert.equal(firstBody.files[0]?.status, 'accepted');
    assert.equal(firstBody.files[0]?.new, 1);
    assert.equal(firstBody.files[0]?.rejected_closed_month, 0);
    assert.equal(firstBody.files[0]?.sha256, digest);
    assert.equal(listRawTransactions(db).length, 1);
    assert.ok(Number.isInteger(listRawTransactions(db)[0]?.chf.amount));

    const second = await call(origin, '/agent/v1/ingest', {
      method: 'POST',
      token,
      body: { files: [{ name: 'neon-synthetic.csv', content_text: text, sha256: digest }] }
    });
    assert.equal(second.status, 200);
    const secondBody = second.json as { files: Array<Record<string, unknown>> };
    assert.equal(secondBody.files[0]?.status, 'duplicate_batch');
    assert.equal(listRawTransactions(db).length, 1);
  });
});

test('ingest sha256 mismatch is 400; bad json and unknown fields are 400 with details', async () => {
  await withServer(async ({ origin, token }) => {
    const text = neon([['2024-10-15', '-4.00', 'Cafe Example']]);
    const mismatch = await call(origin, '/agent/v1/ingest', {
      method: 'POST',
      token,
      body: { files: [{ name: 'neon-synthetic.csv', content_text: text, sha256: 'a'.repeat(64) }] }
    });
    assert.equal(mismatch.status, 400);
    assert.equal(envelopeOf(mismatch.json).code, 'sha256_mismatch');

    const bad = await call(origin, '/agent/v1/manual-entries', {
      method: 'POST',
      token,
      raw: '{not json'
    });
    assert.equal(bad.status, 400);
    assert.equal(envelopeOf(bad.json).code, 'invalid_json');

    const extra = await call(origin, '/agent/v1/manual-entries', {
      method: 'POST',
      token,
      body: {
        booked_on: '2024-10-20',
        merchant_raw: 'Shop Example',
        amount_cents: 400,
        extra: true
      }
    });
    assert.equal(extra.status, 400);
    const err = envelopeOf(extra.json);
    assert.equal(err.code, 'invalid_body');
    assert.ok(err.details && typeof err.details === 'object');
    const issues = (err.details as { issues: string[] }).issues;
    assert.ok(issues.some((issue) => issue.includes('extra')));

    const notInt = await call(origin, '/agent/v1/manual-entries', {
      method: 'POST',
      token,
      body: { booked_on: '2024-10-20', merchant_raw: 'Shop Example', amount_cents: 12.5 }
    });
    assert.equal(notInt.status, 400);
    assert.equal(envelopeOf(notInt.json).code, 'invalid_body');

    const zero = await call(origin, '/agent/v1/manual-entries', {
      method: 'POST',
      token,
      body: { booked_on: '2024-10-20', item: 'Coffee', amount_cents: 0 }
    });
    assert.equal(zero.status, 400);
    assert.equal(envelopeOf(zero.json).code, 'invalid_body');

    const missingLabel = await call(origin, '/agent/v1/manual-entries', {
      method: 'POST',
      token,
      body: { booked_on: '2024-10-20', amount_cents: 400 }
    });
    assert.equal(missingLabel.status, 400);
    assert.equal(envelopeOf(missingLabel.json).code, 'invalid_body');
  });
});

test('close happy path, already_closed, blockers 409, and writes still succeed when closed', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);
    const decided = await call(origin, '/agent/v1/decisions', {
      method: 'POST',
      token,
      body: {
        items: [
          {
            tx_id: 'tx-cafe',
            expected_rev: 0,
            verdict: { type: 'category', category: 'coffee' }
          }
        ]
      }
    });
    assert.equal(decided.status, 200);
    const decisionBody = decided.json as { decisions: Array<{ decided_by: string; rev: number }> };
    assert.equal(decisionBody.decisions[0]?.decided_by, 'agent');
    assert.equal(getDecision(db, 'tx-cafe')?.decidedBy, 'agent');

    const closed = await call(origin, '/agent/v1/months/2024-10/close', { method: 'POST', token, body: {} });
    assert.equal(closed.status, 200);
    const closedBody = closed.json as { status: string; version: number; ledger_hash: string };
    assert.equal(closedBody.status, 'closed');
    assert.equal(closedBody.version, 1);
    const expectedHash = await ledgerHash({ lines: buildLedger(resolveStoredMonth(db, '2024-10')) });
    assert.equal(closedBody.ledger_hash, expectedHash);

    const again = await call(origin, '/agent/v1/months/2024-10/close', { method: 'POST', token, body: {} });
    assert.equal(again.status, 200);
    const againBody = again.json as { status: string; version: number; ledger_hash: string };
    assert.equal(againBody.status, 'already_closed');
    assert.equal(againBody.version, 1);
    assert.equal(againBody.ledger_hash, expectedHash);

    const decideClosed = await call(origin, '/agent/v1/decisions', {
      method: 'POST',
      token,
      body: {
        items: [
          {
            tx_id: 'tx-cafe',
            expected_rev: decisionBody.decisions[0]?.rev ?? 0,
            verdict: { type: 'category', category: 'snacks' }
          }
        ]
      }
    });
    assert.equal(decideClosed.status, 200);
    const decideClosedBody = decideClosed.json as {
      decisions: Array<{ verdict: { type: string; category?: string } }>;
    };
    assert.equal(decideClosedBody.decisions[0]?.verdict.type, 'category');
    assert.equal(decideClosedBody.decisions[0]?.verdict.category, 'snacks');

    const manualClosed = await call(origin, '/agent/v1/manual-entries', {
      method: 'POST',
      token,
      body: { booked_on: '2024-10-21', merchant_raw: 'Shop Example', amount_cents: 400 }
    });
    assert.equal(manualClosed.status, 200);
    const manualClosedBody = manualClosed.json as { transaction: { id: string; booked_on: string } };
    assert.equal(manualClosedBody.transaction.booked_on, '2024-10-21');
  });
});

test('close with blockers is 409 and lists them; empty reopen reason is 400', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);
    const blocked = await call(origin, '/agent/v1/months/2024-10/close', { method: 'POST', token, body: {} });
    assert.equal(blocked.status, 409);
    const err = envelopeOf(blocked.json);
    assert.equal(err.code, 'blocked');
    const details = err.details as { blockers: Array<{ kind: string; tx_id?: string }> };
    assert.ok(details.blockers.some((row) => row.kind === 'undecided' && row.tx_id === 'tx-cafe'));

    const empty = await call(origin, '/agent/v1/months/2024-10/reopen', {
      method: 'POST',
      token,
      body: { reason: '' }
    });
    assert.equal(empty.status, 400);
    assert.equal(envelopeOf(empty.json).code, 'empty_reason');
  });
});

test('GET ledger includes a stable ledger_hash of { lines }; money is integer cents', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);
    await call(origin, '/agent/v1/decisions', {
      method: 'POST',
      token,
      body: {
        items: [
          {
            tx_id: 'tx-cafe',
            expected_rev: 0,
            verdict: { type: 'category', category: 'coffee' }
          }
        ]
      }
    });
    const json = await call(origin, '/agent/v1/months/2024-10/ledger?format=json', { token });
    assert.equal(json.status, 200);
    const body = json.json as {
      ledger_hash: string;
      lines: Array<{ amount_cents: number; currency: string; line_id: string }>;
    };
    const lines = buildLedger(resolveStoredMonth(db, '2024-10'));
    assert.equal(body.ledger_hash, await ledgerHash({ lines }));
    assert.equal(body.lines.length, 1);
    assert.equal(body.lines[0]?.amount_cents, 1250);
    assert.equal(body.lines[0]?.currency, 'CHF');
    assert.ok(Number.isInteger(body.lines[0]?.amount_cents));

    const csv = await call(origin, '/agent/v1/months/2024-10/ledger?format=csv', { token });
    assert.equal(csv.status, 200);
    assert.equal(csv.headers.get('ledger-hash'), body.ledger_hash);
    assert.match(csv.text, /amount_cents/);
    assert.match(csv.text, /1250/);
  });
});

test('GET mirror keys ledger rows by lineId; PUT mirror-ack twice with the same body is a no-op', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);
    await call(origin, '/agent/v1/decisions', {
      method: 'POST',
      token,
      body: {
        items: [
          {
            tx_id: 'tx-cafe',
            expected_rev: 0,
            verdict: { type: 'category', category: 'coffee' }
          }
        ]
      }
    });
    const closed = await call(origin, '/agent/v1/months/2024-10/close', { method: 'POST', token, body: {} });
    const closedBody = closed.json as { version: number; ledger_hash: string };

    const mirror = await call(origin, '/agent/v1/months/2024-10/mirror', { token });
    assert.equal(mirror.status, 200);
    const mirrorBody = mirror.json as {
      hash: string;
      ledger_rows: Record<string, { line_id: string; amount_cents: number }>;
      expences_row: Record<string, number>;
      unmapped: unknown[];
    };
    assert.equal(mirrorBody.hash, closedBody.ledger_hash);
    assert.equal(mirrorBody.ledger_rows['tx-cafe:0']?.line_id, 'tx-cafe:0');
    assert.equal(mirrorBody.ledger_rows['tx-cafe:0']?.amount_cents, 1250);
    assert.equal(mirrorBody.expences_row.C, 1250);
    assert.equal(mirrorBody.expences_row.D, 0);
    assert.deepEqual(mirrorBody.unmapped, []);

    const ackBody = { version: closedBody.version, hash: closedBody.ledger_hash };
    const first = await call(origin, '/agent/v1/months/2024-10/mirror-ack', {
      method: 'PUT',
      token,
      body: ackBody
    });
    assert.equal(first.status, 200);
    assert.equal((first.json as { status: string }).status, 'acked');
    const stored = getMirrorAck(db, '2024-10');
    assert.equal(stored?.hash, closedBody.ledger_hash);

    const second = await call(origin, '/agent/v1/months/2024-10/mirror-ack', {
      method: 'PUT',
      token,
      body: ackBody
    });
    assert.equal(second.status, 200);
    assert.equal((second.json as { status: string }).status, 'noop');
    assert.deepEqual(getMirrorAck(db, '2024-10'), stored);
  });
});

test('UI queue, months, categories, even split, undo, acks, and manual entries wrap review services', async () => {
  await withServer(async ({ origin, db }) => {
    seedCloseable(db);
    db.prepare(
      `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
       VALUES ('living-rent', 'Living', 'Rent', 'need', 1, NULL)`
    ).run();
    const cats = await call(origin, '/ui/v1/categories');
    assert.equal(cats.status, 200);
    const catBody = cats.json as { categories: Array<{ id: string; leaf: string }> };
    assert.ok(catBody.categories.some((row) => row.id === 'coffee' && row.leaf === 'Coffee'));

    const queue = await call(origin, '/ui/v1/months/2024-10/queue');
    assert.equal(queue.status, 200);
    const cards = (queue.json as { cards: Array<{ kind: string; tx?: { id: string }; explanation?: string }> }).cards;
    assert.equal(cards[0]?.kind, 'tx');
    assert.equal(cards[0]?.tx?.id, 'tx-cafe');
    assert.equal(typeof cards[0]?.explanation, 'string');

    const open = await call(origin, '/ui/v1/months/2024-10/queue?mode=open');
    assert.equal((open.json as { cards: unknown[] }).cards.length, 1);

    const gone = await call(origin, '/ui/v1/months/2024-10/progress');
    assert.equal(gone.status, 404);

    const beforeMonths = await call(origin, '/ui/v1/months');
    const beforeRow = (beforeMonths.json as { months: Array<{ ym: string; decided: number; total: number; needs_attention: number }> }).months.find(
      (row) => row.ym === '2024-10'
    );
    assert.deepEqual(
      { decided: beforeRow?.decided, total: beforeRow?.total, needs_attention: beforeRow?.needs_attention },
      { decided: 0, total: 1, needs_attention: 1 }
    );

    const decided = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-cafe',
        expected_rev: 0,
        verdict: { type: 'split', even: { a: 'coffee', b: 'snacks' } }
      }
    });
    assert.equal(decided.status, 200);
    const decision = (decided.json as { decision: { decided_by: string; verdict: { type: string; parts: Array<{ amount_cents: number }> } } }).decision;
    assert.equal(decision.decided_by, 'ui');
    assert.equal(decision.verdict.type, 'split');
    assert.equal(
      decision.verdict.parts.reduce((sum, part) => sum + part.amount_cents, 0),
      1250
    );
    assert.ok(decision.verdict.parts.every((part) => Number.isInteger(part.amount_cents)));
    assert.equal(getDecision(db, 'tx-cafe')?.decidedBy, 'ui');

    const afterMonths = await call(origin, '/ui/v1/months');
    const afterRow = (afterMonths.json as { months: Array<{ ym: string; decided: number; total: number; needs_attention: number }> }).months.find(
      (row) => row.ym === '2024-10'
    );
    assert.equal(afterRow?.decided, 1);
    assert.equal(afterRow?.total, 1);
    assert.equal(afterRow?.needs_attention, 0);

    const undone = await call(origin, '/ui/v1/decisions/tx-cafe/undo', {
      method: 'POST',
      body: { expected_rev: 0 }
    });
    assert.equal(undone.status, 200);
    assert.equal(getDecision(db, 'tx-cafe'), undefined);

    const firstManual = await call(origin, '/ui/v1/manual-entries', {
      method: 'POST',
      body: { booked_on: '2024-10-21', merchant_raw: 'Shop Example', amount_cents: 400 }
    });
    const secondManual = await call(origin, '/ui/v1/manual-entries', {
      method: 'POST',
      body: { booked_on: '2024-10-21', merchant_raw: 'Shop Example', amount_cents: 400 }
    });
    assert.equal(firstManual.status, 200);
    assert.equal(secondManual.status, 200);
    const id1 = (firstManual.json as { transaction: { id: string; original: { amount_cents: number; currency: string } } }).transaction;
    const id2 = (secondManual.json as { transaction: { id: string } }).transaction;
    assert.notEqual(id1.id, id2.id);
    assert.equal(id1.original.amount_cents, 400);
    assert.equal(id1.original.currency, 'CHF');

    const ack = await call(origin, '/ui/v1/acks', {
      method: 'POST',
      body: { month: '2024-10', bill_id: 'example-rent', kind: 'missing' }
    });
    assert.equal(ack.status, 200);
  });
});

test('status reports schema version, month state, and counts without invented snapshot fields', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);
    const open = await call(origin, '/agent/v1/status?month=2024-10', { token });
    assert.equal(open.status, 200);
    const openBody = open.json as {
      app_version: string;
      schema_version: number;
      state: string;
      counts: { cards: number; decided: number; undecided: number; needs_attention: number; blockers: number };
      last_close: unknown;
    };
    assert.equal(openBody.app_version, APP_VERSION);
    assert.equal(openBody.schema_version, SCHEMA_VERSION);
    assert.equal(SCHEMA_VERSION, 15);
    assert.equal(openBody.state, 'open');
    assert.equal(openBody.counts.cards, 1);
    assert.equal(openBody.counts.undecided, 1);
    assert.equal(openBody.counts.needs_attention, 1);
    assert.ok(openBody.counts.blockers >= 1);
    assert.equal(openBody.last_close, null);
    assert.ok(!('snapshot' in openBody));
    assert.ok(!('mirror' in openBody));
    assert.ok(!('feeds' in openBody));
  });
});

test('mapError keeps the JSON envelope shape for schema failures', () => {
  const mapped = mapError(new SchemaError(['body.extra is not allowed']));
  assert.equal(mapped.status, 400);
  assert.equal(mapped.body.error.code, 'invalid_body');
  assert.deepEqual(mapped.body.error.details, { issues: ['body.extra is not allowed'] });
});

test('GET /agent/v1/months/:ym/queue requires a token and lists cards', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);
    const missing = await call(origin, '/agent/v1/months/2024-10/queue');
    assert.equal(missing.status, 401);
    const ok = await call(origin, '/agent/v1/months/2024-10/queue', { token });
    assert.equal(ok.status, 200);
    const cards = (ok.json as { cards: Array<{ kind: string; tx?: { id: string } }> }).cards;
    assert.equal(cards[0]?.kind, 'tx');
    assert.equal(cards[0]?.tx?.id, 'tx-cafe');
  });
});

test('ingest Splitwise needs me and is duplicate_batch on the same bytes', async () => {
  await withServer(async ({ origin, token, db }) => {
    const text =
      'Date,Description,Category,Cost,Currency,Alex Example,Friend Example\n' +
      '2024-10-15,Dinner Example,Food,40.00,CHF,-20.00,20.00';
    const digest = sha256(text);
    const body = {
      files: [
        { name: 'splitwise-synthetic.csv', content_text: text, sha256: digest, me: 'Alex Example' }
      ]
    };
    const missingMe = await call(origin, '/agent/v1/ingest', {
      method: 'POST',
      token,
      body: {
        files: [{ name: 'splitwise-synthetic.csv', content_text: text, sha256: digest }]
      }
    });
    assert.equal(missingMe.status, 200);
    assert.equal(
      (missingMe.json as { files: Array<{ status: string }> }).files[0]?.status,
      'rejected'
    );

    const first = await call(origin, '/agent/v1/ingest', { method: 'POST', token, body });
    assert.equal(first.status, 200);
    assert.equal((first.json as { files: Array<{ status: string }> }).files[0]?.status, 'accepted');
    assert.equal(listRawTransactions(db)[0]?.source, 'splitwise');
    const second = await call(origin, '/agent/v1/ingest', { method: 'POST', token, body });
    assert.equal(
      (second.json as { files: Array<{ status: string }> }).files[0]?.status,
      'duplicate_batch'
    );
    assert.equal(listRawTransactions(db).length, 1);
  });
});

test('PATCH /agent/v1/categories/tiers updates tiers atomically, rejects invalid values, and requires auth', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);

    const missingAuth = await call(origin, '/agent/v1/categories/tiers', {
      method: 'PATCH',
      body: { tiers: { coffee: 'need' } }
    });
    assert.equal(missingAuth.status, 401);
    assert.equal(envelopeOf(missingAuth.json).code, 'unauthorized');

    const updated = await call(origin, '/agent/v1/categories/tiers', {
      method: 'PATCH',
      token,
      body: { tiers: { coffee: 'need', snacks: 'gifting' } }
    });
    assert.equal(updated.status, 200);
    const body = updated.json as {
      updated: number;
      categories: Array<{ id: string; tier: string }>;
    };
    assert.equal(body.updated, 2);
    assert.equal(body.categories.find((row) => row.id === 'coffee')?.tier, 'need');
    assert.equal(body.categories.find((row) => row.id === 'snacks')?.tier, 'gifting');

    const invalid = await call(origin, '/agent/v1/categories/tiers', {
      method: 'PATCH',
      token,
      body: { tiers: { coffee: 'luxury' } }
    });
    assert.equal(invalid.status, 400);
    assert.equal(envelopeOf(invalid.json).code, 'invalid_body');

    const empty = await call(origin, '/agent/v1/categories/tiers', {
      method: 'PATCH',
      token,
      body: { tiers: {} }
    });
    assert.equal(empty.status, 400);
    assert.equal(envelopeOf(empty.json).code, 'invalid_body');

    const unknown = await call(origin, '/agent/v1/categories/tiers', {
      method: 'PATCH',
      token,
      body: { tiers: { coffee: 'savings', 'missing-leaf': 'need' } }
    });
    assert.equal(unknown.status, 404);
    assert.equal(envelopeOf(unknown.json).code, 'not_found');
    const listed = await call(origin, '/agent/v1/categories', { token });
    const cats = (listed.json as { categories: Array<{ id: string; tier: string }> }).categories;
    assert.equal(cats.find((row) => row.id === 'coffee')?.tier, 'need');
    assert.equal(cats.find((row) => row.id === 'snacks')?.tier, 'gifting');
  });
});

test('POST /agent/v1/categories creates a leaf, rejects duplicates, and appends a sheet column', async () => {
  await withServer(async ({ origin, token, db }) => {
    seedCloseable(db);
    const missing = await call(origin, '/agent/v1/categories', {
      method: 'POST',
      body: { group: 'Food', leaf: 'Matcha' }
    });
    assert.equal(missing.status, 401);

    const created = await call(origin, '/agent/v1/categories', {
      method: 'POST',
      token,
      body: { group: 'Food', leaf: 'Matcha' }
    });
    assert.equal(created.status, 200);
    const cat = (created.json as {
      category: {
        id: string;
        group: string;
        leaf: string;
        tier: string;
        sheet_column: string;
        user_created: boolean;
      };
    }).category;
    assert.equal(cat.id, 'Food/Matcha');
    assert.equal(cat.group, 'Food');
    assert.equal(cat.leaf, 'Matcha');
    assert.equal(cat.tier, 'want');
    assert.equal(cat.sheet_column, 'E');
    assert.equal(cat.user_created, true);

    const dup = await call(origin, '/agent/v1/categories', {
      method: 'POST',
      token,
      body: { group: 'Food', leaf: 'matcha' }
    });
    assert.equal(dup.status, 409);
    assert.equal(envelopeOf(dup.json).code, 'conflict');

    const empty = await call(origin, '/agent/v1/categories', {
      method: 'POST',
      token,
      body: { group: 'Food', leaf: '  ' }
    });
    assert.equal(empty.status, 400);

    await call(origin, '/agent/v1/decisions', {
      method: 'POST',
      token,
      body: {
        items: [
          {
            tx_id: 'tx-cafe',
            expected_rev: 0,
            verdict: { type: 'category', category: 'Food/Matcha' }
          }
        ]
      }
    });
    await call(origin, '/agent/v1/months/2024-10/close', { method: 'POST', token, body: {} });
    const mirror = await call(origin, '/agent/v1/months/2024-10/mirror', { token });
    assert.equal(mirror.status, 200);
    const row = (mirror.json as { expences_row: Record<string, number>; unmapped: unknown[] }).expences_row;
    assert.equal(row.C, 0);
    assert.equal(row.D, 0);
    assert.equal(row.E, 1250);
    assert.deepEqual(Object.keys(row).sort(), ['C', 'D', 'E']);
    assert.deepEqual((mirror.json as { unmapped: unknown[] }).unmapped, []);
  });
});
