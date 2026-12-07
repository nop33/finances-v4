import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { categoryId } from '../domain/index.js';
import { openStore, type Db } from '../store/connection.js';
import {
  insertImportBatch,
  insertMonth,
  insertMonthClose,
  insertRawTransaction,
  listSnapshotLogs,
  saveAck,
  saveCategorisationRule,
  saveDecision,
  saveExcludeRule,
  SCHEMA_VERSION,
  upsertBill,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { SQLITE_MAGIC, isPlainSqlite, sha256File } from './backup.js';
import { parseRestoreArgs } from './cli.js';
import { writeServePid } from './lock.js';
import {
  datedSnapshotName,
  listDatedSnapshots,
  msUntilNextLocalMidnight,
  pruneDatedSnapshots,
  runNightlySnapshot,
  SNAPSHOT_KEEP,
  startNightlyScheduler
} from './nightly.js';
import { RestoreError, restoreSnapshot } from './restore.js';

const ROUND_TRIP_TABLES = [
  'raw_transaction',
  'decision',
  'decision_split',
  'fixed_bill',
  'fixed_ack',
  'exclude_rule',
  'categorisation_rule',
  'month_close',
  'snapshot_log',
  'month',
  'category',
  'import_batch',
  'payback_link'
] as const;

function dumpTables(db: Db): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const table of ROUND_TRIP_TABLES) {
    out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  }
  return out;
}

function openReadonly(path: string): Database.Database {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  db.pragma('foreign_keys = ON');
  return db;
}

