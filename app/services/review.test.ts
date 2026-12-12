import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  categoryId,
  cents,
  explain,
  isoDate,
  merchantKey,
  needsAttention,
  PAID_FOR_SOMEONE_ID,
  suggest
} from '../domain/index.js';
import { openStore, type Db } from '../store/connection.js';
import {
  getDecision,
  getRawTransaction,
  insertImportBatch,
  insertMonth,
  insertRawTransaction,
  listAcks,
  listMerchantMemory,
  listRawTransactions,
  upsertBill,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { resolveStoredMonth } from './resolve.js';
import {
  ackBill,
  addManual,
  convertPaidToGift,
  decide,
  evenSplit,
  linkPayback,
  listPaybackCandidates,
  progress,
  queue,
  MonthClosedError,
  StaleRevisionError,
  undo,
  unlinkPayback,
  type Card,
  type FlagCard,
  type TxCard
} from './review.js';

const FAILING_FX = { async getRate() { return null; } };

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
     VALUES ('living-rent', 'Living', 'Rent', 'need', 1, NULL),
            ('health-insurance', 'Health', 'Insurance', 'need', 1, NULL)`
  ).run();
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-1',
    sha256: 'd'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2024-10-15T12:00:00.000Z',
    minDate: '2024-10-03',
    maxDate: '2024-10-20',
    rowCount: 4,
    parseReport: '{"rows":4}'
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

function txCards(cards: Card[]): TxCard[] {
  return cards.filter((card): card is TxCard => card.kind === 'tx');
}

function flagCards(cards: Card[]): FlagCard[] {
  return cards.filter((card): card is FlagCard => card.kind === 'fixed_flag');
}

function ids(cards: Card[]): string[] {
  return txCards(cards).map((card) => card.tx.id);
}

test('stale expectedRev on decide and undo is rejected; a matching rev succeeds', () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw());
    const first = decide(db, 'tx-cafe', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });
    assert.equal(first.rev, 0);

    assert.throws(
      () =>
        decide(
          db,
          'tx-cafe',
          { type: 'category', category: categoryId('snacks') },
          { by: 'ui', expectedRev: 99 }
        ),
      (err: unknown) => err instanceof StaleRevisionError
    );
    assert.equal(getDecision(db, 'tx-cafe')?.rev, 0);
    assert.deepEqual(getDecision(db, 'tx-cafe')?.verdict, { type: 'category', category: 'coffee' });

    const updated = decide(
      db,
      'tx-cafe',
      { type: 'exclude', reason: 'other' },
      { by: 'agent', expectedRev: 0, remember: false }
    );
    assert.equal(updated.rev, 1);
    assert.deepEqual(updated.verdict, { type: 'category', category: 'Exclude/Ignore' });

    assert.throws(
      () => undo(db, 'tx-cafe', 0),
      (err: unknown) => err instanceof StaleRevisionError
    );
    assert.equal(getDecision(db, 'tx-cafe')?.rev, 1);
    undo(db, 'tx-cafe', 1);
    assert.equal(getDecision(db, 'tx-cafe'), undefined);
  } finally {
    db.close();
  }
});

test('a split whose parts do not sum is rejected; a valid split including 50/50 is stored', () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw());
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-odd',
        bookedOn: '2024-10-18',
        merchantRaw: 'Example Deli',
        merchantKey: 'example deli',
        original: { amount: 1001, currency: 'CHF' },
        chf: { amount: 1001, fx: null, status: 'ok' }
      })
    );

    assert.throws(
      () =>
        decide(
          db,
          'tx-cafe',
          {
            type: 'split',
            parts: [
              { category: categoryId('coffee'), amount: cents(400) },
              { category: categoryId('snacks'), amount: cents(400) }
            ]
          },
          { by: 'ui' }
        ),
      /sum to transaction CHF cents/
    );
    assert.equal(getDecision(db, 'tx-cafe'), undefined);

    const custom = decide(
      db,
      'tx-cafe',
      {
        type: 'split',
        parts: [
          { category: categoryId('coffee'), amount: cents(800) },
          { category: categoryId('snacks'), amount: cents(450) }
        ]
      },
      { by: 'ui' }
    );
    assert.equal(custom.verdict.type, 'split');
    if (custom.verdict.type !== 'split') throw new Error('expected split');
    assert.equal(
      custom.verdict.parts.reduce((s, part) => s + part.amount, 0),
      1250
    );
    assert.ok(custom.verdict.parts.every((part) => Number.isInteger(part.amount)));
    assert.deepEqual(getDecision(db, 'tx-cafe')?.verdict, custom.verdict);

    const halves = evenSplit(1001, 'coffee', 'snacks');
    assert.equal(halves.parts.reduce((s, part) => s + part.amount, 0), 1001);
    assert.deepEqual(halves.parts.map((part) => part.amount), [501, 500]);
    const stored = decide(db, 'tx-odd', halves, { by: 'ui' });
    assert.deepEqual(stored.verdict, halves);
    assert.equal(getRawTransaction(db, 'tx-odd')?.chf.amount, 1001);

    const thirds = evenSplit(10000, 'coffee', 'snacks', 3);
    assert.deepEqual(
      thirds.parts.map((part) => ({ category: part.category, amount: part.amount })),
      [
        { category: 'coffee', amount: 3334 },
        { category: 'snacks', amount: 3333 },
        { category: 'snacks', amount: 3333 }
      ]
    );
    assert.deepEqual(evenSplit(1001, 'coffee', 'snacks', 2), halves);
  } finally {
    db.close();
  }
});

test('queue full includes decided rows and covered charges; open is needs-attention including covered uncategorised', () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw({ id: 'tx-open', bookedOn: '2024-10-12' }));
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-reviewed',
        bookedOn: '2024-10-08',
        merchantRaw: 'Example Shop',
        merchantKey: 'example shop',
        original: { amount: 2000, currency: 'CHF' },
        chf: { amount: 2000, fx: null, status: 'ok' }
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-rent',
        bookedOn: '2024-10-03',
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
    upsertBill(db, {
      billId: 'example-insurance',
      effectiveFrom: '2024-01',
      amount: 9000,
      category: 'health-insurance',
      label: 'Example Insurance',
      merchantPatterns: ['example insurance']
    });
    decide(db, 'tx-reviewed', { type: 'category', category: categoryId('snacks') }, { by: 'ui' });

    const full = queue(db, '2024-10');
    const open = queue(db, '2024-10', 'open');
    assert.deepEqual(queue(db, '2024-10', 'full').map((c) => c.kind), full.map((c) => c.kind));

    assert.deepEqual(ids(full), ['tx-rent', 'tx-reviewed', 'tx-open']);
    assert.ok(ids(full).includes('tx-reviewed'));
    assert.ok(ids(full).includes('tx-rent'));
    const rentCard = txCards(full).find((card) => card.tx.id === 'tx-rent');
    assert.equal(rentCard?.decision, null);
    assert.equal(rentCard?.billShare, null);
    assert.ok(rentCard?.suggestion.reasons.some((reason) => reason.t === 'fixed_bill'));

    assert.deepEqual(ids(open), ['tx-rent', 'tx-open']);
    assert.ok(!ids(open).includes('tx-reviewed'));
    assert.ok(ids(open).includes('tx-rent'));

    const openFlags = flagCards(open);
    assert.equal(openFlags.length, 1);
    assert.equal(openFlags[0]?.billId, 'example-insurance');
    assert.equal(openFlags[0]?.flagKind, 'missing');
    assert.equal(openFlags[0]?.ack, null);

    const fullFlags = flagCards(full);
    assert.equal(fullFlags.length, 1);
    assert.equal(fullFlags[0]?.flagKind, 'missing');

    const cafe = txCards(full).find((card) => card.tx.id === 'tx-open');
    assert.equal(cafe?.explanation, explain(cafe!.suggestion.reasons));
    assert.equal(typeof cafe?.explanation, 'string');
  } finally {
    db.close();
  }
});

test('queue billShare is the owner share of a covered shared bill and omitted for unshared', () => {
  const db = openStore();
  try {
    seedBase(db);
    db.prepare(
      `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
       VALUES ('tech-phone', 'Tech', 'Phone', 'want', 1, NULL)`
    ).run();
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-stream',
        bookedOn: '2024-10-04',
        merchantRaw: 'Example Stream Family Plan',
        merchantKey: 'example stream family plan',
        original: { amount: 2695, currency: 'CHF' },
        chf: { amount: 2695, fx: null, status: 'ok' }
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-rent',
        bookedOn: '2024-10-03',
        merchantRaw: 'Example Landlord Inc',
        merchantKey: 'example landlord inc',
        original: { amount: 80000, currency: 'CHF' },
        chf: { amount: 80000, fx: null, status: 'ok' }
      })
    );
    upsertBill(db, {
      billId: 'example-family-stream',
      effectiveFrom: '2024-01',
      amount: 449,
      category: 'tech-phone',
      label: 'Example Family Stream',
      merchantPatterns: ['example stream family'],
      shareOf: { numerator: 1, denominator: 6 },
      group: 'apps'
    });
    upsertBill(db, {
      billId: 'example-rent',
      effectiveFrom: '2024-01',
      amount: 80000,
      category: 'living-rent',
      label: 'Example Rent',
      merchantPatterns: ['example landlord']
    });

    const cards = txCards(queue(db, '2024-10'));
    const stream = cards.find((card) => card.tx.id === 'tx-stream');
    const rent = cards.find((card) => card.tx.id === 'tx-rent');
    assert.deepEqual(stream?.billShare, {
      shareCents: 449,
      chargeCents: 2695,
      billLabel: 'Example Family Stream'
    });
    assert.equal(rent?.billShare, null);
  } finally {
    db.close();
  }
});

test('remember true teaches merchant memory; false does not; undo drops the lesson', () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw({ id: 'tx-a', bookedOn: '2024-10-10' }));
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-b',
        bookedOn: '2024-10-11',
        merchantRaw: 'Twint*Cafe Example Zurich'
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-c',
        bookedOn: '2024-10-12',
        merchantRaw: 'Example Kiosk',
        merchantKey: 'example kiosk',
        original: { amount: 400, currency: 'CHF' },
        chf: { amount: 400, fx: null, status: 'ok' }
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-d',
        bookedOn: '2024-10-13',
        merchantRaw: 'Example Kiosk',
        merchantKey: 'example kiosk',
        original: { amount: 400, currency: 'CHF' },
        chf: { amount: 400, fx: null, status: 'ok' }
      })
    );

    decide(db, 'tx-a', { type: 'category', category: categoryId('coffee') }, { by: 'ui' });
    const remembered = listMerchantMemory(db);
    assert.equal(remembered.length, 1);
    assert.deepEqual(remembered[0]?.verdict, { type: 'category', category: categoryId('coffee') });
    const later = txCards(queue(db, '2024-10')).find((card) => card.tx.id === 'tx-b');
    assert.deepEqual(later?.suggestion.verdict, { type: 'category', category: categoryId('coffee') });
    assert.equal(later?.suggestion.reasons[0]?.t, 'memory');
    if (later?.suggestion.reasons[0]?.t === 'memory' && 'category' in later.suggestion.reasons[0]) {
      assert.equal(later.suggestion.reasons[0].merchantKey, merchantKey('cafe example'));
    }

    decide(
      db,
      'tx-c',
      { type: 'category', category: categoryId('snacks') },
      { by: 'ui', remember: false }
    );
    assert.equal(listMerchantMemory(db).length, 1);
    const skipped = txCards(queue(db, '2024-10')).find((card) => card.tx.id === 'tx-d');
    assert.deepEqual(skipped?.suggestion.verdict, { type: 'none' });
    assert.equal(getDecision(db, 'tx-c')?.rememberMerchant, false);

    undo(db, 'tx-a', 0);
    assert.deepEqual(listMerchantMemory(db), []);
    assert.deepEqual(
      suggest(
        { merchantRaw: 'Cafe Example' },
        { memory: listMerchantMemory(db), excludeRules: [], categorisationRules: [] }
      ).verdict,
      { type: 'none' }
    );
  } finally {
    db.close();
  }
});

test('acking a missing or changed bill clears it from open; a second ack is a no-op', () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-phone',
        bookedOn: '2024-10-06',
        merchantRaw: 'Example Phone Co',
        merchantKey: 'example phone co',
        original: { amount: 5200, currency: 'CHF' },
        chf: { amount: 5200, fx: null, status: 'ok' }
      })
    );
    upsertBill(db, {
      billId: 'example-insurance',
      effectiveFrom: '2024-01',
      amount: 9000,
      category: 'health-insurance',
      label: 'Example Insurance',
      merchantPatterns: ['example insurance']
    });
    upsertBill(db, {
      billId: 'example-phone',
      effectiveFrom: '2024-01',
      amount: 5000,
      category: 'coffee',
      label: 'Example Phone',
      merchantPatterns: ['example phone']
    });

    const before = progress(db, '2024-10');
    const openBefore = flagCards(queue(db, '2024-10', 'open'));
    assert.deepEqual(
      openBefore.map((card) => `${card.billId}:${card.flagKind}`).sort(),
      ['example-insurance:missing', 'example-phone:fixed_changed']
    );
    assert.equal(before.total, txCards(queue(db, '2024-10')).length + 2);
    assert.equal(before.decided, 0);
    assert.equal(before.needs_attention, before.total);

    const missing = ackBill(db, '2024-10', 'example-insurance', 'missing');
    assert.equal(missing.kind, 'missing');
    const again = ackBill(db, '2024-10', 'example-insurance', 'missing');
    assert.deepEqual(again, missing);
    assert.equal(listAcks(db, '2024-10').length, 1);
    assert.equal(listAcks(db, '2024-10')[0]?.decidedAt, missing.decidedAt);

    const changed = ackBill(db, '2024-10', 'example-phone', 'fixed_changed');
    const changedAgain = ackBill(db, '2024-10', 'example-phone', 'fixed_changed');
    assert.equal(changedAgain.decidedAt, changed.decidedAt);
    assert.equal(listAcks(db, '2024-10').length, 2);

    const openAfter = flagCards(queue(db, '2024-10', 'open'));
    assert.equal(openAfter.length, 0);
    const fullFlags = flagCards(queue(db, '2024-10', 'full'));
    assert.equal(fullFlags.length, 2);
    assert.ok(fullFlags.every((card) => card.ack != null));

    const after = progress(db, '2024-10');
    assert.equal(after.total, before.total);
    assert.equal(after.decided, before.decided + 2);
    assert.equal(after.needs_attention, 1);
    assert.ok(after.needs_attention > 0);
  } finally {
    db.close();
  }
});

test('acking fixed_changed drops it from a categorised covered charge; uncategorised still needs attention', () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-insurance',
        bookedOn: '2024-10-04',
        merchantRaw: 'Example Insurance Co',
        merchantKey: 'example insurance co',
        original: { amount: 31200, currency: 'CHF' },
        chf: { amount: 31200, fx: null, status: 'ok' }
      })
    );
    insertRawTransaction(db, sampleRaw({ id: 'tx-open', bookedOn: '2024-10-12' }));
    upsertBill(db, {
      billId: 'example-insurance',
      effectiveFrom: '2024-01',
      amount: 30000,
      category: 'health-insurance',
      label: 'Example Insurance',
      merchantPatterns: ['example insurance']
    });

    decide(
      db,
      'tx-insurance',
      { type: 'category', category: categoryId('health-insurance') },
      { by: 'ui' }
    );

    const before = txCards(queue(db, '2024-10')).find((card) => card.tx.id === 'tx-insurance');
    assert.deepEqual(before?.suggestion.flags, ['fixed_changed']);
    assert.equal(needsAttention(before!), true);

    ackBill(db, '2024-10', 'example-insurance', 'fixed_changed');

    const after = txCards(queue(db, '2024-10')).find((card) => card.tx.id === 'tx-insurance');
    assert.equal(after?.suggestion.flags.includes('fixed_changed'), false);
    assert.equal(needsAttention(after!), false);

    const open = queue(db, '2024-10', 'open');
    assert.ok(!ids(open).includes('tx-insurance'));
    assert.ok(ids(open).includes('tx-open'));
    assert.equal(progress(db, '2024-10').needs_attention, 1);
  } finally {
    db.close();
  }
});

test('manual entry goes through ingest and then appears in the queue', async () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw());
    const before = listRawTransactions(db).length;
    const tx = await addManual(
      db,
      {
        bookedOn: '2024-10-20',
        merchantRaw: 'Example Market',
        amount: 650,
        description: 'groceries'
      },
      FAILING_FX
    );
    assert.equal(tx.enteredBy, 'manual');
    assert.equal(tx.batchId, null);
    assert.equal(tx.original.amount, 650);
    assert.equal(tx.chf.amount, 650);
    assert.ok(Number.isInteger(tx.chf.amount));
    assert.equal(listRawTransactions(db).length, before + 1);
    assert.equal(getRawTransaction(db, tx.id)?.id, tx.id);

    const cards = txCards(queue(db, '2024-10', 'open'));
    assert.ok(cards.some((card) => card.tx.id === tx.id));
    assert.equal(cards.at(-1)?.tx.merchantRaw, 'Example Market');
  } finally {
    db.close();
  }
});

test('same decide payload against the current rev is a no-op; money stays integer cents', () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw());
    const first = decide(
      db,
      'tx-cafe',
      { type: 'category', category: categoryId('coffee') },
      { by: 'ui', note: 'synthetic', remember: true }
    );
    assert.equal(first.rev, 0);
    const again = decide(
      db,
      'tx-cafe',
      { type: 'category', category: categoryId('coffee') },
      { by: 'agent', note: 'synthetic', remember: true, expectedRev: 0 }
    );
    assert.equal(again.rev, 0);
    assert.equal(again.decidedAt, first.decidedAt);
    assert.equal(again.decidedBy, 'ui');
    assert.equal(getDecision(db, 'tx-cafe')?.rev, 0);
    assert.ok(Number.isInteger(getRawTransaction(db, 'tx-cafe')?.chf.amount));
  } finally {
    db.close();
  }
});

test('payback links net, are idempotent, and convert to the generic gift leaf', () => {
  const db = openStore();
  try {
    seedBase(db);
    db.prepare(
      `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
       VALUES ('Gifts/Donations/Gift', 'Gifts/Donations', 'Gift', 'gifting', 1, NULL)`
    ).run();
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-course',
        bookedOn: '2024-10-01',
        merchantRaw: 'Example Course',
        merchantKey: 'example course',
        original: { amount: 18500, currency: 'CHF' },
        chf: { amount: 18500, fx: null, status: 'ok' }
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-in',
        bookedOn: '2024-10-12',
        merchantRaw: 'Example Transfer',
        merchantKey: 'example transfer',
        original: { amount: -18500, currency: 'CHF' },
        chf: { amount: -18500, fx: null, status: 'ok' }
      })
    );

    decide(db, 'tx-course', { type: 'category', category: PAID_FOR_SOMEONE_ID }, { by: 'ui' });
    const waiting = txCards(queue(db, '2024-10', 'full', isoDate('2024-10-20'))).find(
      (card) => card.tx.id === 'tx-course'
    );
    assert.equal(waiting?.payback?.status, 'waiting');
    assert.equal(waiting?.suggestion.flags.includes('payback_overdue'), false);

    const overdue = txCards(queue(db, '2024-10', 'full', isoDate('2024-10-31'))).find(
      (card) => card.tx.id === 'tx-course'
    );
    assert.equal(overdue?.suggestion.flags.includes('payback_overdue'), true);

    const candidates = listPaybackCandidates(db, 'tx-course');
    assert.equal(candidates.role, 'outflow');
    assert.equal(candidates.candidates[0]?.tx.id, 'tx-in');

    const link = linkPayback(db, { repaymentTxId: 'tx-in', outflowTxId: 'tx-course' });
    const again = linkPayback(db, { repaymentTxId: 'tx-in', outflowTxId: 'tx-course', amountCents: 1 });
    assert.equal(again.id, link.id);
    assert.equal(again.amount, 18500);

    const paid = txCards(queue(db, '2024-10', 'full', isoDate('2024-11-20'))).find(
      (card) => card.tx.id === 'tx-course'
    );
    assert.equal(paid?.payback?.status, 'paid_back');
    assert.equal(paid?.suggestion.flags.includes('payback_overdue'), false);

    unlinkPayback(db, link.id);
    const gift = convertPaidToGift(db, 'tx-course', { by: 'ui', expectedRev: 0 });
    assert.deepEqual(gift.verdict, { type: 'category', category: categoryId('Gifts/Donations/Gift') });
    const afterGift = txCards(queue(db, '2024-10')).find((card) => card.tx.id === 'tx-course');
    assert.equal(afterGift?.payback, null);
  } finally {
    db.close();
  }
});

test('late health payment in November covers missing October and names it in why', () => {
  const db = openStore();
  try {
    seedBase(db);
    upsertBill(db, {
      billId: 'example-health',
      effectiveFrom: '2024-01',
      amount: 10000,
      category: 'health-insurance',
      label: 'Example Health',
      merchantPatterns: ['example health fund'],
      coverAnyAmount: true
    });
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-health-late',
        bookedOn: '2024-11-02',
        merchantRaw: 'Example Health Fund',
        merchantKey: 'example health fund',
        original: { amount: 10000, currency: 'CHF' },
        chf: { amount: 10000, fx: null, status: 'ok' }
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-health-nov',
        bookedOn: '2024-11-30',
        merchantRaw: 'Example Health Fund',
        merchantKey: 'example health fund',
        original: { amount: 10000, currency: 'CHF' },
        chf: { amount: 10000, fx: null, status: 'ok' }
      })
    );

    const oct = queue(db, '2024-10');
    assert.equal(flagCards(oct).length, 0);

    const nov = queue(db, '2024-11');
    assert.equal(flagCards(nov).length, 0);
    const late = txCards(nov).find((card) => card.tx.id === 'tx-health-late');
    assert.equal(late?.explanation, 'covers example-health for 2024-10 (paid late)');
    const onTime = txCards(nov).find((card) => card.tx.id === 'tx-health-nov');
    assert.equal(onTime?.explanation, 'fixed bill: example-health');
  } finally {
    db.close();
  }
});

test('cash item-only entry lands in review; twint with extras keeps merchant, category, and note', async () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw());
    const cash = await addManual(
      db,
      { bookedOn: '2024-10-22', item: 'Bakery', amount: 380, source: 'cash' },
      FAILING_FX
    );
    assert.equal(cash.source, 'cash');
    assert.equal(cash.merchantRaw, 'Bakery');
    assert.equal(cash.description, undefined);
    assert.equal(getDecision(db, cash.id), undefined);
    assert.ok(txCards(queue(db, '2024-10')).some((card) => card.tx.id === cash.id));
    assert.equal(
      resolveStoredMonth(db, '2024-10').lines.some((line) => line.txId === cash.id),
      false
    );

    const twint = await addManual(
      db,
      {
        bookedOn: '2024-10-22',
        item: 'Coffee',
        merchantRaw: 'Cafe Example',
        amount: 650,
        source: 'twint',
        category: 'coffee',
        note: 'synthetic note'
      },
      FAILING_FX
    );
    assert.equal(twint.merchantRaw, 'Cafe Example');
    assert.equal(twint.description, 'Coffee');
    const decision = getDecision(db, twint.id);
    assert.equal(decision?.verdict.type, 'category');
    assert.equal(decision?.verdict.type === 'category' && decision.verdict.category, 'coffee');
    assert.equal(decision?.note, 'synthetic note');
    assert.equal(decision?.rememberMerchant, false);
    assert.equal(listMerchantMemory(db).length, 0);
    const line = resolveStoredMonth(db, '2024-10').lines.find((row) => row.txId === twint.id);
    assert.equal(line?.merchant, 'Cafe Example');
    assert.equal(line?.source, 'twint');
    assert.equal(line?.category, categoryId('coffee'));
  } finally {
    db.close();
  }
});

test('manual entry uses the date month: open date succeeds while another month is closed; closed date is rejected', async () => {
  const db = openStore();
  try {
    seedBase(db);
    insertRawTransaction(db, sampleRaw());
    insertMonth(db, { ym: '2024-09', kind: 'transactional', state: 'closed', currentVersion: 1 });
    const cash = await addManual(
      db,
      { bookedOn: '2024-10-05', item: 'Kiosk snack', amount: 250, source: 'cash' },
      FAILING_FX
    );
    assert.equal(cash.bookedOn, '2024-10-05');
    assert.ok(txCards(queue(db, '2024-10')).some((card) => card.tx.id === cash.id));
    await assert.rejects(
      () =>
        addManual(
          db,
          { bookedOn: '2024-09-12', item: 'Closed kiosk', amount: 200, source: 'cash' },
          FAILING_FX
        ),
      (err: unknown) => err instanceof MonthClosedError
    );
    assert.equal(
      listRawTransactions(db).some((tx) => tx.merchantRaw === 'Closed kiosk'),
      false
    );
  } finally {
    db.close();
  }
});
