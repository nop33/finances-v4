import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IGNORE_ID, SELF_TRANSFER_ID, merchantKey } from '../domain/index.js';
import { openStore, type Db } from '../store/connection.js';
import {
  getActiveLinkForTx,
  getDecision,
  insertImportBatch,
  insertRawTransaction,
  listMerchantMemory,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { decide, queue, unlinkSelfTransfer } from './review.js';

function seedCategory(db: Db, id: string, leaf: string): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, 'Food', ?, 'want', 1, NULL)`
  ).run(id, leaf);
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-xfer',
    sha256: 'c'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2026-11-15T12:00:00.000Z',
    minDate: '2026-11-10',
    maxDate: '2026-11-14',
    rowCount: 4,
    parseReport: '{"rows":4}'
  };
}

function sampleRaw(over: Partial<RawTransaction> & { id: string; amount: number }): RawTransaction {
  return {
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2026-11-10',
    merchantRaw: 'Example Vault',
    merchantKey: merchantKey('example vault'),
    merchantKeyVersion: 1,
    original: { amount: over.amount, currency: 'CHF' },
    chf: { amount: over.amount, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-xfer',
    enteredBy: 'import',
    ...over
  };
}

function seed(db: Db): void {
  insertImportBatch(db, sampleBatch());
  seedCategory(db, 'coffee', 'Coffee');
}

test('queue auto-links a unique opposite-amount pair as Self transfer', () => {
  const db = openStore();
  try {
    seed(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-out',
        source: 'neon',
        account: 'neon-chf',
        merchantRaw: 'Example Card Bill',
        merchantKey: merchantKey('example card bill'),
        amount: 12500
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-in',
        source: 'cembra',
        account: 'card-1',
        merchantRaw: 'Payment Received',
        merchantKey: merchantKey('payment received'),
        amount: -12500
      })
    );
    const cards = queue(db, '2026-11');
    const out = cards.find((card) => card.kind === 'tx' && card.tx.id === 'tx-out');
    const inn = cards.find((card) => card.kind === 'tx' && card.tx.id === 'tx-in');
    assert.equal(out?.kind, 'tx');
    assert.equal(inn?.kind, 'tx');
    if (out?.kind !== 'tx' || inn?.kind !== 'tx') return;
    assert.deepEqual(out.decision?.verdict, { type: 'category', category: SELF_TRANSFER_ID });
    assert.deepEqual(inn.decision?.verdict, { type: 'category', category: SELF_TRANSFER_ID });
    assert.match(out.explanation, /matches \+125\.00 on cembra on 2026-11-10/);
    assert.equal(out.selfTransfer?.linked, true);
    assert.equal(out.selfTransfer?.counterpart.id, 'tx-in');
    assert.ok(getActiveLinkForTx(db, 'tx-out'));
  } finally {
    db.close();
  }
});

test('ambiguous candidates stay unlinked; same-day identical amounts are 1:1', () => {
  const db = openStore();
  try {
    seed(db);
    insertRawTransaction(db, sampleRaw({ id: 'tx-one', account: 'vault-a', amount: 4000 }));
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-a',
        source: 'revolut',
        account: 'rev-a',
        merchantRaw: 'In A',
        merchantKey: merchantKey('in a'),
        amount: -4000
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-b',
        source: 'cembra',
        account: 'card-1',
        merchantRaw: 'In B',
        merchantKey: merchantKey('in b'),
        amount: -4000
      })
    );
    const ambiguous = queue(db, '2026-11');
    const one = ambiguous.find((card) => card.kind === 'tx' && card.tx.id === 'tx-one');
    assert.equal(one?.kind, 'tx');
    if (one?.kind !== 'tx') return;
    assert.equal(one.decision, null);
    assert.equal(one.selfTransfer, null);
    assert.equal(one.suggestion.verdict.type, 'category');
    if (one.suggestion.verdict.type === 'category') {
      assert.equal(one.suggestion.verdict.category, SELF_TRANSFER_ID);
    }
    assert.equal(one.suggestion.confidence, 0.45);
    assert.equal(getDecision(db, 'tx-one'), undefined);

    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-out-1',
        account: 'vault-a',
        bookedOn: '2026-11-12',
        merchantRaw: 'To Vault B',
        merchantKey: merchantKey('to vault b'),
        amount: 3000
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-out-2',
        account: 'vault-c',
        bookedOn: '2026-11-12',
        merchantRaw: 'To Vault D',
        merchantKey: merchantKey('to vault d'),
        amount: 3000
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-in-1',
        account: 'vault-b',
        bookedOn: '2026-11-12',
        merchantRaw: 'From Vault A',
        merchantKey: merchantKey('from vault a'),
        amount: -3000
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-in-2',
        account: 'vault-d',
        bookedOn: '2026-11-12',
        merchantRaw: 'From Vault C',
        merchantKey: merchantKey('from vault c'),
        amount: -3000
      })
    );
    queue(db, '2026-11');
    const first = getActiveLinkForTx(db, 'tx-out-1');
    const second = getActiveLinkForTx(db, 'tx-out-2');
    assert.ok(first);
    assert.ok(second);
    assert.notEqual(first!.id, second!.id);
    const used = new Set([first!.a, first!.b, second!.a, second!.b]);
    assert.equal(used.size, 4);
    assert.ok(used.has('tx-in-1') || used.has('tx-in-2'));
  } finally {
    db.close();
  }
});

test('learned own destination auto-files later single-sided transfers', () => {
  const db = openStore();
  try {
    seed(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-first',
        merchantRaw: 'Example Exchange',
        merchantKey: merchantKey('example exchange'),
        amount: 8000
      })
    );
    decide(
      db,
      'tx-first',
      { type: 'category', category: SELF_TRANSFER_ID },
      { by: 'ui' }
    );
    const memory = listMerchantMemory(db);
    assert.ok(memory.some((row) => row.verdict.type === 'category' && row.verdict.category === SELF_TRANSFER_ID));

    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-later',
        bookedOn: '2026-11-20',
        merchantRaw: 'Example Exchange',
        merchantKey: merchantKey('example exchange'),
        amount: 2500
      })
    );
    const later = queue(db, '2026-11').find((card) => card.kind === 'tx' && card.tx.id === 'tx-later');
    assert.equal(later?.kind, 'tx');
    if (later?.kind !== 'tx') return;
    assert.deepEqual(later.suggestion.verdict, { type: 'category', category: SELF_TRANSFER_ID });
    assert.match(later.explanation, /you marked Example Exchange as your own account/);
  } finally {
    db.close();
  }
});

test('unlink suppresses a pair so queue does not relink it', () => {
  const db = openStore();
  try {
    seed(db);
    insertRawTransaction(db, sampleRaw({ id: 'tx-out', amount: 2100 }));
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-in',
        source: 'revolut',
        account: 'rev',
        merchantRaw: 'In',
        merchantKey: merchantKey('in'),
        amount: -2100
      })
    );
    queue(db, '2026-11');
    assert.ok(getActiveLinkForTx(db, 'tx-out'));
    unlinkSelfTransfer(db, 'tx-out');
    assert.equal(getActiveLinkForTx(db, 'tx-out'), undefined);
    queue(db, '2026-11');
    assert.equal(getActiveLinkForTx(db, 'tx-out'), undefined);
    assert.deepEqual(getDecision(db, 'tx-out')?.verdict, {
      type: 'category',
      category: SELF_TRANSFER_ID
    });
  } finally {
    db.close();
  }
});

test('Ignore stays out of the queue overlay and keeps a note', () => {
  const db = openStore();
  try {
    seed(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-noise',
        merchantRaw: 'Example Duplicate',
        merchantKey: merchantKey('example duplicate'),
        amount: 900
      })
    );
    decide(
      db,
      'tx-noise',
      { type: 'category', category: IGNORE_ID },
      { by: 'ui', note: 'duplicate of a test row' }
    );
    const card = queue(db, '2026-11').find((row) => row.kind === 'tx' && row.tx.id === 'tx-noise');
    assert.equal(card?.kind, 'tx');
    if (card?.kind !== 'tx') return;
    assert.equal(card.decision?.note, 'duplicate of a test row');
    assert.deepEqual(card.decision?.verdict, { type: 'category', category: IGNORE_ID });
  } finally {
    db.close();
  }
});
