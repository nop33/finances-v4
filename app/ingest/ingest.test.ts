import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore, type Db } from '../store/connection.js';
import {
  getDecision,
  getFxRate,
  getImportBatch,
  getRawTransaction,
  listFxMissing,
  listImportBatchDates,
  listRawTransactions,
  MonthIsAggregateError,
  saveAggregateMonth,
  saveDecision
} from '../store/index.js';
import { assignIds, assignTxId } from './ids.js';
import { parseExport } from '../parsers/index.js';
import { addManualEntry, fillMissingFx, ingestFile, ingestFiles, type FxPort, type IngestFile } from './service.js';

process.env.HISTORY_START = '2000-01';

const FAILING_FX: FxPort = { async getRate() { return null; } };
const EUR_95: FxPort = {
  async getRate(_date, currency) {
    return currency === 'EUR' ? 0.95 : null;
  }
};

function neonCell(merchant: string): string {
  if (/[\n";]/.test(merchant)) return `"${merchant.replace(/"/g, '""')}"`;
  return merchant;
}

function neon(rows: Array<[string, string, string]>): string {
  const header =
    '"Date";"Amount";"Original amount";"Original currency";"Exchange rate";"Description";"Subject";"Category"';
  const body = rows.map(
    ([date, amount, merchant]) =>
      `${date};${amount};${amount};CHF;1.00;${neonCell(merchant)};item;Food`
  );
  return [header, ...body].join('\n');
}

function splitwise(description: string): string {
  return [
    'Date,Description,Category,Cost,Currency,Alex Example,Friend Example',
    `2024-10-15,${description},Food,10.00,CHF,5.00,-5.00`
  ].join('\n');
}

function swisscard(
  rows: Array<{
    date: string;
    merchant: string;
    card?: string;
    currency?: string;
    amount: string;
    dc?: string;
    status?: string;
  }>
): string {
  const header = 'Transaction date,Description,Merchant,Card number,Currency,Amount,Debit/Credit,Status';
  const body = rows.map((row) =>
    [
      row.date,
      'item',
      row.merchant,
      row.card ?? '5555',
      row.currency ?? 'CHF',
      row.amount,
      row.dc ?? 'Debit',
      row.status ?? 'Posted'
    ].join(',')
  );
  return [header, ...body].join('\n');
}

function cembra(lines: string[]): string {
  return [
    'Account number,Credit Card,Booking date,Merchant,Description,Type,Amount (CHF)',
    ...lines
  ].join('\n');
}

function file(name: string, text: string): IngestFile {
  return { name, bytes: Buffer.from(text) };
}

function closeMonth(db: Db, ym: string): void {
  db.prepare(
    `INSERT INTO month (ym, kind, state, current_version) VALUES (?, 'transactional', 'closed', 0)`
  ).run(ym);
}

function seedCategory(db: Db): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES ('coffee', 'Food', 'Coffee', 'want', 1, NULL)`
  ).run();
}

function countRaw(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM raw_transaction').get() as { n: number }).n;
}

function countBatches(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM import_batch').get() as { n: number }).n;
}

test('quoted newline merchants collapse and match the flattened equivalent', async () => {
  const db = openStore();
  try {
    const splitNewline = await ingestFiles(
      db,
      [
        {
          name: 'splitwise-newline.csv',
          bytes: Buffer.from(splitwise('"Cafe\nExample"')),
          me: 'Alex Example'
        }
      ],
      FAILING_FX
    );
    assert.equal(splitNewline[0]?.status, 'accepted', JSON.stringify(splitNewline[0]));
    const split = listRawTransactions(db).find((tx) => tx.source === 'splitwise');
    assert.ok(split);
    assert.equal(split.merchantRaw, 'Cafe Example');
    assert.equal(split.merchantKey, 'Cafe Example');
    assert.equal(split.merchantRaw.includes('\n'), false);

    const splitFlat = await ingestFiles(
      db,
      [
        {
          name: 'splitwise-flat.csv',
          bytes: Buffer.from(splitwise('Cafe Example')),
          me: 'Alex Example'
        }
      ],
      FAILING_FX
    );
    assert.equal(splitFlat[0]?.status, 'accepted');
    if (splitFlat[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(splitFlat[0].new, 0);
    assert.equal(splitFlat[0].unchanged, 1);
    assert.equal(listRawTransactions(db).filter((tx) => tx.source === 'splitwise').length, 1);
    assert.equal(listRawTransactions(db).find((tx) => tx.source === 'splitwise')?.id, split.id);

    const neonNewline = await ingestFiles(
      db,
      [{ name: 'neon-newline.csv', bytes: Buffer.from(neon([['2024-10-15', '-12.34', 'Cafe\nExample']])) }],
      FAILING_FX
    );
    assert.equal(neonNewline[0]?.status, 'accepted', JSON.stringify(neonNewline[0]));
    const cafe = listRawTransactions(db).find((tx) => tx.source === 'neon');
    assert.ok(cafe);
    assert.equal(cafe.merchantRaw, 'Cafe Example');
    assert.equal(cafe.merchantKey, 'Cafe Example');

    const neonFlat = await ingestFiles(
      db,
      [{ name: 'neon-flat.csv', bytes: Buffer.from(neon([['2024-10-15', '-12.34', 'Cafe Example']])) }],
      FAILING_FX
    );
    assert.equal(neonFlat[0]?.status, 'accepted');
    if (neonFlat[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(neonFlat[0].new, 0);
    assert.equal(neonFlat[0].unchanged, 1);
    assert.equal(listRawTransactions(db).find((tx) => tx.source === 'neon')?.id, cafe.id);
  } finally {
    db.close();
  }
});

test('same file twice is duplicate_batch with zero writes', async () => {
  const db = openStore();
  try {
    const f = file('neon-a.csv', neon([['2024-10-15', '-12.34', 'Cafe Example']]));
    const first = await ingestFiles(db, [f], FAILING_FX);
    assert.equal(first[0]?.status, 'accepted');
    if (first[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(first[0].new, 1);
    const n = countRaw(db);
    const b = countBatches(db);
    const second = await ingestFiles(db, [f], FAILING_FX);
    assert.equal(second[0]?.status, 'duplicate_batch');
    assert.equal(countRaw(db), n);
    assert.equal(countBatches(db), b);
  } finally {
    db.close();
  }
});

test('overlapping exports upsert by TxId and keep decisions on unchanged ids', async () => {
  const db = openStore();
  try {
    seedCategory(db);
    const firstFile = file(
      'neon-oct.csv',
      neon([
        ['2024-10-15', '-12.34', 'Cafe Example'],
        ['2024-10-16', '-8.00', 'Shop Example']
      ])
    );
    const first = await ingestFiles(db, [firstFile], FAILING_FX);
    assert.equal(first[0]?.status, 'accepted');
    if (first[0]?.status !== 'accepted') throw new Error('expected accepted');
    const cafe = listRawTransactions(db).find((tx) => tx.merchantRaw === 'Cafe Example');
    assert.ok(cafe);
    const decision = saveDecision(db, {
      txId: cafe.id,
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2024-10-20T08:00:00.000Z',
      decidedBy: 'ui'
    });
    const overlap = file(
      'neon-oct-plus.csv',
      neon([
        ['2024-10-15', '-12.34', 'Cafe Example'],
        ['2024-10-16', '-8.00', 'Shop Example'],
        ['2024-10-17', '-3.50', 'Book Example']
      ])
    );
    const second = await ingestFiles(db, [overlap], FAILING_FX);
    assert.equal(second[0]?.status, 'accepted');
    if (second[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(second[0].new, 1);
    assert.equal(second[0].unchanged, 2);
    assert.equal(second[0].updated, 0);
    assert.equal(getDecision(db, cafe.id)?.rev, decision.rev);
    assert.deepEqual(getDecision(db, cafe.id)?.verdict, { type: 'category', category: 'coffee' });
    assert.equal(countRaw(db), 3);
  } finally {
    db.close();
  }
});

test('re-sorted export of the same rows keeps the same TxIds', async () => {
  const db = openStore();
  try {
    const a = cembra([
      '1234567890,1111,15-10-2024,Cafe Example,Coffee,Debit,12.34',
      '1234567890,1111,16-10-2024,Shop Example,Tea,Debit,8.00'
    ]);
    const b = cembra([
      '1234567890,1111,16-10-2024,Shop Example,Tea,Debit,8.00',
      '1234567890,1111,15-10-2024,Cafe Example,Coffee,Debit,12.34'
    ]);
    await ingestFiles(db, [file('cembra-a.csv', a)], FAILING_FX);
    const ids = listRawTransactions(db).map((tx) => tx.id).sort();
    const parsedA = parseExport(a);
    const parsedB = parseExport(b);
    const idsA = (await assignIds(parsedA)).map((item) => item.id).sort();
    const idsB = (await assignIds(parsedB)).map((item) => item.id).sort();
    assert.deepEqual(idsA, idsB);
    assert.deepEqual(ids, idsA);
  } finally {
    db.close();
  }
});

test('two identical same-day purchases are both kept with distinct ids', async () => {
  const db = openStore();
  try {
    const csv = cembra([
      '1234567890,1111,15-10-2024,Cafe Example,Coffee,Debit,12.34',
      '1234567890,1111,15-10-2024,Cafe Example,Coffee,Debit,12.34'
    ]);
    const result = await ingestFiles(db, [file('cembra-dup.csv', csv)], FAILING_FX);
    assert.equal(result[0]?.status, 'accepted');
    if (result[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(result[0].new, 2);
    const rows = listRawTransactions(db);
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0]?.id, rows[1]?.id);
    const assigned = await assignIds(parseExport(csv));
    assert.equal(assigned[0]?.ordinal, 1);
    assert.equal(assigned[1]?.ordinal, 2);
    assert.notEqual(assigned[0]?.id, assigned[0]?.row.fingerprint);
    assert.notEqual(assigned[1]?.id, assigned[1]?.row.fingerprint);
  } finally {
    db.close();
  }
});

test('FX failure stores fx_missing and fillMissingFx fills from the port', async () => {
  const db = openStore();
  try {
    const csv = swisscard([
      { date: '01.10.2024', merchant: 'Hotel Example', currency: 'EUR', amount: '95.00' }
    ]);
    const first = await ingestFile(db, file('swisscard-eur.csv', csv), FAILING_FX);
    assert.equal(first.status, 'accepted');
    const tx = listRawTransactions(db)[0];
    assert.ok(tx);
    assert.equal(tx.original.currency, 'EUR');
    assert.equal(tx.original.amount, 9500);
    assert.equal(tx.chf.status, 'fx_missing');
    assert.equal(tx.chf.amount, 0);
    assert.equal(listFxMissing(db).length, 1);

    const filled = await fillMissingFx(db, EUR_95);
    assert.equal(filled.filled, 1);
    assert.equal(filled.stillMissing, 0);
    const after = getRawTransaction(db, tx.id);
    assert.equal(after?.chf.status, 'ok');
    assert.equal(after?.chf.amount, 10000);
    assert.equal(after?.chf.fx?.rate, 0.95);
    assert.equal(after?.chf.fx?.asOf, '2024-10-01');
    assert.equal(getFxRate(db, '2024-10-01', 'EUR')?.rateFromChf, 0.95);
  } finally {
    db.close();
  }
});

test('fillMissingFx uses a cached rate without calling the port', async () => {
  const db = openStore();
  try {
    const csv = swisscard([
      { date: '01.10.2024', merchant: 'Hotel Example', currency: 'EUR', amount: '95.00' }
    ]);
    await ingestFile(db, file('swisscard-eur.csv', csv), FAILING_FX);
    db.prepare(
      `INSERT INTO fx_rate (date, currency, rate_from_chf, fetched_at)
       VALUES ('2024-10-01', 'EUR', 0.95, '2024-10-02T00:00:00.000Z')`
    ).run();
    let called = 0;
    const filled = await fillMissingFx(db, {
      async getRate() {
        called++;
        return null;
      }
    });
    assert.equal(called, 0);
    assert.equal(filled.filled, 1);
    assert.equal(listRawTransactions(db)[0]?.chf.amount, 10000);
  } finally {
    db.close();
  }
});

test('a later ingestFiles of any file retries missing FX', async () => {
  const db = openStore();
  try {
    const eur = file(
      'swisscard-eur.csv',
      swisscard([{ date: '01.10.2024', merchant: 'Hotel Example', currency: 'EUR', amount: '95.00' }])
    );
    await ingestFile(db, eur, FAILING_FX);
    assert.equal(listFxMissing(db).length, 1);
    const other = file('neon-b.csv', neon([['2024-11-01', '-4.00', 'Cafe Example']]));
    await ingestFiles(db, [other], EUR_95);
    assert.equal(listFxMissing(db).length, 0);
    const hotel = listRawTransactions(db).find((tx) => tx.merchantRaw === 'Hotel Example');
    assert.equal(hotel?.chf.amount, 10000);
  } finally {
    db.close();
  }
});

test('a malformed file is rejected whole and writes no rows', async () => {
  const db = openStore();
  try {
    const bad = file(
      'neon-bad.csv',
      neon([
        ['2024-10-15', '-12.34', 'Cafe Example'],
        ['2024-13-40', '-1.00', 'Shop Example']
      ])
    );
    const result = await ingestFiles(db, [bad], FAILING_FX);
    assert.equal(result[0]?.status, 'rejected');
    if (result[0]?.status !== 'rejected') throw new Error('expected rejected');
    assert.equal(result[0].error.row, 3);
    assert.equal(countRaw(db), 0);
    assert.equal(countBatches(db), 0);
  } finally {
    db.close();
  }
});

test('closed-month rows are written like any other month', async () => {
  const db = openStore();
  try {
    closeMonth(db, '2024-10');
    const f = file(
      'neon-mixed.csv',
      neon([
        ['2024-10-15', '-12.34', 'Cafe Example'],
        ['2024-11-02', '-8.00', 'Shop Example']
      ])
    );
    const result = await ingestFiles(db, [f], FAILING_FX);
    assert.equal(result[0]?.status, 'accepted');
    if (result[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(result[0].rejected_closed_month, 0);
    assert.equal(result[0].new, 2);
    const rows = listRawTransactions(db);
    assert.equal(rows.length, 2);
    assert.equal(
      rows.map((row) => row.merchantRaw).sort().join(','),
      'Cafe Example,Shop Example'
    );
    assert.equal(listImportBatchDates(db, result[0].batchId).includes('2024-10-15'), true);
  } finally {
    db.close();
  }
});

test('pending posted match updates the existing row in place and keeps the decision', async () => {
  const db = openStore();
  try {
    seedCategory(db);
    const pending = file(
      'swisscard-pending.csv',
      swisscard([{ date: '02.10.2024', merchant: 'Cafe Example', amount: '12.50', status: 'Pending' }])
    );
    await ingestFiles(db, [pending], FAILING_FX);
    const pendingTx = listRawTransactions(db)[0];
    assert.ok(pendingTx?.pending);
    saveDecision(db, {
      txId: pendingTx.id,
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2024-10-03T08:00:00.000Z',
      decidedBy: 'ui'
    });
    const posted = file(
      'swisscard-posted.csv',
      swisscard([{ date: '04.10.2024', merchant: 'Cafe Example', amount: '12.50', status: 'Posted' }])
    );
    await ingestFiles(db, [posted], FAILING_FX);
    const rows = listRawTransactions(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.pending, false);
    assert.equal(rows[0]?.bookedOn, '2024-10-04');
    assert.equal(rows[0]?.id, pendingTx.id);
    assert.deepEqual(getDecision(db, pendingTx.id)?.verdict, { type: 'category', category: 'coffee' });
  } finally {
    db.close();
  }
});

test('pending rows too far apart are not reconciled', async () => {
  const db = openStore();
  try {
    await ingestFiles(
      db,
      [
        file(
          'swisscard-pending.csv',
          swisscard([{ date: '01.10.2024', merchant: 'Cafe Example', amount: '12.50', status: 'Pending' }])
        )
      ],
      FAILING_FX
    );
    await ingestFiles(
      db,
      [
        file(
          'swisscard-posted.csv',
          swisscard([{ date: '12.10.2024', merchant: 'Cafe Example', amount: '12.50', status: 'Posted' }])
        )
      ],
      FAILING_FX
    );
    const rows = listRawTransactions(db);
    assert.equal(rows.length, 2);
    assert.ok(rows.some((tx) => tx.pending && tx.bookedOn === '2024-10-01'));
    assert.ok(rows.some((tx) => !tx.pending && tx.bookedOn === '2024-10-12'));
  } finally {
    db.close();
  }
});

test('posted row with renamed merchant supersedes the unique pending charge', async () => {
  const db = openStore();
  try {
    seedCategory(db);
    const pending = file(
      'swisscard-pending.csv',
      swisscard([{ date: '01.10.2024', merchant: 'Shop AG', amount: '59.00', status: 'Pending' }])
    );
    await ingestFiles(db, [pending], FAILING_FX);
    const pendingTx = listRawTransactions(db)[0];
    assert.ok(pendingTx?.pending);
    saveDecision(db, {
      txId: pendingTx.id,
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2024-10-02T08:00:00.000Z',
      decidedBy: 'ui'
    });
    const posted = await ingestFiles(
      db,
      [
        file(
          'swisscard-posted.csv',
          swisscard([{ date: '01.10.2024', merchant: 'Shop.ch', amount: '59.00', status: 'Posted' }])
        )
      ],
      FAILING_FX
    );
    assert.equal(posted[0]?.status, 'accepted');
    if (posted[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(posted[0].new, 0);
    assert.equal(posted[0].updated, 1);
    assert.equal(posted[0].disappeared, 0);
    const rows = listRawTransactions(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.id, pendingTx.id);
    assert.equal(rows[0]?.pending, false);
    assert.equal(rows[0]?.merchantRaw, 'Shop.ch');
    assert.equal(rows[0]?.bookedOn, '2024-10-01');
    assert.deepEqual(getDecision(db, pendingTx.id)?.verdict, { type: 'category', category: 'coffee' });
  } finally {
    db.close();
  }
});

test('two identical pending charges plus one posted are not auto-merged', async () => {
  const db = openStore();
  try {
    await ingestFiles(
      db,
      [
        file(
          'swisscard-pending.csv',
          swisscard([
            { date: '01.10.2024', merchant: 'Shop AG', amount: '59.00', status: 'Pending' },
            { date: '01.10.2024', merchant: 'Shop AG', amount: '59.00', status: 'Pending' }
          ])
        )
      ],
      FAILING_FX
    );
    const pendingRows = listRawTransactions(db);
    assert.equal(pendingRows.length, 2);
    assert.ok(pendingRows.every((tx) => tx.pending));
    assert.notEqual(pendingRows[0]?.id, pendingRows[1]?.id);
    const posted = await ingestFiles(
      db,
      [
        file(
          'swisscard-posted.csv',
          swisscard([{ date: '01.10.2024', merchant: 'Shop.ch', amount: '59.00', status: 'Posted' }])
        )
      ],
      FAILING_FX
    );
    assert.equal(posted[0]?.status, 'accepted');
    if (posted[0]?.status !== 'accepted') throw new Error('expected accepted');
    const rows = listRawTransactions(db);
    assert.equal(rows.length, 3);
    assert.equal(rows.filter((tx) => tx.pending).length, 2);
    assert.equal(rows.filter((tx) => !tx.pending).length, 1);
    assert.ok(rows.some((tx) => !tx.pending && tx.merchantRaw === 'Shop.ch'));
    assert.ok(pendingRows.every((tx) => rows.some((row) => row.id === tx.id && row.pending)));
  } finally {
    db.close();
  }
});

test('posted row with the same amount on a different account is not merged', async () => {
  const db = openStore();
  try {
    await ingestFiles(
      db,
      [
        file(
          'swisscard-pending.csv',
          swisscard([{ date: '01.10.2024', merchant: 'Shop AG', amount: '59.00', card: '5555', status: 'Pending' }])
        )
      ],
      FAILING_FX
    );
    const pendingTx = listRawTransactions(db)[0];
    assert.ok(pendingTx?.pending);
    await ingestFiles(
      db,
      [
        file(
          'swisscard-posted.csv',
          swisscard([{ date: '01.10.2024', merchant: 'Shop.ch', amount: '59.00', card: '4444', status: 'Posted' }])
        )
      ],
      FAILING_FX
    );
    const rows = listRawTransactions(db);
    assert.equal(rows.length, 2);
    const original = rows.find((tx) => tx.id === pendingTx.id);
    assert.equal(original?.pending, true);
    assert.equal(original?.merchantRaw, 'Shop AG');
    assert.equal(original?.account, '5555');
    const other = rows.find((tx) => tx.id !== pendingTx.id);
    assert.equal(other?.pending, false);
    assert.equal(other?.merchantRaw, 'Shop.ch');
    assert.equal(other?.account, '4444');
  } finally {
    db.close();
  }
});

test('overlapping export reports rows that disappeared from the shared dates', async () => {
  const db = openStore();
  try {
    await ingestFiles(
      db,
      [
        file(
          'neon-both.csv',
          neon([
            ['2024-10-15', '-12.34', 'Cafe Example'],
            ['2024-10-15', '-8.00', 'Shop Example']
          ])
        )
      ],
      FAILING_FX
    );
    const second = await ingestFiles(
      db,
      [
        file(
          'neon-shop-only.csv',
          neon([
            ['2024-10-15', '-8.00', 'Shop Example'],
            ['2024-10-16', '-3.00', 'Book Example']
          ])
        )
      ],
      FAILING_FX
    );
    assert.equal(second[0]?.status, 'accepted');
    if (second[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(second[0].disappeared, 1);
    assert.equal(second[0].new, 1);
    assert.equal(second[0].unchanged, 1);
    assert.ok(listRawTransactions(db).some((tx) => tx.merchantRaw === 'Cafe Example'));
  } finally {
    db.close();
  }
});

test('addManualEntry writes a CHF fact with enteredBy manual and a stable id', async () => {
  const db = openStore();
  try {
    const tx = await addManualEntry(
      db,
      {
        source: 'twint',
        account: 'twint',
        bookedOn: '2024-10-15',
        merchantRaw: 'Cafe Example',
        description: 'coffee',
        amount: 650
      },
      FAILING_FX
    );
    assert.equal(tx.enteredBy, 'manual');
    assert.equal(tx.batchId, null);
    assert.equal(tx.original.amount, 650);
    assert.equal(tx.original.currency, 'CHF');
    assert.equal(tx.chf.status, 'ok');
    assert.equal(tx.chf.amount, 650);
    const again = await assignTxId(
      {
        source: 'twint',
        account: 'twint',
        bookedOn: '2024-10-15',
        merchantRaw: 'Cafe Example',
        amount: 650,
        currency: 'CHF'
      },
      1
    );
    assert.equal(tx.id, again);
    const second = await addManualEntry(
      db,
      {
        source: 'twint',
        account: 'twint',
        bookedOn: '2024-10-15',
        merchantRaw: 'Cafe Example',
        amount: 650
      },
      FAILING_FX
    );
    assert.notEqual(second.id, tx.id);
  } finally {
    db.close();
  }
});

test('addManualEntry uses item as merchant when merchant is omitted', async () => {
  const db = openStore();
  try {
    const tx = await addManualEntry(
      db,
      {
        source: 'cash',
        bookedOn: '2024-10-18',
        item: 'Coffee',
        amount: 450
      },
      FAILING_FX
    );
    assert.equal(tx.source, 'cash');
    assert.equal(tx.merchantRaw, 'Coffee');
    assert.equal(tx.description, undefined);
    assert.equal(tx.enteredBy, 'manual');
    assert.equal(tx.original.amount, 450);
  } finally {
    db.close();
  }
});

test('addManualEntry keeps merchant as title and item as description', async () => {
  const db = openStore();
  try {
    const tx = await addManualEntry(
      db,
      {
        source: 'twint',
        bookedOn: '2024-10-18',
        item: 'Haircut',
        merchantRaw: 'Salon Example',
        amount: 3500
      },
      FAILING_FX
    );
    assert.equal(tx.merchantRaw, 'Salon Example');
    assert.equal(tx.description, 'Haircut');
  } finally {
    db.close();
  }
});

test('mojibake is repaired before id assignment', async () => {
  const db = openStore();
  try {
    const merchant = Buffer.from('Café Example', 'utf8').toString('latin1');
    const csv = neon([['2024-10-15', '-12.34', merchant]]);
    await ingestFiles(db, [file('neon-mojibake.csv', csv)], FAILING_FX);
    const tx = listRawTransactions(db)[0];
    assert.equal(tx?.merchantRaw, 'Café Example');
    const expected = await assignTxId(
      {
        source: 'neon',
        account: '',
        bookedOn: '2024-10-15',
        merchantRaw: 'Café Example',
        amount: 1234,
        currency: 'CHF'
      },
      1
    );
    assert.equal(tx?.id, expected);
  } finally {
    db.close();
  }
});

test('CHF rows are ok with no fx and do not call the port', async () => {
  const db = openStore();
  try {
    let called = 0;
    const fx: FxPort = {
      async getRate() {
        called++;
        return 0.95;
      }
    };
    await ingestFiles(db, [file('neon-chf.csv', neon([['2024-10-15', '-12.34', 'Cafe Example']]))], fx);
    assert.equal(called, 0);
    const tx = listRawTransactions(db)[0];
    assert.equal(tx?.chf.status, 'ok');
    assert.equal(tx?.chf.fx, null);
    assert.equal(tx?.chf.amount, 1234);
  } finally {
    db.close();
  }
});

test('existing filled FX is not overwritten on a no-change upsert', async () => {
  const db = openStore();
  try {
    const csv = swisscard([
      { date: '01.10.2024', merchant: 'Hotel Example', currency: 'EUR', amount: '95.00' }
    ]);
    await ingestFile(db, file('swisscard-eur.csv', csv), EUR_95);
    const first = listRawTransactions(db)[0];
    assert.equal(first?.chf.amount, 10000);
    const other = swisscard([
      { date: '01.10.2024', merchant: 'Hotel Example', currency: 'EUR', amount: '95.00' },
      { date: '02.10.2024', merchant: 'Cafe Example', amount: '4.00' }
    ]);
    const fx: FxPort = {
      async getRate(_date, currency) {
        return currency === 'EUR' ? 0.5 : null;
      }
    };
    const result = await ingestFile(db, file('swisscard-eur-2.csv', other), fx);
    assert.equal(result.status, 'accepted');
    if (result.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(result.unchanged, 1);
    assert.equal(getRawTransaction(db, first!.id)?.chf.fx?.rate, 0.95);
    assert.equal(getRawTransaction(db, first!.id)?.chf.amount, 10000);
  } finally {
    db.close();
  }
});

test('ingest into an aggregate month is month_is_aggregate and writes nothing', async () => {
  const db = openStore();
  try {
    seedCategory(db);
    saveAggregateMonth(db, { ym: '2024-09', category: 'coffee', amount: 5000 });
    await assert.rejects(
      () => ingestFile(db, file('neon-sep.csv', neon([['2024-09-15', '-4.00', 'Cafe Example']])), FAILING_FX),
      (err: unknown) => err instanceof MonthIsAggregateError && err.ym === '2024-09'
    );
    assert.equal(countRaw(db), 0);
    assert.equal(countBatches(db), 0);
  } finally {
    db.close();
  }
});

function splitwiseRows(rows: Array<[string, string, string]>): string {
  const header = 'Date,Description,Category,Cost,Currency,Alex Example,Friend Example';
  const body = rows.map(([date, desc, me]) => `${date},${desc},Food,10.00,CHF,${me},-${me}`);
  return [header, ...body].join('\n');
}

async function withHistoryStart<T>(ym: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.HISTORY_START;
  process.env.HISTORY_START = ym;
  try {
    return await fn();
  } finally {
    process.env.HISTORY_START = prev;
  }
}

test('ingest skips rows before HISTORY_START and counts them', async () => {
  await withHistoryStart('2026-10', async () => {
    const db = openStore();
    try {
      const f = file(
        'neon-mixed.csv',
        neon([
          ['2019-06-15', '-12.34', 'Cafe Example'],
          ['2026-09-30', '-8.00', 'Shop Example'],
          ['2026-10-01', '-4.00', 'Book Example']
        ])
      );
      const result = await ingestFile(db, f, FAILING_FX);
      assert.equal(result.status, 'accepted');
      if (result.status !== 'accepted') throw new Error('expected accepted');
      assert.equal(result.skipped_before_history, 2);
      assert.equal(result.new, 1);
      const rows = listRawTransactions(db);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.merchantRaw, 'Book Example');
      assert.equal(rows[0]?.bookedOn, '2026-10-01');
      const batch = getImportBatch(db, result.batchId);
      assert.ok(batch?.parseReport);
      const report = JSON.parse(batch.parseReport) as { skipped_before_history: number; new: number };
      assert.equal(report.skipped_before_history, 2);
      assert.equal(report.new, 1);
      assert.equal(listImportBatchDates(db, result.batchId).includes('2019-06-15'), false);
      assert.deepEqual(listImportBatchDates(db, result.batchId), ['2026-10-01']);
    } finally {
      db.close();
    }
  });
});

test('Splitwise all-time CSV skips rows before HISTORY_START at ingest, not in the parser', async () => {
  await withHistoryStart('2026-10', async () => {
    const db = openStore();
    try {
      const csv = splitwiseRows([
        ['2019-06-04', 'Dinner Example', '5.00'],
        ['2026-10-12', 'Lunch Example', '8.00']
      ]);
      const result = await ingestFile(
        db,
        { name: 'splitwise-synthetic.csv', bytes: Buffer.from(csv), me: 'Alex Example' },
        FAILING_FX
      );
      assert.equal(result.status, 'accepted');
      if (result.status !== 'accepted') throw new Error('expected accepted');
      assert.equal(result.skipped_before_history, 1);
      assert.equal(result.new, 1);
      const rows = listRawTransactions(db);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.source, 'splitwise');
      assert.equal(rows[0]?.merchantRaw, 'Lunch Example');
    } finally {
      db.close();
    }
  });
});

test('manual entries before HISTORY_START are still written', async () => {
  await withHistoryStart('2026-10', async () => {
    const db = openStore();
    try {
      const tx = await addManualEntry(
        db,
        {
          source: 'twint',
          account: 'twint',
          bookedOn: '2019-06-15',
          merchantRaw: 'Cafe Example',
          amount: 650
        },
        FAILING_FX
      );
      assert.equal(tx.bookedOn, '2019-06-15');
      assert.equal(tx.enteredBy, 'manual');
      assert.equal(countRaw(db), 1);
    } finally {
      db.close();
    }
  });
});

test('HISTORY_START skip happens before the aggregate-month check', async () => {
  await withHistoryStart('2026-10', async () => {
    const db = openStore();
    try {
      seedCategory(db);
      saveAggregateMonth(db, { ym: '2019-06', category: 'coffee', amount: 5000 });
      const result = await ingestFile(
        db,
        file(
          'neon-old.csv',
          neon([
            ['2019-06-15', '-4.00', 'Cafe Example'],
            ['2026-10-02', '-8.00', 'Shop Example']
          ])
        ),
        FAILING_FX
      );
      assert.equal(result.status, 'accepted');
      if (result.status !== 'accepted') throw new Error('expected accepted');
      assert.equal(result.skipped_before_history, 1);
      assert.equal(result.new, 1);
      assert.equal(listRawTransactions(db)[0]?.merchantRaw, 'Shop Example');
    } finally {
      db.close();
    }
  });
});