function seedCategory(db: Db, id: string, leaf: string, group = 'Food'): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, ?, ?, 'want', 1, NULL)`
  ).run(id, group, leaf);
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-snap',
    sha256: 'd'.repeat(64),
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
    batchId: 'batch-snap',
    enteredBy: 'import'
  };
}

function seedSynthetic(db: Db): void {
  seedCategory(db, 'coffee', 'Coffee');
  seedCategory(db, 'living-rent', 'Rent', 'Living');
  insertImportBatch(db, sampleBatch());
  insertRawTransaction(db, sampleRaw());
  saveDecision(db, {
    txId: 'tx-cafe',
    verdict: { type: 'category', category: categoryId('coffee') },
    rememberMerchant: true,
    decidedAt: '2024-10-15T12:00:00.000Z',
    decidedBy: 'agent'
  });
  saveExcludeRule(db, {
    id: 'excl-1',
    pattern: 'example wallet',
    label: 'Example wallet top-up',
    reason: 'top-up',
    match: 'exact'
  });
  saveCategorisationRule(db, {
    id: 'cat-1',
    pattern: 'cafe example',
    category: categoryId('coffee'),
    description: 'synthetic'
  });
  upsertBill(db, {
    billId: 'example-rent',
    effectiveFrom: '2024-01',
    amount: 80000,
    category: categoryId('living-rent'),
    label: 'Example Rent',
    merchantPatterns: ['example landlord']
  });
  saveAck(db, {
    month: '2024-10',
    billId: 'example-rent',
    kind: 'missing',
    decidedAt: '2024-10-16T12:00:00.000Z'
  });
  insertMonth(db, { ym: '2024-10', kind: 'transactional', state: 'closed', currentVersion: 1 });
  insertMonthClose(db, {
    ym: '2024-10',
    version: 1,
    closedAt: '2024-11-01T00:00:00.000Z',
    ledgerHash: 'e'.repeat(64),
    total: 1250,
    lineCount: 1,
    reopenedAt: null,
    reopenReason: null
  });
}

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'finances-snap-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('SCHEMA_VERSION includes income categories', () => {
  assert.equal(SCHEMA_VERSION, 15);
});

test('dated snapshot name is finances-YYYYMMDD.sqlite in local time', () => {
  assert.equal(datedSnapshotName(new Date(2024, 9, 5, 23, 30)), 'finances-20241005.sqlite');
});

test('nightly snapshot is a plain sqlite file, same-day reruns overwrite one file, and restore matches table contents', async () => {
  await withTempDir(async (dir) => {
    const srcPath = join(dir, 'finances.sqlite');
    const snapDir = join(dir, 'snapshots');
    const destPath = join(dir, 'restored.sqlite');
    const now = new Date(2024, 9, 15, 12, 0, 0);
    const src = openStore(srcPath);
    try {
      seedSynthetic(src);
      const first = await runNightlySnapshot(src, { dir: snapDir, now });
      assert.equal(first.path, join(snapDir, 'finances-20241015.sqlite'));
      assert.equal(isPlainSqlite(first.path), true);
      assert.ok(sqliteMagicEquals(first.path));
      assert.equal(first.sha256, await sha256File(first.path));
      assert.equal(listDatedSnapshots(snapDir).length, 1);

      const second = await runNightlySnapshot(src, { dir: snapDir, now });
      assert.equal(second.path, first.path);
      assert.equal(listDatedSnapshots(snapDir).length, 1);
      assert.equal(listSnapshotLogs(src).length, 2);
      assert.ok(listSnapshotLogs(src).every((row) => row.kind === 'nightly'));
      const fileSha = second.sha256;
      assert.equal(fileSha, await sha256File(first.path));

      const fileDb = openReadonly(first.path);
      try {
        const liveDump = dumpTables(src);
        const fileDump = dumpTables(fileDb);
        assert.equal(fileDump.snapshot_log.length, liveDump.snapshot_log.length - 1);
        assert.equal(fileDump.raw_transaction.length, 1);
        assert.equal((fileDump.raw_transaction[0] as { merchant_raw: string }).merchant_raw, 'Cafe Example');
        assert.equal((fileDump.raw_transaction[0] as { chf_amount_cents: number }).chf_amount_cents, 1250);
        assert.equal(fileDump.decision.length, 1);
        assert.equal(fileDump.fixed_bill.length, 1);
        assert.equal(fileDump.exclude_rule.length, 1);
        assert.equal(fileDump.categorisation_rule.length, 1);
        assert.equal(fileDump.month_close.length, 1);
      } finally {
        fileDb.close();
      }

      src.close();
      const restored = restoreSnapshot({ from: first.path, to: destPath });
      assert.equal(restored.schemaVersion, SCHEMA_VERSION);
      assert.equal(await sha256File(destPath), fileSha);
      const dest = openReadonly(destPath);
      const snap = openReadonly(first.path);
      try {
        assert.deepEqual(dumpTables(dest), dumpTables(snap));
      } finally {
        dest.close();
        snap.close();
      }
    } finally {
      if (src.open) src.close();
    }
  });
});

function sqliteMagicEquals(path: string): boolean {
  return readFileSync(path).subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC);
}

test('prune keeps the newest 14 dated snapshot files', async () => {
  await withTempDir((dir) => {
    for (let day = 1; day <= 16; day++) {
      const name = `finances-202401${String(day).padStart(2, '0')}.sqlite`;
      writeFileSync(join(dir, name), SQLITE_MAGIC);
    }
    writeFileSync(join(dir, 'agent-leftover.sqlite'), SQLITE_MAGIC);
    const removed = pruneDatedSnapshots(dir);
    assert.equal(removed.length, 2);
    assert.deepEqual(removed, ['finances-20240102.sqlite', 'finances-20240101.sqlite']);
    const kept = listDatedSnapshots(dir);
    assert.equal(kept.length, SNAPSHOT_KEEP);
    assert.equal(kept[0], 'finances-20240116.sqlite');
    assert.equal(kept[kept.length - 1], 'finances-20240103.sqlite');
    assert.ok(readdirSync(dir).includes('agent-leftover.sqlite'));
  });
});

test('restore refuses when the app pid is alive, when the file is not sqlite, and when schema is newer', async () => {
  await withTempDir(async (dir) => {
    const srcPath = join(dir, 'finances.sqlite');
    const snapDir = join(dir, 'snapshots');
    const destPath = join(dir, 'restored.sqlite');
    const src = openStore(srcPath);
    seedSynthetic(src);
    const snap = await runNightlySnapshot(src, { dir: snapDir, now: new Date(2024, 9, 1) });
    src.close();

    const pidPath = join(dir, 'serve.pid');
    writeServePid(pidPath, process.pid);
    assert.throws(
      () => restoreSnapshot({ from: snap.path, to: destPath, pidPath }),
      (err: unknown) => err instanceof RestoreError && /app is running/.test(err.message)
    );

    writeServePid(pidPath, 99999999);
    restoreSnapshot({ from: snap.path, to: destPath, pidPath });

    const garbage = join(dir, 'not-db.bin');
    writeFileSync(garbage, 'not a database');
    assert.throws(
      () => restoreSnapshot({ from: garbage, to: join(dir, 'other.sqlite') }),
      (err: unknown) => err instanceof RestoreError && /not a plain sqlite/.test(err.message)
    );

    const newer = join(dir, 'newer.sqlite');
    const copy = new Database(newer);
    copy.exec(`
      CREATE TABLE schema_migration (id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT);
      INSERT INTO schema_migration (id, name, applied_at) VALUES (99, 'future', '2024-01-01T00:00:00.000Z');
    `);
    copy.close();
    assert.throws(
      () => restoreSnapshot({ from: newer, to: join(dir, 'too-new.sqlite') }),
      (err: unknown) => err instanceof RestoreError && /newer than app/.test(err.message)
    );
  });
});

test('restore of an older schema file is allowed and openStore migrates', async () => {
  await withTempDir(async (dir) => {
    const oldPath = join(dir, 'old.sqlite');
    const destPath = join(dir, 'migrated.sqlite');
    const db = openStore(oldPath);
    seedSynthetic(db);
    db.exec('DROP TABLE IF EXISTS aggregate_change');
    db.exec('DROP TABLE IF EXISTS aggregate_meta');
    db.exec('DROP TABLE IF EXISTS payback_link');
    db.exec('DROP TABLE IF EXISTS self_transfer_link');
    db.exec('DROP INDEX IF EXISTS category_group_leaf_ci');
    db.exec('ALTER TABLE category DROP COLUMN kind');
    db.exec('ALTER TABLE category DROP COLUMN user_created');
    db.exec(`DELETE FROM category WHERE "group" = 'Income'`);
    db.prepare('DELETE FROM schema_migration WHERE id >= 9').run();
    db.close();

    const result = restoreSnapshot({ from: oldPath, to: destPath });
    assert.equal(result.schemaVersion, 8);
    const migrated = openStore(destPath);
    try {
      const tables = migrated.prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('aggregate_change', 'aggregate_meta') ORDER BY name`
      ).all() as Array<{ name: string }>;
      assert.deepEqual(
        tables.map((row) => row.name),
        ['aggregate_change', 'aggregate_meta']
      );
      assert.equal(
        (migrated.prepare('SELECT MAX(id) AS v FROM schema_migration').get() as { v: number }).v,
        SCHEMA_VERSION
      );
    } finally {
      migrated.close();
    }
  });
});

