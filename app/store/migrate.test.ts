import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { openStore } from './connection.js';
import { migrate } from './migrate.js';
import { MIGRATIONS, SCHEMA_VERSION } from './migrations.js';

const TABLES = [
  'schema_migration',
  'category',
  'fx_rate',
  'month',
  'import_batch',
  'import_batch_date',
  'raw_transaction',
  'decision',
  'decision_split',
  'exclude_rule',
  'categorisation_rule',
  'fixed_bill',
  'fixed_ack',
  'aggregate_month',
  'aggregate_meta',
  'aggregate_change',
  'month_close',
  'mirror_ack',
  'snapshot_log',
  'snapshot_ack',
  'payback_link',
  'self_transfer_link'
];

function tableNames(db: ReturnType<typeof openStore>): string[] {
  const rows = db.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
  ).all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

test('openStore enables foreign keys and applies numbered migrations', () => {
  const db = openStore();
  try {
    assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
    const applied = db.prepare('SELECT id, name FROM schema_migration ORDER BY id').all() as Array<{
      id: number;
      name: string;
    }>;
    assert.deepEqual(
      applied.map((row) => ({ id: row.id, name: row.name })),
      MIGRATIONS.map((m) => ({ id: m.id, name: m.name }))
    );
    assert.equal(SCHEMA_VERSION, 12);
    assert.equal(MIGRATIONS.at(-1)?.name, '0012_non_spend');
    const paid = db.prepare('SELECT id, sheet_column FROM category WHERE id = ?').get(
      'Exclude/Paid-for-someone'
    ) as { id: string; sheet_column: string | null } | undefined;
    assert.equal(paid?.id, 'Exclude/Paid-for-someone');
    assert.equal(paid?.sheet_column, null);
    const cols = db.prepare(`PRAGMA table_info(category)`).all() as Array<{ name: string }>;
    assert.ok(cols.some((col) => col.name === 'user_created'));
    for (const name of TABLES) {
      assert.ok(tableNames(db).includes(name), name);
    }
  } finally {
    db.close();
  }
});

test('running migrations twice on an empty DB is a no-op the second time', () => {
  const db = openStore();
  try {
    const before = db.prepare('SELECT id, name FROM schema_migration ORDER BY id').all();
    const sqlBefore = db.prepare(
      `SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'trigger') ORDER BY type, name`
    ).all();
    migrate(db);
    migrate(db);
    const after = db.prepare('SELECT id, name FROM schema_migration ORDER BY id').all();
    const sqlAfter = db.prepare(
      `SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'trigger') ORDER BY type, name`
    ).all();
    assert.deepEqual(after, before);
    assert.deepEqual(sqlAfter, sqlBefore);
    assert.equal((after as unknown[]).length, MIGRATIONS.length);
  } finally {
    db.close();
  }
});

test('file DB applies migrations on open and a second open is a no-op', () => {
  const dir = mkdtempSync(join(tmpdir(), 'finances-store-'));
  const path = join(dir, 'test.sqlite');
  try {
    const first = openStore(path);
    const before = first.prepare('SELECT id, name FROM schema_migration ORDER BY id').all();
    first.close();
    const second = openStore(path);
    try {
      assert.equal(second.pragma('foreign_keys', { simple: true }), 1);
      const after = second.prepare('SELECT id, name FROM schema_migration ORDER BY id').all();
      assert.deepEqual(after, before);
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function applyUpTo(db: Database.Database, maxId: number): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    )
  `);
  const insert = db.prepare(
    'INSERT INTO schema_migration (id, name, applied_at) VALUES (?, ?, ?)'
  );
  for (const migration of MIGRATIONS) {
    if (migration.id > maxId) continue;
    db.exec(migration.sql);
    insert.run(migration.id, migration.name, new Date().toISOString());
  }
}

test('0012 converts Exclude · transfer/other and seeds non-spending buckets', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  try {
    applyUpTo(db, 9);
    db.prepare(
      `INSERT INTO import_batch (
        id, sha256, source, account, file_name, received_at, min_date, max_date, row_count, parse_report
      ) VALUES (?, ?, 'neon', 'neon-chf', 'synthetic.csv', ?, '2026-01-10', '2026-01-12', 2, NULL)`
    ).run('batch-1', 'a'.repeat(64), '2026-01-15T12:00:00.000Z');
    const insertTx = db.prepare(
      `INSERT INTO raw_transaction (
        id, source, account, booked_on, merchant_raw, merchant_key, merchant_key_version,
        original_amount_cents, original_currency, chf_amount_cents, fx_status, pending, batch_id, entered_by
      ) VALUES (?, 'neon', 'neon-chf', '2026-01-12', ?, ?, 1, ?, 'CHF', ?, 'ok', 0, 'batch-1', 'import')`
    );
    insertTx.run('tx-xfer', 'Example Vault', 'example vault', 5000, 5000);
    insertTx.run('tx-noise', 'Example Duplicate', 'example duplicate', 1200, 1200);
    const insertDec = db.prepare(
      `INSERT INTO decision (
        tx_id, amount_cents, verdict_type, category_id, exclude_reason, note,
        remember_merchant, decided_at, decided_by, rev
      ) VALUES (?, ?, 'exclude', NULL, ?, NULL, 1, ?, 'ui', 0)`
    );
    insertDec.run('tx-xfer', 5000, 'transfer', '2026-01-12T12:00:00.000Z');
    insertDec.run('tx-noise', 1200, 'other', '2026-01-12T12:00:00.000Z');

    migrate(db);

    const cats = db.prepare(
      `SELECT id, leaf FROM category WHERE id IN ('Exclude/Self-transfer', 'Exclude/Ignore') ORDER BY id`
    ).all() as Array<{ id: string; leaf: string }>;
    assert.deepEqual(cats, [
      { id: 'Exclude/Ignore', leaf: 'Ignore' },
      { id: 'Exclude/Self-transfer', leaf: 'Self transfer' }
    ]);
    const rows = db.prepare(
      `SELECT tx_id, verdict_type, category_id, exclude_reason, note FROM decision ORDER BY tx_id`
    ).all() as Array<{
      tx_id: string;
      verdict_type: string;
      category_id: string | null;
      exclude_reason: string | null;
      note: string | null;
    }>;
    assert.deepEqual(rows, [
      {
        tx_id: 'tx-noise',
        verdict_type: 'category',
        category_id: 'Exclude/Ignore',
        exclude_reason: null,
        note: null
      },
      {
        tx_id: 'tx-xfer',
        verdict_type: 'category',
        category_id: 'Exclude/Self-transfer',
        exclude_reason: null,
        note: null
      }
    ]);
    const tables = db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('self_transfer_link', 'payback_link') ORDER BY name`
    ).all() as Array<{ name: string }>;
    assert.deepEqual(tables.map((row) => row.name), ['payback_link', 'self_transfer_link']);
    const paid = db.prepare('SELECT id FROM category WHERE id = ?').get('Exclude/Paid-for-someone') as
      | { id: string }
      | undefined;
    assert.equal(paid?.id, 'Exclude/Paid-for-someone');
  } finally {
    db.close();
  }
});
