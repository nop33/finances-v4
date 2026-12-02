import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { combinedReport, putAggregate } from '../services/aggregate.js';
import { openStore, type Db } from '../store/connection.js';
import {
  insertImportBatch,
  insertImportBatchDates,
  insertRawTransaction,
  listAggregateMonths,
  listImportBatchDates,
  listRawTransactions,
  listSnapshotLogs,
  MonthHasTransactionsError,
  saveAggregateMonth,
  saveDecision,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { parsePruneArgs } from './cli.js';
import { PruneDecidedError, formatPrunePlan, planPrune, pruneRawTransactions } from './prune.js';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'prune-'));
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-prune',
    sha256: 'c'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2026-10-15T12:00:00.000Z',
    minDate: '2019-06-15',
    maxDate: '2026-10-12',
    rowCount: 3,
    parseReport: null
  };
}

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
  return {
    id: 'tx-keep',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2026-10-12',
    merchantRaw: 'Cafe Example',
    merchantKey: 'cafe example',
    merchantKeyVersion: 1,
    original: { amount: 1250, currency: 'CHF' },
    chf: { amount: 1250, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-prune',
    enteredBy: 'import',
    ...over
  };
}

function seedCategory(db: Db): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES ('coffee', 'Food', 'Coffee', 'want', 1, 'C')`
  ).run();
}

function seedRows(db: Db): void {
  insertImportBatch(db, sampleBatch());
  insertImportBatchDates(db, 'batch-prune', ['2019-06-15', '2020-01-10', '2026-10-12']);
  insertRawTransaction(db, sampleRaw({ id: 'tx-2019', bookedOn: '2019-06-15', merchantRaw: 'Old Cafe' }));
  insertRawTransaction(db, sampleRaw({ id: 'tx-2020', bookedOn: '2020-01-10', merchantRaw: 'Old Shop' }));
  insertRawTransaction(db, sampleRaw());
}

test('parsePruneArgs requires --before YYYY-MM and defaults to dry run', () => {
  assert.deepEqual(parsePruneArgs(['prune', '--before', '2026-10']), {
    before: '2026-10',
    apply: false,
    includeDecided: false
  });
  assert.deepEqual(parsePruneArgs(['prune', '--before', '2026-10', '--apply', '--include-decided']), {
    before: '2026-10',
    apply: true,
    includeDecided: true
  });
  assert.throws(() => parsePruneArgs(['prune']), /YYYY-MM/);
  assert.throws(() => parsePruneArgs(['prune', '--before', '2026-13']), /invalid YearMonth/);
  assert.throws(() => parsePruneArgs(['restore', '--before', '2026-10']), /usage: prune/);
});

test('prune dry run prints per-year counts and deletes nothing', async () => {
  const db = openStore();
  try {
    seedRows(db);
    const result = await pruneRawTransactions(db, { before: '2026-10' });
    assert.equal(result.plan.total, 2);
    assert.deepEqual(result.plan.byYear, [
      { year: '2019', count: 1 },
      { year: '2020', count: 1 }
    ]);
    assert.equal(result.plan.decided, 0);
    assert.equal(result.deletedRaw, 0);
    assert.match(formatPrunePlan(result.plan, 'dry-run'), /2019: 1/);
    assert.equal(listRawTransactions(db).length, 3);
    assert.equal(listSnapshotLogs(db).length, 0);
  } finally {
    db.close();
  }
});

test('prune apply snapshots first then deletes undecided rows and batch dates', async () => {
  const dir = tmp();
  const db = openStore();
  try {
    seedCategory(db);
    seedRows(db);
    saveAggregateMonth(db, { ym: '2018-05', category: 'coffee', amount: 900 });

    assert.throws(
      () => putAggregate(db, '2019-06', { categories: { coffee: 100 } }),
      (err: unknown) => err instanceof MonthHasTransactionsError
    );
    const beforeReport = combinedReport(db, '2019-06', '2019-06');
    assert.equal(beforeReport.months[0]?.origin, 'transactions');

    const result = await pruneRawTransactions(db, {
      before: '2026-10',
      apply: true,
      snapshotDir: dir,
      now: new Date(2026, 9, 2)
    });
    assert.equal(result.deletedRaw, 2);
    assert.equal(result.deletedDates, 2);
    assert.ok(result.snapshotPath);
    assert.ok(readdirSync(dir).some((name) => name.startsWith('finances-')));
    assert.equal(listSnapshotLogs(db).length, 1);
    const remaining = listRawTransactions(db);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.id, 'tx-keep');
    assert.deepEqual(listImportBatchDates(db, 'batch-prune'), ['2026-10-12']);
    assert.deepEqual(listAggregateMonths(db, '2018-05'), [{ ym: '2018-05', category: 'coffee', amount: 900 }]);

    const afterReport = combinedReport(db, '2019-06', '2019-06');
    assert.equal(afterReport.months[0]?.origin, 'gap');
    const put = putAggregate(db, '2019-06', { categories: { coffee: 100 } });
    assert.equal(put.status, 'replaced');
    assert.equal(put.total_cents, 100);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prune refuses when a target row has a decision unless --include-decided', async () => {
  const dir = tmp();
  const db = openStore();
  try {
    seedCategory(db);
    seedRows(db);
    saveDecision(db, {
      txId: 'tx-2019',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2026-10-20T08:00:00.000Z',
      decidedBy: 'ui'
    });
    await assert.rejects(
      () => pruneRawTransactions(db, { before: '2026-10', apply: true, snapshotDir: dir }),
      (err: unknown) => err instanceof PruneDecidedError && err.count === 1
    );
    assert.equal(listRawTransactions(db).length, 3);
    assert.equal(listSnapshotLogs(db).length, 0);
    assert.equal(planPrune(db, '2026-10').decided, 1);

    const applied = await pruneRawTransactions(db, {
      before: '2026-10',
      apply: true,
      includeDecided: true,
      snapshotDir: dir,
      now: new Date(2026, 9, 3)
    });
    assert.equal(applied.deletedRaw, 2);
    assert.equal(listRawTransactions(db).map((tx) => tx.id).join(','), 'tx-keep');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prune apply is idempotent', async () => {
  const dir = tmp();
  const db = openStore();
  try {
    seedRows(db);
    await pruneRawTransactions(db, { before: '2026-10', apply: true, snapshotDir: dir, now: new Date(2026, 9, 4) });
    const second = await pruneRawTransactions(db, {
      before: '2026-10',
      apply: true,
      snapshotDir: dir,
      now: new Date(2026, 9, 4)
    });
    assert.equal(second.plan.total, 0);
    assert.equal(second.deletedRaw, 0);
    assert.equal(second.deletedDates, 0);
    assert.equal(listRawTransactions(db).length, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prune CLI dry run, refuse, and apply', async () => {
  const dir = tmp();
  const dbPath = join(dir, 'finances.sqlite');
  const snapDir = join(dir, 'snapshots');
  const db = openStore(dbPath);
  seedCategory(db);
  seedRows(db);
  saveDecision(db, {
    txId: 'tx-2019',
    verdict: { type: 'category', category: 'coffee' },
    rememberMerchant: false,
    decidedAt: '2026-10-20T08:00:00.000Z',
    decidedBy: 'ui'
  });
  db.close();

  const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
  const env = { ...process.env, DB_PATH: dbPath, SNAPSHOT_DIR: snapDir };
  try {
    const dry = spawnSync(process.execPath, [cli, 'prune', '--before', '2026-10'], { encoding: 'utf8', env });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /dry-run before 2026-10/);
    assert.match(dry.stdout, /2019: 1/);
    assert.match(dry.stdout, /total: 2/);

    const refused = spawnSync(process.execPath, [cli, 'prune', '--before', '2026-10', '--apply'], {
      encoding: 'utf8',
      env
    });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /1 row has a decision/);

    const applied = spawnSync(
      process.execPath,
      [cli, 'prune', '--before', '2026-10', '--apply', '--include-decided'],
      { encoding: 'utf8', env }
    );
    assert.equal(applied.status, 0, applied.stderr);
    assert.match(applied.stdout, /snapshot /);
    assert.match(applied.stdout, /deleted 2 raw_transaction/);

    const again = spawnSync(process.execPath, [cli, 'prune', '--before', '2026-10', '--apply'], {
      encoding: 'utf8',
      env
    });
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /total: 0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
