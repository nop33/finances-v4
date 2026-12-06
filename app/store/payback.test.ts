import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore, type Db } from './connection.js';
import { insertImportBatch, insertRawTransaction, type ImportBatch, type RawTransaction } from './index.js';
import {
  deletePaybackLink,
  listPaybackLinks,
  savePaybackLink
} from './repos/payback.js';

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-pb',
    sha256: 'b'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2026-11-15T12:00:00.000Z',
    minDate: '2026-11-01',
    maxDate: '2026-11-20',
    rowCount: 2,
    parseReport: '{"rows":2}'
  };
}

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
  return {
    id: 'tx-out',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2026-11-10',
    merchantRaw: 'Example Course',
    merchantKey: 'example course',
    merchantKeyVersion: 1,
    original: { amount: 18500, currency: 'CHF' },
    chf: { amount: 18500, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-pb',
    enteredBy: 'import',
    ...over
  };
}

function seed(db: Db): void {
  insertImportBatch(db, sampleBatch());
  insertRawTransaction(db, sampleRaw());
  insertRawTransaction(
    db,
    sampleRaw({
      id: 'tx-in',
      bookedOn: '2026-11-12',
      merchantRaw: 'Example Transfer',
      merchantKey: 'example transfer',
      original: { amount: -18500, currency: 'CHF' },
      chf: { amount: -18500, fx: null, status: 'ok' }
    })
  );
}

test('saving the same payback link twice is a no-op', () => {
  const db = openStore();
  try {
    seed(db);
    const first = savePaybackLink(db, {
      repaymentTxId: 'tx-in',
      outflowTxId: 'tx-out',
      outflowPart: 0,
      amount: 18500,
      createdAt: '2026-11-12T12:00:00.000Z'
    });
    assert.equal(first.created, true);
    const second = savePaybackLink(db, {
      repaymentTxId: 'tx-in',
      outflowTxId: 'tx-out',
      outflowPart: 0,
      amount: 1000
    });
    assert.equal(second.created, false);
    assert.equal(second.link.amount, 18500);
    assert.equal(listPaybackLinks(db).length, 1);
    assert.equal(deletePaybackLink(db, first.link.id), true);
    assert.equal(listPaybackLinks(db).length, 0);
  } finally {
    db.close();
  }
});
