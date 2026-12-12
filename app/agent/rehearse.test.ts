import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { ackSnapshot, backupSnapshot } from './courier.js';
import { buildMirror, type ApiLedgerLine, type LedgerMirrorRow } from './mirror.js';
import { startServer } from '../http/server.js';
import { openStore, type Db } from '../store/connection.js';
import {
  getMonth,
  listDecisions,
  listRawTransactions,
  upsertBill,
  upsertCategory
} from '../store/index.js';

const TOKEN = 't'.repeat(32);
const MONTH = '2026-10';
const SPLITWISE_ME = 'Alex Example';
const COLUMNS = ['C', 'D', 'E', 'F', 'G'] as const;
const FAILING_FX = {
  async getRate() {
    return null;
  }
};

const RUNBOOK = readFileSync(
  fileURLToPath(new URL('../../../docs/agent-runbook.md', import.meta.url)),
  'utf8'
);

type TxCard = {
  kind: 'tx';
  tx: { id: string; merchant_raw: string };
  decision: { rev: number } | null;
};

type QueueCard = TxCard | { kind: 'fixed_flag' };

type LoopResult = {
  routes: string[];
  ledgerHash: string;
  mirrorHash: string;
  closeVersion: number;
  closeStatus: string;
  txCount: number;
  decisionCount: number;
  ledgerRows: LedgerMirrorRow[];
  expencesRow: number[];
  countedCents: number;
  snapshotSha: string;
};

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function driveFiles(): Record<string, string> {
  return {
    'cembra-synthetic.csv': [
      'Account number,Credit Card,Booking date,Merchant,Description,Type,Amount (CHF)',
      '1234567890,1111,05-10-2026,Example Landlord,Rent,Debit,1000.00'
    ].join('\n'),
    'swisscard-synthetic.csv': [
      'Transaction date,Description,Merchant,Card number,Currency,Amount,Debit/Credit,Status',
      '18.10.2026,Dinner,Dinner Example,5555,CHF,40.00,Debit,Posted'
    ].join('\n'),
    'neon-synthetic.csv': [
      '"Date";"Amount";"Original amount";"Original currency";"Exchange rate";"Description";"Subject";"Category"',
      '2026-10-12;-12.50;-12.50;CHF;1.00;Cafe Example;Coffee;Food'
    ].join('\n'),
    'revolut-synthetic.csv': [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'Card Payment,Current,2026-10-16 10:30:00,2026-10-16 10:30:05,Book Example,-18.00,0,CHF,COMPLETED,1000.00'
    ].join('\n'),
    'sbb-synthetic.txt': `+++ EasyRide purchase receipt – your journeys on 15.10.2026
Order number 100000000001

Payment method
Travelcard Example

Amount
CHF 7.40

Item

Example Day Pass
Total
CHF 7.40`,
    'splitwise-synthetic.csv': [
      'Date,Description,Category,Cost,Currency,Alex Example,Friend Example',
      '2026-10-18,Dinner Example,Food,30.00,CHF,-15.00,15.00'
    ].join('\n')
  };
}

function seedAppOwned(db: Db): void {
  upsertCategory(db, {
    id: 'coffee',
    group: 'Food',
    leaf: 'Coffee',
    tier: 'want',
    active: true,
    sheetColumn: 'C'
  });
  upsertCategory(db, {
    id: 'meals',
    group: 'Food',
    leaf: 'Meals',
    tier: 'want',
    active: true,
    sheetColumn: 'D'
  });
  upsertCategory(db, {
    id: 'shopping',
    group: 'Shopping',
    leaf: 'Shopping',
    tier: 'want',
    active: true,
    sheetColumn: 'E'
  });
  upsertCategory(db, {
    id: 'movement-sbb',
    group: 'Movement',
    leaf: 'SBB tickets',
    tier: 'need',
    active: true,
    sheetColumn: 'F'
  });
  upsertCategory(db, {
    id: 'living-rent',
    group: 'Living',
    leaf: 'Rent',
    tier: 'need',
    active: true,
    sheetColumn: 'G'
  });
  upsertBill(db, {
    billId: 'example-rent',
    effectiveFrom: '2026-10',
    amount: 100000,
    category: 'living-rent',
    label: 'Example Rent',
    merchantPatterns: ['example landlord']
  });
}

function categoryFor(merchant: string): string {
  const m = merchant.toLowerCase();
  if (m.includes('landlord')) return 'living-rent';
  if (m.includes('cafe') || m.includes('twint')) return 'coffee';
  if (m.includes('dinner')) return 'meals';
  if (m.includes('sbb')) return 'movement-sbb';
  return 'shopping';
}

function closeHttp(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
}

function routeMention(path: string): string {
  return path.split('?')[0]!.replace(/\d{4}-\d{2}/g, 'YYYY-MM');
}

