import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categoryId, cents, ledgerHash } from '../domain/index.js';
import { openStore, type Db } from '../store/connection.js';
import {
  insertImportBatch,
  insertMonth,
  insertRawTransaction,
  saveAggregateMonth,
  saveDecision,
  upsertBill,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { expencesRowForMonth, monthCategoryTotals, resolveStoredMonth } from './resolve.js';

function seedCategory(db: Db, id: string, leaf: string, sheetColumn: string | null): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, 'Food', ?, 'want', 1, ?)`
  ).run(id, leaf, sheetColumn);
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-1',
    sha256: 'e'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2024-10-15T12:00:00.000Z',
    minDate: '2024-10-03',
    maxDate: '2024-10-20',
    rowCount: 3,
    parseReport: '{"rows":3}'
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

function seedOct(db: Db): void {
  insertImportBatch(db, sampleBatch());
  seedCategory(db, 'coffee', 'Coffee', 'C');
  seedCategory(db, 'snacks', 'Snacks', 'D');
  seedCategory(db, 'living-rent', 'Rent', 'E');
  seedCategory(db, 'misc-unmapped', 'Unmapped', null);
}

test('resolveStoredMonth loads inputs and does not write decisions, acks, or raw rows', () => {
  const db = openStore();
  try {
    seedOct(db);
    insertRawTransaction(db, sampleRaw());
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-rent',
        bookedOn: '2024-10-05',
        merchantRaw: 'Example Landlord Inc',
        merchantKey: 'example landlord inc',
        original: { amount: 80000, currency: 'CHF' },
        chf: { amount: 80000, fx: null, status: 'ok' }
      })
    );
    upsertBill(db, {
      billId: 'example-rent',
      effectiveFrom: '2024-01',
      amount: 80000,
      category: 'living-rent',
      label: 'Example Rent',
      merchantPatterns: ['example landlord']
    });
    saveDecision(db, {
      txId: 'tx-cafe',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2024-10-20T08:00:00.000Z',
      decidedBy: 'ui'
    });

    const beforeRaw = db.prepare('SELECT COUNT(*) AS n FROM raw_transaction').get() as { n: number };
    const beforeDec = db.prepare('SELECT COUNT(*) AS n FROM decision').get() as { n: number };
    const beforeAck = db.prepare('SELECT COUNT(*) AS n FROM fixed_ack').get() as { n: number };

    const view = resolveStoredMonth(db, '2024-10');
    assert.ok(view.lines.some((line) => line.lineId === 'tx-cafe:0'));
    assert.ok(view.lines.some((line) => line.lineId === 'fixed:example-rent:2024-10'));
    assert.ok(!view.lines.some((line) => line.txId === 'tx-rent'));
    assert.equal(view.totals.counted, 81250);

    const afterRaw = db.prepare('SELECT COUNT(*) AS n FROM raw_transaction').get() as { n: number };
    const afterDec = db.prepare('SELECT COUNT(*) AS n FROM decision').get() as { n: number };
    const afterAck = db.prepare('SELECT COUNT(*) AS n FROM fixed_ack').get() as { n: number };
    assert.equal(afterRaw.n, beforeRaw.n);
    assert.equal(afterDec.n, beforeDec.n);
    assert.equal(afterAck.n, beforeAck.n);
  } finally {
    db.close();
  }
});

test('monthCategoryTotals unions transactional ledger totals with aggregate_month rows', () => {
  const db = openStore();
  try {
    seedOct(db);
    insertRawTransaction(db, sampleRaw());
    saveDecision(db, {
      txId: 'tx-cafe',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2024-10-20T08:00:00.000Z',
      decidedBy: 'ui'
    });
    insertMonth(db, { ym: '2024-10', kind: 'transactional', state: 'open', currentVersion: 0 });
    saveAggregateMonth(db, { ym: '2024-09', category: 'coffee', amount: 5000 });
    saveAggregateMonth(db, { ym: '2024-09', category: 'snacks', amount: 2100 });

    const series = monthCategoryTotals(db);
    assert.deepEqual(series, [
      { ym: '2024-09', category: categoryId('coffee'), amount: cents(5000), kind: 'aggregate' },
      { ym: '2024-09', category: categoryId('snacks'), amount: cents(2100), kind: 'aggregate' },
      { ym: '2024-10', category: categoryId('coffee'), amount: cents(1250), kind: 'transactional' }
    ]);
    const coffee = series.filter((row) => row.category === 'coffee');
    assert.equal(coffee.length, 2);
    assert.deepEqual(
      coffee.map((row) => row.kind).sort(),
      ['aggregate', 'transactional']
    );
  } finally {
    db.close();
  }
});

test('expencesRowForMonth maps sheet columns from stored categories', async () => {
  const db = openStore();
  try {
    seedOct(db);
    insertRawTransaction(db, sampleRaw());
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-kiosk',
        bookedOn: '2024-10-13',
        merchantRaw: 'Mystery Kiosk',
        merchantKey: 'mystery kiosk',
        original: { amount: 800, currency: 'CHF' },
        chf: { amount: 800, fx: null, status: 'ok' }
      })
    );
    saveDecision(db, {
      txId: 'tx-cafe',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2024-10-20T08:00:00.000Z',
      decidedBy: 'ui'
    });
    saveDecision(db, {
      txId: 'tx-kiosk',
      verdict: { type: 'category', category: 'misc-unmapped' },
      rememberMerchant: false,
      decidedAt: '2024-10-20T08:00:00.000Z',
      decidedBy: 'ui'
    });
    const row = expencesRowForMonth(db, '2024-10');
    assert.deepEqual(row.cells, { C: 1250, D: 0, E: 0 });
    assert.deepEqual(row.unmapped, [{ category: categoryId('misc-unmapped'), amount: cents(800) }]);
    const view = resolveStoredMonth(db, '2024-10');
    const again = resolveStoredMonth(db, '2024-10');
    assert.equal(await ledgerHash({ lines: view.lines }), await ledgerHash({ lines: again.lines }));
  } finally {
    db.close();
  }
});
