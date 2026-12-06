import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categoryId, explain, merchantKey, suggest } from '../domain/index.js';
import { openStore, type Db } from './connection.js';
import { deleteDecision, getDecision, saveDecision } from './repos/decision.js';
import { listMerchantMemory } from './repos/memory.js';
import { insertImportBatch, insertRawTransaction } from './repos/raw.js';
import {
  listCategorisationRules,
  listExcludeRules,
  saveCategorisationRule,
  saveExcludeRule,
  toCategorisationRules,
  toExcludeRules
} from './repos/rule.js';
import type { ImportBatch, RawTransaction } from './types.js';

function sampleBatch(over: Partial<ImportBatch> = {}): ImportBatch {
  return {
    id: 'batch-1',
    sha256: 'b'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2026-01-15T12:00:00.000Z',
    minDate: '2026-01-10',
    maxDate: '2026-01-14',
    rowCount: 2,
    parseReport: '{"rows":2}',
    ...over
  };
}

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
  return {
    id: 'tx-1',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2026-01-12',
    merchantRaw: 'Cafe Example',
    merchantKey: 'Cafe Example',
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

function seed(db: Db): void {
  insertImportBatch(db, sampleBatch());
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES ('coffee', 'Food', 'Coffee', 'want', 1, NULL),
            ('snacks', 'Food', 'Snacks', 'want', 1, NULL)`
  ).run();
  insertRawTransaction(db, sampleRaw());
  insertRawTransaction(
    db,
    sampleRaw({
      id: 'tx-2',
      bookedOn: '2026-01-13',
      merchantRaw: 'Twint*Cafe Example Zurich',
      merchantKey: 'Twint*Cafe Example Zurich',
      original: { amount: 900, currency: 'CHF' },
      chf: { amount: 900, fx: null, status: 'ok' }
    })
  );
}

test('a decision on one transaction never changes another stored decision', () => {
  const db = openStore();
  try {
    seed(db);
    const a = saveDecision(db, {
      txId: 'tx-1',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2026-01-16T08:00:00.000Z',
      decidedBy: 'ui'
    });
    assert.equal(getDecision(db, 'tx-2'), undefined);
    const b = saveDecision(db, {
      txId: 'tx-2',
      verdict: { type: 'exclude', reason: 'other' },
      rememberMerchant: false,
      decidedAt: '2026-01-16T09:00:00.000Z',
      decidedBy: 'ui'
    });
    assert.deepEqual(getDecision(db, 'tx-1')?.verdict, a.verdict);
    assert.equal(getDecision(db, 'tx-1')?.rememberMerchant, true);
    assert.deepEqual(getDecision(db, 'tx-2')?.verdict, b.verdict);
    assert.equal(getDecision(db, 'tx-2')?.rememberMerchant, false);
  } finally {
    db.close();
  }
});

test('just this one does not enter memory or later suggestions', () => {
  const db = openStore();
  try {
    seed(db);
    saveDecision(db, {
      txId: 'tx-1',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: false,
      decidedAt: '2026-01-16T08:00:00.000Z',
      decidedBy: 'ui'
    });
    assert.deepEqual(listMerchantMemory(db), []);
    const suggestion = suggest(
      { merchantRaw: 'Twint*Cafe Example Zurich' },
      { memory: listMerchantMemory(db), excludeRules: [], categorisationRules: [] }
    );
    assert.deepEqual(suggestion.verdict, { type: 'none' });
    assert.deepEqual(suggestion.reasons, [{ t: 'none' }]);
    assert.equal(getDecision(db, 'tx-1')?.verdict.type, 'category');
  } finally {
    db.close();
  }
});

test('undo of the only remembered decision drops the lesson; an older one reappears', () => {
  const db = openStore();
  try {
    seed(db);
    saveDecision(db, {
      txId: 'tx-1',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2026-01-10T08:00:00.000Z',
      decidedBy: 'ui'
    });
    saveDecision(db, {
      txId: 'tx-2',
      verdict: { type: 'category', category: 'snacks' },
      rememberMerchant: true,
      decidedAt: '2026-01-12T08:00:00.000Z',
      decidedBy: 'ui'
    });
    const withBoth = listMerchantMemory(db);
    assert.equal(withBoth.length, 1);
    assert.deepEqual(withBoth[0]?.verdict, { type: 'category', category: categoryId('snacks') });
    assert.deepEqual(
      suggest(
        { merchantRaw: 'Cafe Example' },
        { memory: withBoth, excludeRules: [], categorisationRules: [] }
      ).verdict,
      { type: 'category', category: categoryId('snacks') }
    );

    deleteDecision(db, 'tx-2');
    const afterLatest = listMerchantMemory(db);
    assert.deepEqual(afterLatest[0]?.verdict, { type: 'category', category: categoryId('coffee') });
    const afterLatestSuggest = suggest(
      { merchantRaw: 'Cafe Example Zurich' },
      { memory: afterLatest, excludeRules: [], categorisationRules: [] }
    );
    assert.deepEqual(afterLatestSuggest.verdict, { type: 'category', category: categoryId('coffee') });
    assert.equal(afterLatestSuggest.reasons[0]?.t, 'memory');

    deleteDecision(db, 'tx-1');
    const empty = listMerchantMemory(db);
    assert.deepEqual(empty, []);
    assert.deepEqual(
      suggest(
        { merchantRaw: 'Cafe Example' },
        { memory: empty, excludeRules: [], categorisationRules: [] }
      ).verdict,
      { type: 'none' }
    );
  } finally {
    db.close();
  }
});

test('stored rules feed suggest: exclude wins and explain mentions it', () => {
  const db = openStore();
  try {
    seed(db);
    saveDecision(db, {
      txId: 'tx-1',
      verdict: { type: 'category', category: 'coffee' },
      rememberMerchant: true,
      decidedAt: '2026-01-16T08:00:00.000Z',
      decidedBy: 'ui'
    });
    saveExcludeRule(db, {
      id: 'excl-broker',
      pattern: 'example broker',
      label: 'Example broker transfer',
      reason: 'transfer',
      match: 'contains'
    });
    saveCategorisationRule(db, {
      id: 'cat-cafe',
      pattern: 'cafe example',
      category: categoryId('coffee'),
      description: 'synthetic cafe'
    });
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-3',
        bookedOn: '2026-01-14',
        merchantRaw: 'Example Broker Out',
        merchantKey: 'Example Broker Out',
        original: { amount: 5000, currency: 'CHF' },
        chf: { amount: 5000, fx: null, status: 'ok' }
      })
    );

    const excluded = suggest(
      { merchantRaw: 'Example Broker Out' },
      {
        memory: listMerchantMemory(db),
        excludeRules: toExcludeRules(listExcludeRules(db)),
        categorisationRules: toCategorisationRules(listCategorisationRules(db))
      }
    );
    assert.deepEqual(excluded.verdict, { type: 'category', category: 'Exclude/Self-transfer' });
    assert.match(explain(excluded.reasons), /exclude rule: Example broker transfer/);

    const remembered = suggest(
      { merchantRaw: 'Cafe Example' },
      {
        memory: listMerchantMemory(db),
        excludeRules: toExcludeRules(listExcludeRules(db)),
        categorisationRules: toCategorisationRules(listCategorisationRules(db))
      }
    );
    assert.deepEqual(remembered.verdict, { type: 'category', category: categoryId('coffee') });
    assert.equal(remembered.reasons[0]?.t, 'memory');
    if (remembered.reasons[0]?.t === 'memory' && 'category' in remembered.reasons[0]) {
      assert.equal(remembered.reasons[0].uses, 1);
      assert.equal(remembered.reasons[0].merchantKey, merchantKey('cafe example'));
    }
  } finally {
    db.close();
  }
});