async function agentCall(
  origin: string,
  token: string,
  routes: string[],
  path: string,
  opts: { method?: string; body?: unknown } = {}
): Promise<{ status: number; json: unknown; headers: Headers; text: string }> {
  routes.push(path);
  const headers = new Headers({ authorization: `Bearer ${token}`, connection: 'close' });
  let body: string | undefined;
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers.set('content-type', 'application/json');
  }
  const res = await fetch(`${origin}${path}`, { method: opts.method ?? 'GET', headers, body });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, headers: res.headers, text };
}

async function runLoop(
  origin: string,
  token: string,
  db: Db,
  driveDir: string,
  backupDir: string
): Promise<LoopResult> {
  const routes: string[] = [];
  const call = (path: string, opts?: { method?: string; body?: unknown }) =>
    agentCall(origin, token, routes, path, opts);

  const status = await call(`/agent/v1/status?month=${MONTH}`);
  assert.equal(status.status, 200);
  const monthState = (status.json as { state: string }).state;

  const preflight = await call(`/agent/v1/months/${MONTH}/preflight`);
  assert.equal(preflight.status, 200);

  for (const name of readdirSync(driveDir).sort()) {
    const text = readFileSync(join(driveDir, name), 'utf8');
    const file: Record<string, string> = {
      name,
      content_text: text,
      sha256: sha256(text)
    };
    if (name.startsWith('splitwise')) file.me = SPLITWISE_ME;
    const ingested = await call('/agent/v1/ingest', { method: 'POST', body: { files: [file] } });
    assert.equal(ingested.status, 200);
    const fileStatus = (ingested.json as { files: Array<{ status: string }> }).files[0]?.status;
    assert.ok(fileStatus === 'accepted' || fileStatus === 'duplicate_batch', fileStatus);
  }

  const beforeManual = await call(`/agent/v1/months/${MONTH}/queue`);
  assert.equal(beforeManual.status, 200);
  const beforeCards = (beforeManual.json as { cards: QueueCard[] }).cards;
  const hasTwint = beforeCards.some(
    (card) => card.kind === 'tx' && card.tx.merchant_raw.toLowerCase().includes('twint')
  );
  if (!hasTwint && monthState !== 'closed') {
    const manual = await call('/agent/v1/manual-entries', {
      method: 'POST',
      body: {
        booked_on: '2026-10-20',
        merchant_raw: 'Twint Cafe Example',
        amount_cents: 850,
        currency: 'CHF',
        source: 'twint'
      }
    });
    assert.equal(manual.status, 200);
    assert.ok(
      Number.isInteger(
        (manual.json as { transaction: { chf: { amount_cents: number } } }).transaction.chf.amount_cents
      )
    );
  }

  const queue = await call(`/agent/v1/months/${MONTH}/queue`);
  assert.equal(queue.status, 200);
  const cards = (queue.json as { cards: QueueCard[] }).cards;
  assert.ok(!cards.some((card) => card.kind === 'fixed_flag'));
  if (monthState !== 'closed') {
    const items = cards
      .filter((card): card is TxCard => card.kind === 'tx')
      .map((card) => ({
        tx_id: card.tx.id,
        expected_rev: card.decision?.rev ?? 0,
        verdict: { type: 'category' as const, category: categoryFor(card.tx.merchant_raw) }
      }));
    const decided = await call('/agent/v1/decisions', { method: 'POST', body: { items } });
    assert.equal(decided.status, 200);
    const again = await call('/agent/v1/decisions', { method: 'POST', body: { items } });
    assert.equal(again.status, 200);
  }

  const ready = await call(`/agent/v1/months/${MONTH}/preflight`);
  assert.equal(ready.status, 200);
  assert.deepEqual((ready.json as { blockers: unknown[] }).blockers, []);

  const closed = await call(`/agent/v1/months/${MONTH}/close`, { method: 'POST', body: {} });
  assert.equal(closed.status, 200);
  const closedBody = closed.json as { status: string; version: number; ledger_hash: string };

  const after = await call(`/agent/v1/status?month=${MONTH}`);
  assert.equal((after.json as { state: string }).state, 'closed');

  const ledger = await call(`/agent/v1/months/${MONTH}/ledger?format=json`);
  assert.equal(ledger.status, 200);
  const ledgerBody = ledger.json as {
    ledger_hash: string;
    lines: Array<{ amount_cents: number }>;
  };
  assert.equal(ledgerBody.ledger_hash, closedBody.ledger_hash);
  assert.ok(ledgerBody.lines.every((line) => Number.isInteger(line.amount_cents)));
  const countedCents = ledgerBody.lines.reduce((sum, line) => sum + line.amount_cents, 0);

  const mirror = await call(`/agent/v1/months/${MONTH}/mirror`);
  assert.equal(mirror.status, 200);
  const mirrorBody = mirror.json as {
    hash: string;
    ledger_rows: Record<string, ApiLedgerLine>;
    expences_row: Record<string, number>;
    unmapped: Array<{ category: string; amount_cents: number }>;
  };
  assert.equal(mirrorBody.hash, closedBody.ledger_hash);
  assert.deepEqual(mirrorBody.unmapped, []);
  const built = await buildMirror(mirrorBody, [...COLUMNS]);
  assert.equal(built.hash, mirrorBody.hash);
  const rowSum = built.ledger.reduce((sum, row) => sum + row[3], 0);
  const expSum = built.expences.reduce((sum, n) => sum + n, 0);
  assert.ok(built.ledger.every((row) => Number.isInteger(row[3])));
  assert.ok(built.expences.every((n) => Number.isInteger(n)));
  assert.equal(rowSum, countedCents);
  assert.equal(expSum, countedCents);

  const ack = await call(`/agent/v1/months/${MONTH}/mirror-ack`, {
    method: 'PUT',
    body: { version: closedBody.version, hash: built.hash }
  });
  assert.equal(ack.status, 200);
  const ackStatus = (ack.json as { status: string }).status;
  assert.ok(ackStatus === 'acked' || ackStatus === 'noop');

  mkdirSync(backupDir, { recursive: true });
  const snap = await backupSnapshot({
    origin,
    token,
    upload: async (file) => {
      writeFileSync(join(backupDir, `finances-${file.sha256.slice(0, 12)}.sqlite`), file.bytes);
      return `drive:synthetic-${file.sha256.slice(0, 12)}`;
    }
  });
  routes.push('/agent/v1/snapshot', '/agent/v1/snapshot/ack');
  const again = await ackSnapshot({ origin, token }, snap.sha256, 'drive:synthetic-other');
  routes.push('/agent/v1/snapshot/ack');
  assert.equal(again.status, 'noop');
  assert.equal(again.driveRef, snap.driveRef);

  return {
    routes,
    ledgerHash: closedBody.ledger_hash,
    mirrorHash: built.hash,
    closeVersion: closedBody.version,
    closeStatus: closedBody.status,
    txCount: listRawTransactions(db).length,
    decisionCount: listDecisions(db).length,
    ledgerRows: built.ledger,
    expencesRow: built.expences,
    countedCents,
    snapshotSha: snap.sha256
  };
}

