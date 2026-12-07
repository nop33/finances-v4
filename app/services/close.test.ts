import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLedger, categoryId, ledgerHash } from '../domain/index.js';
import { addManualEntry } from '../ingest/index.js';
import { openStore, type Db } from '../store/connection.js';
import {
  getLatestMonthClose,
  getMonth,
  insertImportBatch,
  insertImportBatchDates,
  insertRawTransaction,
  listMonthCloses,
  saveAggregateMonth,
  upsertBill,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import {
  CloseBlockedError,
  CloseDriftError,
  close,
  EmptyReopenReasonError,
  ExpectVersionError,
  MonthClosedError,
  preflight,
  reopen
} from './close.js';
import { ackBill, addManual, decide, undo } from './review.js';
import { resolveStoredMonth } from './resolve.js';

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

function seedCategories(db: Db): void {
  seedCategory(db, 'coffee', 'Coffee');
  seedCategory(db, 'snacks', 'Snacks');
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES ('living-rent', 'Living', 'Rent', 'need', 1, NULL)`
  ).run();
}

function sampleBatch(over: Partial<ImportBatch> = {}): ImportBatch {
  return {
    id: 'batch-1',
    sha256: 'f'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2024-10-15T12:00:00.000Z',
    minDate: '2024-10-12',
    maxDate: '2024-10-12',
    rowCount: 1,
    parseReport: '{"rows":1}',
    ...over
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

function seedBase(db: Db): void {
  insertImportBatch(db, sampleBatch());
  seedCategories(db);
}

function seedCloseableCafe(db: Db): void {
  seedBase(db);
  insertRawTransaction(db, sampleRaw());
  decide(db, 'tx-cafe', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });
}

function seedSplitMismatch(db: Db, txId: string): void {
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    db.prepare(
      'INSERT INTO decision_split (decision_id, position, category_id, amount_cents) VALUES (?, 0, ?, ?)'
    ).run(txId, 'coffee', 400);
    db.prepare(
      'INSERT INTO decision_split (decision_id, position, category_id, amount_cents) VALUES (?, 1, ?, ?)'
    ).run(txId, 'snacks', 400);
    db.prepare(
      `INSERT INTO decision (
        tx_id, amount_cents, verdict_type, category_id, exclude_reason,
        note, remember_merchant, decided_at, decided_by, rev
      ) VALUES (?, 800, 'split', NULL, NULL, NULL, 1, '2024-10-20T08:00:00.000Z', 'ui', 0)`
    ).run(txId);
  })();
}

function closeCount(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM month_close').get() as { n: number }).n;
}

function monthCount(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM month').get() as { n: number }).n;
}

test('close twice with the same content returns already_closed and writes nothing', async () => {
  const db = openStore();
  try {
    seedCloseableCafe(db);
    const first = await close(db, '2024-10');
    assert.equal(first.status, 'closed');
    assert.equal(first.version, 1);
    const expected = await ledgerHash({ lines: buildLedger(resolveStoredMonth(db, '2024-10')) });
    assert.equal(first.ledgerHash, expected);
    const stored = getLatestMonthClose(db, '2024-10');
    assert.equal(stored?.total, 1250);
    assert.ok(Number.isInteger(stored?.total));
    assert.equal(stored?.lineCount, 1);
    assert.equal(getMonth(db, '2024-10')?.state, 'closed');

    const second = await close(db, '2024-10');
    assert.deepEqual(second, {
      status: 'already_closed',
      version: 1,
      ledgerHash: first.ledgerHash
    });
    assert.equal(listMonthCloses(db, '2024-10').length, 1);
    assert.deepEqual(getLatestMonthClose(db, '2024-10'), stored);
  } finally {
    db.close();
  }
});

test('close with blockers writes nothing and returns undecided, fx_missing, split_sum, and unacked flag', async () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw());
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-eur',
        bookedOn: '2024-10-13',
        merchantRaw: 'Hotel Example',
        merchantKey: 'hotel example',
        original: { amount: 4000, currency: 'EUR' },
        chf: { amount: 0, fx: null, status: 'fx_missing' }
      })
    );
    decide(db, 'tx-eur', { type: 'category', category: categoryId('snacks') }, { by: 'ui' });
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-split',
        bookedOn: '2024-10-14',
        merchantRaw: 'Example Deli',
        merchantKey: 'example deli',
        original: { amount: 1250, currency: 'CHF' },
        chf: { amount: 1250, fx: null, status: 'ok' }
      })
    );
    seedSplitMismatch(db, 'tx-split');
    upsertBill(db, {
      billId: 'example-rent',
      effectiveFrom: '2024-01',
      amount: 80000,
      category: 'living-rent',
      label: 'Example Rent',
      merchantPatterns: ['example landlord']
    });

    const pf = preflight(db, '2024-10');
    const kinds = new Set(pf.blockers.map((row) => row.kind));
    assert.ok(kinds.has('undecided'));
    assert.ok(kinds.has('fx_missing'));
    assert.ok(kinds.has('split_sum'));
    assert.ok(kinds.has('fixed_flag'));
    assert.deepEqual(pf.warnings, []);
    assert.ok(pf.blockers.some((row) => row.kind === 'undecided' && row.txId === 'tx-cafe'));
    assert.ok(pf.blockers.some((row) => row.kind === 'fx_missing' && row.txId === 'tx-eur'));
    assert.ok(pf.blockers.some((row) => row.kind === 'split_sum' && row.txId === 'tx-split'));
    assert.ok(
      pf.blockers.some(
        (row) => row.kind === 'fixed_flag' && row.billId === 'example-rent' && row.flagKind === 'missing'
      )
    );

    await assert.rejects(
      () => close(db, '2024-10'),
      (err: unknown) =>
        err instanceof CloseBlockedError &&
        err.code === 'blocked' &&
        err.blockers.some((row) => row.kind === 'undecided') &&
        err.blockers.some((row) => row.kind === 'fx_missing') &&
        err.blockers.some((row) => row.kind === 'split_sum') &&
        err.blockers.some((row) => row.kind === 'fixed_flag')
    );
    assert.equal(closeCount(db), 0);
    assert.equal(monthCount(db), 0);
  } finally {
    db.close();
  }
});

test('preflight flags a feed with import_batch_date coverage in another month', () => {
  const db = openStore();
  try {
    insertImportBatch(
      db,
      sampleBatch({
        minDate: '2024-09-15',
        maxDate: '2024-09-15'
      })
    );
    insertImportBatchDates(db, 'batch-1', ['2024-09-15']);
    seedCategories(db);
    insertRawTransaction(db, sampleRaw());
    decide(db, 'tx-cafe', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });
    const pf = preflight(db, '2024-10');
    assert.deepEqual(pf.blockers, [{ kind: 'no_coverage', source: 'neon', account: 'neon-chf' }]);
  } finally {
    db.close();
  }
});

test('preflight ignores an SBB-style per-order feed from a later month', () => {
  const db = openStore();
  try {
    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-sbb-oct',
        sha256: '1'.repeat(64),
        source: 'sbb',
        account: '100000000010',
        fileName: 'sbb-order-100000000010.txt',
        minDate: '2024-10-05',
        maxDate: '2024-10-05'
      })
    );
    insertImportBatchDates(db, 'batch-sbb-oct', ['2024-10-05']);
    seedCategories(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-sbb-oct',
        source: 'sbb',
        account: '100000000010',
        bookedOn: '2024-10-05',
        merchantRaw: 'SBB EasyRide - Example Route',
        merchantKey: 'sbb easyride - example route',
        original: { amount: 840, currency: 'CHF' },
        chf: { amount: 840, fx: null, status: 'ok' },
        batchId: 'batch-sbb-oct'
      })
    );
    decide(db, 'tx-sbb-oct', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });

    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-sbb-nov',
        sha256: '2'.repeat(64),
        source: 'sbb',
        account: '100000000011',
        fileName: 'sbb-order-100000000011.txt',
        receivedAt: '2024-11-09T12:00:00.000Z',
        minDate: '2024-11-08',
        maxDate: '2024-11-08'
      })
    );
    insertImportBatchDates(db, 'batch-sbb-nov', ['2024-11-08']);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-sbb-nov',
        source: 'sbb',
        account: '100000000011',
        bookedOn: '2024-11-08',
        merchantRaw: 'SBB EasyRide - Other Route',
        merchantKey: 'sbb easyride - other route',
        original: { amount: 920, currency: 'CHF' },
        chf: { amount: 920, fx: null, status: 'ok' },
        batchId: 'batch-sbb-nov'
      })
    );

    const pf = preflight(db, '2024-10');
    assert.deepEqual(
      pf.blockers.filter((row) => row.kind === 'no_coverage'),
      []
    );
  } finally {
    db.close();
  }
});

test('preflight ignores a stale account key with no transactions in the month', () => {
  const db = openStore();
  try {
    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-old',
        sha256: '3'.repeat(64),
        account: 'chf-old',
        minDate: '2024-09-15',
        maxDate: '2024-09-15'
      })
    );
    insertImportBatchDates(db, 'batch-old', ['2024-09-15']);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-old',
        account: 'chf-old',
        bookedOn: '2024-09-15',
        batchId: 'batch-old'
      })
    );

    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-new',
        sha256: '4'.repeat(64),
        account: 'chf-new',
        minDate: '2024-10-12',
        maxDate: '2024-10-12'
      })
    );
    insertImportBatchDates(db, 'batch-new', ['2024-10-12']);
    seedCategories(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-new',
        account: 'chf-new',
        bookedOn: '2024-10-12',
        batchId: 'batch-new'
      })
    );
    decide(db, 'tx-new', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });

    const pf = preflight(db, '2024-10');
    assert.equal(
      pf.blockers.some((row) => row.kind === 'no_coverage' && row.account === 'chf-old'),
      false
    );
    assert.deepEqual(
      pf.blockers.filter((row) => row.kind === 'no_coverage'),
      []
    );
  } finally {
    db.close();
  }
});

test('preflight still flags a feed with month transactions whose latest import does not cover the month', () => {
  const db = openStore();
  try {
    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-sept',
        sha256: '5'.repeat(64),
        minDate: '2024-09-15',
        maxDate: '2024-09-15'
      })
    );
    insertImportBatchDates(db, 'batch-sept', ['2024-09-15']);
    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-nov',
        sha256: '6'.repeat(64),
        receivedAt: '2024-11-20T12:00:00.000Z',
        minDate: '2024-11-08',
        maxDate: '2024-11-08'
      })
    );
    insertImportBatchDates(db, 'batch-nov', ['2024-11-08']);
    seedCategories(db);
    insertRawTransaction(db, sampleRaw({ batchId: 'batch-sept' }));
    decide(db, 'tx-cafe', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });

    const pf = preflight(db, '2024-10');
    assert.deepEqual(pf.blockers, [{ kind: 'no_coverage', source: 'neon', account: 'neon-chf' }]);
  } finally {
    db.close();
  }
});

test('preflight treats a blank multi-account batch as covering each account in its rows', () => {
  const db = openStore();
  try {
    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-card-a-old',
        sha256: '7'.repeat(64),
        source: 'swisscard',
        account: 'card-a',
        fileName: 'swisscard-card-a-synthetic.csv',
        minDate: '2024-09-15',
        maxDate: '2024-09-15'
      })
    );
    insertImportBatchDates(db, 'batch-card-a-old', ['2024-09-15']);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-card-a-old',
        source: 'swisscard',
        account: 'card-a',
        bookedOn: '2024-09-15',
        batchId: 'batch-card-a-old'
      })
    );

    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-multi',
        sha256: '8'.repeat(64),
        source: 'swisscard',
        account: '',
        fileName: 'swisscard-multi-synthetic.csv',
        minDate: '2024-10-12',
        maxDate: '2024-10-13'
      })
    );
    insertImportBatchDates(db, 'batch-multi', ['2024-10-12', '2024-10-13']);
    seedCategories(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-card-a-oct',
        source: 'swisscard',
        account: 'card-a',
        bookedOn: '2024-10-12',
        batchId: 'batch-multi'
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-card-b-oct',
        source: 'swisscard',
        account: 'card-b',
        bookedOn: '2024-10-13',
        merchantRaw: 'Shop Example',
        merchantKey: 'shop example',
        original: { amount: 840, currency: 'CHF' },
        chf: { amount: 840, fx: null, status: 'ok' },
        batchId: 'batch-multi'
      })
    );
    decide(db, 'tx-card-a-oct', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });
    decide(db, 'tx-card-b-oct', { type: 'category', category: categoryId('snacks') }, { by: 'ui' });

    const pf = preflight(db, '2024-10');
    assert.deepEqual(
      pf.blockers.filter((row) => row.kind === 'no_coverage'),
      []
    );
  } finally {
    db.close();
  }
});

test('preflight still flags month transactions from a blank batch that does not cover the month', () => {
  const db = openStore();
  try {
    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-card-a-old',
        sha256: '9'.repeat(64),
        source: 'swisscard',
        account: 'card-a',
        fileName: 'swisscard-card-a-synthetic.csv',
        minDate: '2024-09-15',
        maxDate: '2024-09-15'
      })
    );
    insertImportBatchDates(db, 'batch-card-a-old', ['2024-09-15']);
    insertImportBatch(
      db,
      sampleBatch({
        id: 'batch-multi-sept',
        sha256: 'a'.repeat(64),
        source: 'swisscard',
        account: '',
        fileName: 'swisscard-multi-synthetic.csv',
        minDate: '2024-09-20',
        maxDate: '2024-09-20'
      })
    );
    insertImportBatchDates(db, 'batch-multi-sept', ['2024-09-20']);
    seedCategories(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-card-a-oct',
        source: 'swisscard',
        account: 'card-a',
        bookedOn: '2024-10-12',
        batchId: 'batch-multi-sept'
      })
    );
    decide(db, 'tx-card-a-oct', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });

    const pf = preflight(db, '2024-10');
    assert.deepEqual(pf.blockers, [{ kind: 'no_coverage', source: 'swisscard', account: 'card-a' }]);
  } finally {
    db.close();
  }
});

test('decide and ingest into a closed month are month_closed; after reopen the same writes succeed', async () => {
  const db = openStore();
  try {
    seedCloseableCafe(db);
    await close(db, '2024-10');

    assert.throws(
      () => decide(db, 'tx-cafe', { type: 'category', category: categoryId('snacks') }, { by: 'ui' }),
      (err: unknown) => err instanceof MonthClosedError && err.code === 'month_closed' && err.ym === '2024-10'
    );
    assert.throws(
      () => undo(db, 'tx-cafe', 0),
      (err: unknown) => err instanceof MonthClosedError
    );
    assert.throws(
      () => ackBill(db, '2024-10', 'example-rent', 'missing'),
      (err: unknown) => err instanceof MonthClosedError
    );
    await assert.rejects(
      () =>
        addManual(
          db,
          { bookedOn: '2024-10-20', merchantRaw: 'Shop Example', amount: 400 },
          FAILING_FX
        ),
      (err: unknown) => err instanceof MonthClosedError
    );
    await assert.rejects(
      () =>
        addManualEntry(
          db,
          { bookedOn: '2024-10-21', merchantRaw: 'Book Example', amount: 300 },
          FAILING_FX
        ),
      (err: unknown) => err instanceof MonthClosedError
    );

    reopen(db, '2024-10', 'fix cafe category');
    const updated = decide(
      db,
      'tx-cafe',
      { type: 'category', category: categoryId('snacks') },
      { by: 'ui', expectedRev: 0 }
    );
    assert.equal(updated.verdict.type, 'category');
    const manual = await addManual(
      db,
      { bookedOn: '2024-10-20', merchantRaw: 'Shop Example', amount: 400 },
      FAILING_FX
    );
    assert.equal(manual.chf.amount, 400);
    assert.ok(Number.isInteger(manual.chf.amount));
    decide(db, manual.id, { type: 'category', category: categoryId('snacks') }, { by: 'ui' });
  } finally {
    db.close();
  }
});

test('reopen then edit then close is version 2; reopen of open is a no-op; empty reason is rejected', async () => {
  const db = openStore();
  try {
    seedCloseableCafe(db);
    const first = await close(db, '2024-10');
    assert.equal(first.version, 1);

    assert.throws(() => reopen(db, '2024-10', ''), (err: unknown) => err instanceof EmptyReopenReasonError);
    assert.throws(
      () => reopen(db, '2024-10', '   '),
      (err: unknown) => err instanceof EmptyReopenReasonError
    );
    assert.equal(getMonth(db, '2024-10')?.state, 'closed');

    reopen(db, '2024-10', 'recategorise cafe');
    const afterFirst = getLatestMonthClose(db, '2024-10');
    assert.equal(getMonth(db, '2024-10')?.state, 'open');
    assert.equal(afterFirst?.version, 1);
    assert.equal(afterFirst?.reopenReason, 'recategorise cafe');
    assert.ok(afterFirst?.reopenedAt);

    reopen(db, '2024-10', 'ignored second reopen');
    assert.deepEqual(getLatestMonthClose(db, '2024-10'), afterFirst);

    decide(
      db,
      'tx-cafe',
      { type: 'category', category: categoryId('snacks') },
      { by: 'ui', expectedRev: 0 }
    );
    const second = await close(db, '2024-10');
    assert.equal(second.status, 'closed');
    assert.equal(second.version, 2);
    assert.notEqual(second.ledgerHash, first.ledgerHash);
    const rows = listMonthCloses(db, '2024-10');
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.version, 1);
    assert.equal(rows[0]?.reopenReason, 'recategorise cafe');
    assert.equal(rows[1]?.version, 2);
    assert.equal(rows[1]?.reopenedAt, null);
    assert.equal(getMonth(db, '2024-10')?.currentVersion, 2);

    reopen(db, '2024-11', 'never closed');
    assert.equal(getMonth(db, '2024-11'), undefined);
  } finally {
    db.close();
  }
});

test('a later bill version leaves a closed month hash unchanged', async () => {
  const db = openStore();
  try {
    insertImportBatch(db, sampleBatch());
    seedCategories(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-rent',
        bookedOn: '2024-03-03',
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
    decide(db, 'tx-rent', { type: 'exclude', reason: 'other' }, { by: 'ui' });

    const closed = await close(db, '2024-03');
    const stored = getLatestMonthClose(db, '2024-03');
    assert.equal(stored?.ledgerHash, closed.ledgerHash);
    assert.ok(Number.isInteger(stored?.total));

    upsertBill(db, {
      billId: 'example-rent',
      effectiveFrom: '2024-06',
      amount: 90000,
      category: 'living-rent',
      label: 'Example Rent',
      merchantPatterns: ['example landlord']
    });
    assert.equal(getLatestMonthClose(db, '2024-03')?.ledgerHash, closed.ledgerHash);
    const recomputed = await ledgerHash({ lines: buildLedger(resolveStoredMonth(db, '2024-03')) });
    assert.equal(recomputed, closed.ledgerHash);
  } finally {
    db.close();
  }
});

test('expectVersion mismatch is rejected; matching version closes; drift does not write', async () => {
  const db = openStore();
  try {
    seedCloseableCafe(db);
    await assert.rejects(
      () => close(db, '2024-10', { expectVersion: 3 }),
      (err: unknown) =>
        err instanceof ExpectVersionError && err.expected === 3 && err.actual === 0
    );
    assert.equal(closeCount(db), 0);
    assert.equal(monthCount(db), 0);

    const first = await close(db, '2024-10', { expectVersion: 0 });
    assert.equal(first.status, 'closed');
    assert.equal(first.version, 1);

    await assert.rejects(
      () => close(db, '2024-10', { expectVersion: 0 }),
      (err: unknown) => err instanceof ExpectVersionError && err.actual === 1
    );
    assert.equal(listMonthCloses(db, '2024-10').length, 1);

    const again = await close(db, '2024-10', { expectVersion: 1 });
    assert.equal(again.status, 'already_closed');
    assert.equal(again.version, 1);

    db.prepare('UPDATE raw_transaction SET chf_amount_cents = 2000 WHERE id = ?').run('tx-cafe');
    await assert.rejects(
      () => close(db, '2024-10'),
      (err: unknown) =>
        err instanceof CloseDriftError &&
        err.code === 'drift' &&
        err.storedHash === first.ledgerHash &&
        err.computedHash !== first.ledgerHash
    );
    assert.equal(listMonthCloses(db, '2024-10').length, 1);
    assert.equal(getLatestMonthClose(db, '2024-10')?.ledgerHash, first.ledgerHash);
  } finally {
    db.close();
  }
});

test('close creates a missing transactional month and can lock an aggregate month', async () => {
  const db = openStore();
  try {
    const empty = await close(db, '2024-08');
    assert.equal(empty.status, 'closed');
    assert.equal(empty.version, 1);
    assert.equal(getMonth(db, '2024-08')?.kind, 'transactional');
    assert.ok(Number.isInteger(getLatestMonthClose(db, '2024-08')?.total));
    assert.equal(getLatestMonthClose(db, '2024-08')?.total, 0);

    seedCategory(db, 'coffee', 'Coffee');
    saveAggregateMonth(db, { ym: '2024-07', category: 'coffee', amount: 5000 });
    const locked = await close(db, '2024-07');
    assert.equal(locked.status, 'closed');
    assert.equal(getMonth(db, '2024-07')?.kind, 'aggregate');
    assert.equal(getMonth(db, '2024-07')?.state, 'closed');
  } finally {
    db.close();
  }
});