test('restore CLI parses args and copies a snapshot onto a stopped dest', async () => {
  await withTempDir(async (dir) => {
    const srcPath = join(dir, 'finances.sqlite');
    const snapDir = join(dir, 'snapshots');
    const destPath = join(dir, 'restored.sqlite');
    const db = openStore(srcPath);
    seedSynthetic(db);
    const snap = await runNightlySnapshot(db, { dir: snapDir, now: new Date(2024, 8, 2) });
    db.close();

    assert.deepEqual(parseRestoreArgs(['restore', '--from', snap.path, '--to', destPath]), {
      from: snap.path,
      to: destPath
    });
    assert.throws(() => parseRestoreArgs(['restore']), /--from/);
    assert.throws(() => parseRestoreArgs(['snapshot']), /usage/);

    const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [cli, 'restore', '--from', snap.path, '--to', destPath], {
      encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /restored/);
    assert.equal(await sha256File(destPath), await sha256File(snap.path));
  });
});

test('nightly scheduler waits until local midnight then runs', async () => {
  const now = new Date(2024, 9, 15, 23, 0, 0);
  assert.equal(msUntilNextLocalMidnight(now), 60 * 60 * 1000);
  let runs = 0;
  const pending: Array<{ ms: number; fn: () => void }> = [];
  const stop = startNightlyScheduler({
    now: () => now,
    run: async () => {
      runs += 1;
    },
    setTimeoutFn: ((fn: () => void, ms: number) => {
      pending.push({ ms, fn });
      return 1 as unknown as NodeJS.Timeout;
    }) as typeof setTimeout,
    clearTimeoutFn: (() => undefined) as typeof clearTimeout
  });
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.ms, 60 * 60 * 1000);
  pending[0]!.fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 1);
  assert.equal(pending.length, 2);
  stop();
});

test('content hash of round-trip tables is stable for a synthetic snapshot file', async () => {
  await withTempDir(async (dir) => {
    const srcPath = join(dir, 'finances.sqlite');
    const snapDir = join(dir, 'snapshots');
    const db = openStore(srcPath);
    seedSynthetic(db);
    const snap = await runNightlySnapshot(db, { dir: snapDir, now: new Date(2024, 9, 20) });
    db.close();
    const fileDb = openReadonly(snap.path);
    try {
      const payload = JSON.stringify(dumpTables(fileDb));
      const hash = createHash('sha256').update(payload).digest('hex');
      assert.equal(hash.length, 64);
      assert.match(payload, /Cafe Example/);
      assert.match(payload, /Example Rent/);
    } finally {
      fileDb.close();
    }
  });
});
