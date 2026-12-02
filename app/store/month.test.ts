import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore, type Db } from './connection.js';
import { listAggregateMonths, saveAggregateMonth } from './repos/aggregate.js';
import { getMonth, insertMonth, listMonths } from './repos/month.js';
import { ConflictError } from './types.js';

function seedCategory(db: Db, id: string, leaf: string): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, 'Food', ?, 'want', 1, 'C')`
  ).run(id, leaf);
}

test('insertMonth is a no-op for the same kind and rejects a second kind for the same ym', () => {
  const db = openStore();
  try {
    const first = insertMonth(db, {
      ym: '2024-10',
      kind: 'transactional',
      state: 'open',
      currentVersion: 0
    });
    assert.deepEqual(getMonth(db, '2024-10'), first);
    assert.equal(
      insertMonth(db, {
        ym: '2024-10',
        kind: 'transactional',
        state: 'open',
        currentVersion: 0
      }).kind,
      'transactional'
    );
    assert.throws(
      () =>
        insertMonth(db, {
          ym: '2024-10',
          kind: 'aggregate',
          state: 'open',
          currentVersion: 0
        }),
      (err: unknown) => err instanceof ConflictError
    );
    assert.equal(listMonths(db).length, 1);
  } finally {
    db.close();
  }
});

test('aggregate rows cannot be stored on a transactional month', () => {
  const db = openStore();
  try {
    seedCategory(db, 'coffee', 'Coffee');
    insertMonth(db, { ym: '2024-10', kind: 'transactional', state: 'open', currentVersion: 0 });
    assert.throws(
      () => saveAggregateMonth(db, { ym: '2024-10', category: 'coffee', amount: 5000 }),
      (err: unknown) => err instanceof ConflictError
    );
    assert.throws(
      () =>
        db.prepare('INSERT INTO aggregate_month (ym, category_id, amount_cents) VALUES (?, ?, ?)').run(
          '2024-10',
          'coffee',
          5000
        ),
      /aggregate_month requires month.kind = aggregate/
    );
    assert.equal(listAggregateMonths(db).length, 0);
  } finally {
    db.close();
  }
});

test('saveAggregateMonth inserts an aggregate month and rejects flipping it to transactional', () => {
  const db = openStore();
  try {
    seedCategory(db, 'coffee', 'Coffee');
    const saved = saveAggregateMonth(db, { ym: '2024-09', category: 'coffee', amount: 5000 });
    assert.deepEqual(saved, { ym: '2024-09', category: 'coffee', amount: 5000 });
    assert.equal(getMonth(db, '2024-09')?.kind, 'aggregate');
    assert.deepEqual(listAggregateMonths(db, '2024-09'), [saved]);
    assert.throws(
      () =>
        insertMonth(db, {
          ym: '2024-09',
          kind: 'transactional',
          state: 'open',
          currentVersion: 0
        }),
      (err: unknown) => err instanceof ConflictError
    );
    assert.throws(
      () => db.prepare(`UPDATE month SET kind = 'transactional' WHERE ym = '2024-09'`).run(),
      /month kind cannot change/
    );
  } finally {
    db.close();
  }
});