test('rehearsal: synthetic Drive folder through ingest, review, close, mirror, snapshot', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'finances-rehearse-'));
  const driveDir = join(dataDir, 'drive');
  const backupDir = join(dataDir, 'drive-backup');
  mkdirSync(driveDir);
  for (const [name, text] of Object.entries(driveFiles())) {
    writeFileSync(join(driveDir, name), text, 'utf8');
  }

  const db = openStore(join(dataDir, 'finances.sqlite'));
  seedAppOwned(db);
  const server = await startServer({
    db,
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    fx: FAILING_FX,
    snapshotDir: join(dataDir, 'snapshots')
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('missing listen address');
    const origin = `http://127.0.0.1:${addr.port}`;

    const first = await runLoop(origin, TOKEN, db, driveDir, backupDir);
    assert.equal(first.closeStatus, 'closed');
    assert.equal(first.closeVersion, 1);
    assert.equal(first.mirrorHash, first.ledgerHash);
    assert.ok(first.txCount > 0);
    assert.equal(first.decisionCount, first.txCount);
    assert.equal(first.countedCents, 110140);
    assert.equal(getMonth(db, MONTH)?.state, 'closed');

    const second = await runLoop(origin, TOKEN, db, driveDir, backupDir);
    assert.equal(second.closeStatus, 'already_closed');
    assert.equal(second.closeVersion, first.closeVersion);
    assert.equal(second.ledgerHash, first.ledgerHash);
    assert.equal(second.mirrorHash, first.mirrorHash);
    assert.equal(second.txCount, first.txCount);
    assert.equal(second.decisionCount, first.decisionCount);
    assert.deepEqual(second.ledgerRows, first.ledgerRows);
    assert.deepEqual(second.expencesRow, first.expencesRow);
    assert.equal(second.countedCents, first.countedCents);
    assert.equal(getMonth(db, MONTH)?.state, 'closed');
    assert.equal(getMonth(db, MONTH)?.currentVersion, 1);

    const closedWrite = await agentCall(origin, TOKEN, [], '/agent/v1/manual-entries', {
      method: 'POST',
      body: {
        booked_on: '2026-10-21',
        merchant_raw: 'Closed Example',
        amount_cents: 100,
        currency: 'CHF'
      }
    });
    assert.equal(closedWrite.status, 200);
    const closedBody = closedWrite.json as { transaction: { booked_on: string } };
    assert.equal(closedBody.transaction.booked_on, '2026-10-21');
    assert.equal(getMonth(db, MONTH)?.state, 'closed');

    const used = [...new Set([...first.routes, ...second.routes].map(routeMention))];
    for (const route of used) {
      assert.ok(RUNBOOK.includes(route), `runbook missing ${route}`);
    }
  } finally {
    await closeHttp(server);
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
