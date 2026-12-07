import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cents, ledgerHash, matchBills, txId, yearMonth } from '../domain/index.js';
import { openStore, type Db } from './connection.js';
import {
  listAcks,
  listBillsAsOf,
  listBillVersions,
  listCurrentBills,
  saveAck,
  toFixedAcks,
  toFixedBills,
  upsertBill,
  type BillInput
} from './repos/bill.js';
import { insertMonth } from './repos/month.js';
import { insertImportBatch, insertRawTransaction, listRawTransactions } from './repos/raw.js';
import { MonthClosedError, type ImportBatch, type RawTransaction } from './types.js';

function seedCategory(db: Db, id: string, leaf: string): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, 'Living', ?, 'need', 1, NULL)`
  ).run(id, leaf);
}

function rentInput(over: Partial<BillInput> = {}): BillInput {
  return {
    billId: 'example-rent',
    effectiveFrom: '2024-01',
    amount: 80000,
    category: 'living-rent',
    label: 'Example Rent',
    merchantPatterns: ['example landlord'],
    ...over
  };
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-1',
    sha256: 'c'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2024-10-15T12:00:00.000Z',
    minDate: '2024-10-05',
    maxDate: '2024-10-05',
    rowCount: 1,
    parseReport: '{"rows":1}'
  };
}

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
  return {
    id: 'bank1',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2024-10-05',
    merchantRaw: 'Example Landlord Inc',
    merchantKey: 'example-landlord-inc',
    merchantKeyVersion: 1,
    original: { amount: 80000, currency: 'CHF' },
    chf: { amount: 80000, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-1',
    enteredBy: 'import',
    ...over
  };
}

test('upsertBill versions a change and is a no-op when content matches', () => {
  const db = openStore();
  try {
    seedCategory(db, 'living-rent', 'Rent');
    const first = upsertBill(db, rentInput());
    assert.equal(first.version, 1);
    assert.deepEqual(listCurrentBills(db), [first]);
    assert.deepEqual(upsertBill(db, rentInput({ effectiveFrom: '2024-06', amount: 80000 })), first);
    assert.equal(listBillVersions(db, 'example-rent').length, 1);

    const second = upsertBill(db, rentInput({ effectiveFrom: '2024-06', amount: 90000 }));
    assert.equal(second.version, 2);
    assert.equal(second.effectiveFrom, '2024-06');
    assert.equal(listBillVersions(db, 'example-rent').length, 2);
    assert.equal(listCurrentBills(db)[0]?.amount, 90000);
    assert.equal(listBillsAsOf(db, '2024-03')[0]?.amount, 80000);
    assert.equal(listBillsAsOf(db, '2024-06')[0]?.amount, 90000);
  } finally {
    db.close();
  }
});

test('fixed_bill foreign keys reject a missing category', () => {
  const db = openStore();
  try {
    assert.throws(() => upsertBill(db, rentInput()), /FOREIGN KEY constraint failed/);
  } finally {
    db.close();
  }
});

test('a matching charge is covered and is not inserted as a raw_transaction', () => {
  const db = openStore();
  try {
    seedCategory(db, 'living-rent', 'Rent');
    insertImportBatch(db, sampleBatch());
    const raw = insertRawTransaction(db, sampleRaw());
    upsertBill(db, rentInput({ effectiveFrom: '2024-10' }));
    const month = yearMonth('2024-10');
    const got = matchBills(
      month,
      toFixedBills(listBillVersions(db)),
      [{ id: txId(raw.id), merchant: raw.merchantRaw, amount: cents(raw.chf.amount) }],
      []
    );
    assert.deepEqual(got.coverage, [{ txId: txId(raw.id), billId: 'example-rent' }]);
    assert.equal(got.lines[0]?.lineId, 'fixed:example-rent:2024-10');
    assert.equal(got.lines[0]?.amount, 80000);
    const raws = listRawTransactions(db);
    assert.equal(raws.length, 1);
    assert.equal(raws[0]?.source, 'neon');
    assert.deepEqual(raws[0], raw);
    const fake = db.prepare(`SELECT COUNT(*) AS n FROM raw_transaction WHERE source = 'fixed'`).get() as {
      n: number;
    };
    assert.equal(fake.n, 0);
  } finally {
    db.close();
  }
});

test('acks persist and suppress matchBills flags', () => {
  const db = openStore();
  try {
    seedCategory(db, 'living-rent', 'Rent');
    upsertBill(db, rentInput());
    const month = yearMonth('2024-10');
    const bills = toFixedBills(listBillVersions(db));
    assert.deepEqual(matchBills(month, bills, [], []).flags, [
      { billId: 'example-rent', kind: 'missing' }
    ]);
    saveAck(db, {
      month: '2024-10',
      billId: 'example-rent',
      kind: 'missing',
      decidedAt: '2024-10-20T08:00:00.000Z'
    });
    assert.equal(listAcks(db, '2024-10').length, 1);
    assert.deepEqual(matchBills(month, bills, [], toFixedAcks(listAcks(db, '2024-10'))).flags, []);

    const changedTx = [
      { id: txId('bank1'), merchant: 'Example Landlord Inc', amount: cents(84000) }
    ];
    assert.deepEqual(matchBills(month, bills, changedTx, []).flags, [
      { billId: 'example-rent', kind: 'fixed_changed' }
    ]);
    saveAck(db, {
      month: '2024-10',
      billId: 'example-rent',
      kind: 'fixed_changed',
      decidedAt: '2024-10-21T08:00:00.000Z'
    });
    assert.deepEqual(
      matchBills(month, bills, changedTx, toFixedAcks(listAcks(db, '2024-10'))).flags,
      []
    );
  } finally {
    db.close();
  }
});

test('editing a bill leaves an earlier month matchBills hash unchanged', async () => {
  const db = openStore();
  try {
    seedCategory(db, 'living-rent', 'Rent');
    upsertBill(db, rentInput({ effectiveFrom: '2024-01', amount: 80000 }));
    const txs = [{ id: txId('bank1'), merchant: 'Example Landlord Inc', amount: cents(80000) }];
    const month = yearMonth('2024-03');
    const first = matchBills(month, toFixedBills(listBillVersions(db)), txs, []);
    const hash1 = await ledgerHash({ lines: first.lines, coverage: first.coverage });

    upsertBill(db, rentInput({ effectiveFrom: '2024-06', amount: 90000 }));
    const second = matchBills(month, toFixedBills(listBillsAsOf(db, '2024-03')), txs, []);
    assert.deepEqual(second, first);
    assert.equal(await ledgerHash({ lines: second.lines, coverage: second.coverage }), hash1);
    const allVersions = matchBills(month, toFixedBills(listBillVersions(db)), txs, []);
    assert.deepEqual(allVersions, first);

    const june = matchBills(yearMonth('2024-06'), toFixedBills(listBillVersions(db)), txs, []);
    assert.equal(june.lines[0]?.amount, 90000);
  } finally {
    db.close();
  }
});

test('upsertBill refuses an effectiveFrom that would recalculate a closed month', () => {
  const db = openStore();
  try {
    seedCategory(db, 'living-rent', 'Rent');
    upsertBill(db, rentInput({ effectiveFrom: '2024-01', amount: 80000 }));
    insertMonth(db, {
      ym: '2024-03',
      kind: 'transactional',
      state: 'closed',
      currentVersion: 1
    });
    const before = matchBills(
      yearMonth('2024-03'),
      toFixedBills(listBillsAsOf(db, '2024-03')),
      [],
      []
    );
    assert.throws(
      () => upsertBill(db, rentInput({ effectiveFrom: '2024-03', amount: 90000 })),
      (err: unknown) => err instanceof MonthClosedError && err.ym === '2024-03'
    );
    assert.throws(
      () => upsertBill(db, rentInput({ effectiveFrom: '2024-02', amount: 90000 })),
      (err: unknown) => err instanceof MonthClosedError
    );
    const after = matchBills(
      yearMonth('2024-03'),
      toFixedBills(listBillsAsOf(db, '2024-03')),
      [],
      []
    );
    assert.deepEqual(after, before);
    const later = upsertBill(db, rentInput({ effectiveFrom: '2024-04', amount: 90000 }));
    assert.equal(later.version, 2);
    assert.equal(listBillsAsOf(db, '2024-03')[0]?.amount, 80000);
  } finally {
    db.close();
  }
});

test('paidBackCents versions like amount and does not change matchBills lines', () => {
  const db = openStore();
  try {
    seedCategory(db, 'living-rent', 'Rent');
    const first = upsertBill(db, rentInput({ amount: 300000 }));
    assert.equal(first.paidBackCents, 0);
    assert.equal(first.version, 1);
    const second = upsertBill(db, rentInput({ effectiveFrom: '2024-06', amount: 300000, paidBackCents: 180000 }));
    assert.equal(second.version, 2);
    assert.equal(second.paidBackCents, 180000);
    assert.equal(listBillsAsOf(db, '2024-03')[0]?.paidBackCents, 0);
    assert.equal(listBillsAsOf(db, '2024-06')[0]?.paidBackCents, 180000);
    const asOf = listBillsAsOf(db, '2024-06')[0]!;
    const bills = toFixedBills([asOf]);
    const got = matchBills(
      yearMonth('2024-06'),
      bills,
      [{ id: txId('bank1'), merchant: 'Example Landlord Inc', amount: cents(300000) }],
      []
    );
    assert.equal(got.lines[0]?.amount, 300000);
    assert.deepEqual(got.flags, []);
    assert.deepEqual(upsertBill(db, rentInput({ effectiveFrom: '2024-07', amount: 300000, paidBackCents: 180000 })), second);
  } finally {
    db.close();
  }
});

test('share fraction stores owner share and matches the full charge', () => {
  const db = openStore();
  try {
    seedCategory(db, 'living-rent', 'Rent');
    seedCategory(db, 'tech-phone', 'Phone');
    const stored = upsertBill(db, {
      billId: 'example-family-music',
      effectiveFrom: '2024-10',
      amount: 400,
      category: 'tech-phone',
      label: 'Example Family Music',
      merchantPatterns: ['example music family'],
      shareOf: { numerator: 1, denominator: 5 },
      group: 'apps'
    });
    assert.equal(stored.shareNumerator, 1);
    assert.equal(stored.shareDenominator, 5);
    assert.equal(stored.group, 'apps');
    const bills = toFixedBills(listCurrentBills(db)).filter((row) => row.billId === 'example-family-music');
    const got = matchBills(
      yearMonth('2024-10'),
      bills,
      [{ id: txId('bank1'), merchant: 'Example Music Family Plan', amount: cents(2000) }],
      []
    );
    assert.equal(got.lines[0]?.amount, 400);
    assert.deepEqual(got.coverage, [{ txId: txId('bank1'), billId: 'example-family-music' }]);
    assert.deepEqual(got.flags, []);
  } finally {
    db.close();
  }
});
