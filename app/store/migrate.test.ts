import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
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
  'payback_link'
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
    assert.equal(SCHEMA_VERSION, 11);
    assert.equal(MIGRATIONS.at(-1)?.name, '0011_user_leaves');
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
