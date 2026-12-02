import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore, type Db } from './connection.js';
import { listAggregateMonths, saveAggregateMonth } from './repos/aggregate.js';
import {
  assertMonthOpen,
  getLatestMonthClose,
  getMonth,
  insertMonth,
  insertMonthClose,
  listMonthCloses,
  listMonths,
  setMonthState
} from './repos/month.js';
import { ConflictError, MonthClosedError, MonthHasTransactionsError } from './types.js';
import {
  insertImportBatch,
  insertRawTransaction,
  listRawTransactions,
  type ImportBatch,
  type RawTransaction
} from './index.js';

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

test('a month cannot be both aggregate and transactional', () => {
  const db = openStore();
  try {
    seedCategory(db, 'coffee', 'Coffee');
    const batch: ImportBatch = {
      id: 'batch-both',
      sha256: 'a'.repeat(64),
      source: 'neon',
      account: 'neon-chf',
      fileName: 'neon-synthetic.csv',
      receivedAt: '2024-10-15T12:00:00.000Z',
      minDate: '2024-10-12',
      maxDate: '2024-10-12',
      rowCount: 1,
      parseReport: null
    };
    const tx: RawTransaction = {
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
      batchId: 'batch-both',
      enteredBy: 'import'
    };
    insertImportBatch(db, batch);
    insertRawTransaction(db, tx);
    assert.throws(
      () => saveAggregateMonth(db, { ym: '2024-10', category: 'coffee', amount: 5000 }),
      (err: unknown) => err instanceof MonthHasTransactionsError
    );
    assert.equal(listAggregateMonths(db).length, 0);

    saveAggregateMonth(db, { ym: '2024-09', category: 'coffee', amount: 5000 });
    assert.throws(
      () => insertRawTransaction(db, { ...tx, id: 'tx-sep', bookedOn: '2024-09-12' }),
      /month_is_aggregate/
    );
    assert.equal(listRawTransactions(db).filter((row) => row.bookedOn.startsWith('2024-09')).length, 0);
  } finally {
    db.close();
  }
});

test('month_close versions and assertMonthOpen follow month.state', () => {
  const db = openStore();
  try {
    insertMonth(db, { ym: '2024-10', kind: 'transactional', state: 'open', currentVersion: 0 });
    assertMonthOpen(db, '2024-10');
    const first = insertMonthClose(db, {
      ym: '2024-10',
      version: 1,
      closedAt: '2024-11-01T08:00:00.000Z',
      ledgerHash: 'a'.repeat(64),
      total: 1250,
      lineCount: 1,
      reopenedAt: null,
      reopenReason: null
    });
    setMonthState(db, '2024-10', 'closed', 1);
    assert.deepEqual(getLatestMonthClose(db, '2024-10'), first);
    assert.throws(() => assertMonthOpen(db, '2024-10'), (err: unknown) => err instanceof MonthClosedError);
    setMonthState(db, '2024-10', 'open', 1);
    assertMonthOpen(db, '2024-10');
    insertMonthClose(db, {
      ym: '2024-10',
      version: 2,
      closedAt: '2024-11-02T08:00:00.000Z',
      ledgerHash: 'b'.repeat(64),
      total: 2000,
      lineCount: 2,
      reopenedAt: null,
      reopenReason: null
    });
    assert.equal(listMonthCloses(db, '2024-10').map((row) => row.version).join(','), '1,2');
    assert.equal(getLatestMonthClose(db, '2024-10')?.total, 2000);
    assert.ok(Number.isInteger(getLatestMonthClose(db, '2024-10')!.total));
  } finally {
    db.close();
  }
});
