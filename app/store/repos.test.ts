import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore, type Db } from './connection.js';
import {
  getDecision,
  saveDecision
} from './repos/decision.js';
import {
  getImportBatch,
  getRawTransaction,
  insertImportBatch,
  insertRawTransaction
} from './repos/raw.js';
import {
  ConflictError,
  StaleRevisionError,
  type ImportBatch,
  type RawTransaction
} from './types.js';

function sampleBatch(over: Partial<ImportBatch> = {}): ImportBatch {
  return {
    id: 'batch-1',
    sha256: 'a'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2026-01-15T12:00:00.000Z',
    minDate: '2026-01-10',
    maxDate: '2026-01-14',
    rowCount: 1,
    parseReport: '{"rows":1}',
    ...over
  };
}

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
  return {
    id: 'tx-1',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2026-01-12',
    merchantRaw: 'Example Cafe',
    merchantKey: 'example-cafe',
    merchantKeyVersion: 1,
    description: 'card purchase',
    original: { amount: 1250, currency: 'CHF' },
    chf: { amount: 1250, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-1',
    enteredBy: 'import',
    ...over
  };
}

function seedCategory(db: Db, id: string, leaf: string): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, 'Food', ?, 'want', 1, NULL)`
  ).run(id, leaf);
}

function seedFact(db: Db): RawTransaction {
  insertImportBatch(db, sampleBatch());
  seedCategory(db, 'coffee', 'Coffee');
  seedCategory(db, 'snacks', 'Snacks');
  return insertRawTransaction(db, sampleRaw());
}

test('insert and get raw transactions; second insert with the same content is a no-op', () => {
  const db = openStore();
  try {
    const batch = insertImportBatch(db, sampleBatch());
    assert.deepEqual(getImportBatch(db, batch.id), batch);
    assert.equal(insertImportBatch(db, sampleBatch()).id, batch.id);

    const tx = insertRawTransaction(db, sampleRaw());
    assert.deepEqual(getRawTransaction(db, tx.id), tx);
    insertRawTransaction(db, sampleRaw());
    const count = db.prepare('SELECT COUNT(*) AS n FROM raw_transaction').get() as { n: number };
    assert.equal(count.n, 1);
    assert.deepEqual(getRawTransaction(db, tx.id), tx);
  } finally {
    db.close();
  }
});

test('raw insert with the same id and different content is rejected', () => {
  const db = openStore();
  try {
    insertImportBatch(db, sampleBatch());
    insertRawTransaction(db, sampleRaw());
    assert.throws(
      () => insertRawTransaction(db, sampleRaw({ merchantRaw: 'Other Shop' })),
      (err: unknown) => err instanceof ConflictError
    );
  } finally {
    db.close();
  }
});

test('foreign keys reject a raw_transaction whose batch does not exist', () => {
  const db = openStore();
  try {
    assert.throws(
      () => insertRawTransaction(db, sampleRaw()),
      /FOREIGN KEY constraint failed/
    );
  } finally {
    db.close();
  }
});

test('foreign keys reject a decision whose raw_transaction does not exist', () => {
  const db = openStore();
  try {
    seedCategory(db, 'coffee', 'Coffee');
    assert.throws(
      () =>
        saveDecision(db, {
          txId: 'missing-tx',
          verdict: { type: 'category', category: 'coffee' },
          rememberMerchant: true,
          decidedAt: '2026-01-16T08:00:00.000Z',
          decidedBy: 'ui'
        }),
      /raw_transaction not found/
    );
    assert.throws(
      () =>
        db.prepare(
          `INSERT INTO decision (
            tx_id, amount_cents, verdict_type, category_id, exclude_reason,
            note, remember_merchant, decided_at, decided_by, rev
          ) VALUES ('missing-tx', 100, 'category', 'coffee', NULL, NULL, 1, '2026-01-16T08:00:00.000Z', 'ui', 0)`
        ).run(),
      /FOREIGN KEY constraint failed/
    );
  } finally {
    db.close();
  }
});

test('foreign keys reject a decision_split whose category does not exist', () => {
  const db = openStore();
  try {
    seedFact(db);
    saveDecision(db, {
      txId: 'tx-1',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2026-01-16T08:00:00.000Z',
      decidedBy: 'ui'
    });
    assert.throws(
      () =>
        db.prepare(
          'INSERT INTO decision_split (decision_id, position, category_id, amount_cents) VALUES (?, 0, ?, 1250)'
        ).run('tx-1', 'no-such-category'),
      /FOREIGN KEY constraint failed/
    );
  } finally {
    db.close();
  }
});

test('save and get a category decision; same content is idempotent', () => {
  const db = openStore();
  try {
    seedFact(db);
    const input = {
      txId: 'tx-1',
      verdict: { type: 'category' as const, category: 'coffee' },
      note: 'synthetic',
      rememberMerchant: true,
      decidedAt: '2026-01-16T08:00:00.000Z',
      decidedBy: 'ui' as const
    };
    const saved = saveDecision(db, input);
    assert.equal(saved.rev, 0);
    assert.deepEqual(getDecision(db, 'tx-1'), saved);
    const again = saveDecision(db, { ...input, decidedAt: '2026-01-16T09:00:00.000Z' });
    assert.equal(again.rev, 0);
    assert.equal(again.decidedAt, saved.decidedAt);
  } finally {
    db.close();
  }
});

test('split parts that do not sum to the decision amount are rejected', () => {
  const db = openStore();
  try {
    seedFact(db);
    assert.throws(
      () =>
        saveDecision(db, {
          txId: 'tx-1',
          verdict: {
            type: 'split',
            parts: [
              { category: 'coffee', amount: 400 },
              { category: 'snacks', amount: 400 }
            ]
          },
          rememberMerchant: true,
          decidedAt: '2026-01-16T08:00:00.000Z',
          decidedBy: 'ui'
        }),
      /decision_split sum must equal decision amount/
    );
    assert.equal(getDecision(db, 'tx-1'), undefined);
  } finally {
    db.close();
  }
});

test('DB trigger rejects a split whose parts do not sum to the parent amount', () => {
  const db = openStore();
  try {
    seedFact(db);
    const write = db.transaction(() => {
      db.pragma('defer_foreign_keys = ON');
      db.prepare(
        'INSERT INTO decision_split (decision_id, position, category_id, amount_cents) VALUES (?, 0, ?, ?)'
      ).run('tx-1', 'coffee', 400);
      db.prepare(
        `INSERT INTO decision (
          tx_id, amount_cents, verdict_type, category_id, exclude_reason,
          note, remember_merchant, decided_at, decided_by, rev
        ) VALUES (?, 1250, 'split', NULL, NULL, NULL, 1, '2026-01-16T08:00:00.000Z', 'ui', 0)`
      ).run('tx-1');
    });
    assert.throws(() => write(), /decision_split sum must equal decision amount/);
  } finally {
    db.close();
  }
});

test('split parts that sum to the parent amount are stored', () => {
  const db = openStore();
  try {
    seedFact(db);
    const saved = saveDecision(db, {
      txId: 'tx-1',
      verdict: {
        type: 'split',
        parts: [
          { category: 'coffee', amount: 800 },
          { category: 'snacks', amount: 450 }
        ]
      },
      rememberMerchant: false,
      decidedAt: '2026-01-16T08:00:00.000Z',
      decidedBy: 'agent'
    });
    assert.equal(saved.rev, 0);
    assert.deepEqual(getDecision(db, 'tx-1')?.verdict, saved.verdict);
  } finally {
    db.close();
  }
});

test('a stale rev is rejected and a matching rev is incremented', () => {
  const db = openStore();
  try {
    seedFact(db);
    const first = saveDecision(db, {
      txId: 'tx-1',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2026-01-16T08:00:00.000Z',
      decidedBy: 'ui'
    });
    assert.throws(
      () =>
        saveDecision(db, {
          txId: 'tx-1',
          verdict: { type: 'category', category: 'snacks' },
          rememberMerchant: true,
          decidedAt: '2026-01-16T09:00:00.000Z',
          decidedBy: 'ui',
          rev: 99
        }),
      (err: unknown) => err instanceof StaleRevisionError
    );
    assert.equal(getDecision(db, 'tx-1')?.rev, first.rev);
    const updated = saveDecision(db, {
      txId: 'tx-1',
      verdict: { type: 'exclude', reason: 'top-up' },
      rememberMerchant: false,
      decidedAt: '2026-01-16T09:00:00.000Z',
      decidedBy: 'ui',
      rev: first.rev
    });
    assert.equal(updated.rev, first.rev + 1);
    assert.deepEqual(getDecision(db, 'tx-1')?.verdict, {
      type: 'category',
      category: 'Exclude/Self-transfer'
    });
  } finally {
    db.close();
  }
});
