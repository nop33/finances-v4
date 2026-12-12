import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from './connection.js';
import {
  columnLetter,
  createUserLeaf,
  getCategory,
  listCategories,
  nextSheetColumn,
  updateCategoryTiers,
  upsertCategory
} from './index.js';
import { ConflictError } from './types.js';

test('nextSheetColumn appends after the highest mapped letter and stays at or above C', () => {
  assert.equal(columnLetter(3), 'C');
  assert.equal(columnLetter(90), 'CL');
  assert.equal(columnLetter(91), 'CM');
  assert.equal(nextSheetColumn([]), 'C');
  assert.equal(
    nextSheetColumn([
      {
        id: 'coffee',
        group: 'Food',
        leaf: 'Coffee',
        tier: 'want',
        active: true,
        sheetColumn: 'C'
      },
      {
        id: 'snacks',
        group: 'Food',
        leaf: 'Snacks',
        tier: 'want',
        active: true,
        sheetColumn: 'D'
      },
      {
        id: 'misc',
        group: 'Misc',
        leaf: 'Unmapped',
        tier: 'want',
        active: true,
        sheetColumn: null
      }
    ]),
    'E'
  );
  assert.equal(
    nextSheetColumn([
      {
        id: 'last',
        group: 'Food',
        leaf: 'Last',
        tier: 'want',
        active: true,
        sheetColumn: 'CL'
      }
    ]),
    'CM'
  );
});

test('createUserLeaf stores a leaf under the group, inherits tier, and appends a sheet column', () => {
  const db = openStore();
  try {
    upsertCategory(db, {
      id: 'coffee',
      group: 'Food',
      leaf: 'Coffee',
      tier: 'want',
      active: true,
      sheetColumn: 'C'
    });
    upsertCategory(db, {
      id: 'snacks',
      group: 'Food',
      leaf: 'Snacks',
      tier: 'want',
      active: true,
      sheetColumn: 'D'
    });
    upsertCategory(db, {
      id: 'living-rent',
      group: 'Living',
      leaf: 'Rent',
      tier: 'need',
      active: true,
      sheetColumn: 'E'
    });
    const leaf = createUserLeaf(db, { group: 'Food', leaf: 'Matcha' });
    assert.equal(leaf.id, 'Food/Matcha');
    assert.equal(leaf.group, 'Food');
    assert.equal(leaf.leaf, 'Matcha');
    assert.equal(leaf.tier, 'want');
    assert.equal(leaf.active, true);
    assert.equal(leaf.userCreated, true);
    assert.equal(leaf.sheetColumn, 'F');
    const coffee = listCategories(db).find((row) => row.id === 'coffee');
    assert.equal(coffee?.sheetColumn, 'C');
    const snacks = listCategories(db).find((row) => row.id === 'snacks');
    assert.equal(snacks?.sheetColumn, 'D');
    const rent = listCategories(db).find((row) => row.id === 'living-rent');
    assert.equal(rent?.sheetColumn, 'E');
    assert.ok(listCategories(db).some((row) => row.id === 'Food/Matcha' && row.userCreated));
  } finally {
    db.close();
  }
});

test('createUserLeaf under Income inherits kind and has no sheet column', () => {
  const db = openStore();
  try {
    const leaf = createUserLeaf(db, { group: 'Income', leaf: 'Freelance' });
    assert.equal(leaf.group, 'Income');
    assert.equal(leaf.leaf, 'Freelance');
    assert.equal(leaf.kind, 'income');
    assert.equal(leaf.sheetColumn, null);
    assert.equal(leaf.userCreated, true);
  } finally {
    db.close();
  }
});

test('updateCategoryTiers updates multiple categories in one transaction', () => {
  const db = openStore();
  try {
    upsertCategory(db, {
      id: 'coffee',
      group: 'Food',
      leaf: 'Coffee',
      tier: 'want',
      active: true,
      sheetColumn: 'C'
    });
    upsertCategory(db, {
      id: 'snacks',
      group: 'Food',
      leaf: 'Snacks',
      tier: 'want',
      active: true,
      sheetColumn: 'D'
    });
    upsertCategory(db, {
      id: 'living-rent',
      group: 'Living',
      leaf: 'Rent',
      tier: 'need',
      active: true,
      sheetColumn: 'E'
    });
    const rows = updateCategoryTiers(db, { coffee: 'need', snacks: 'gifting' });
    assert.equal(rows.find((row) => row.id === 'coffee')?.tier, 'need');
    assert.equal(rows.find((row) => row.id === 'snacks')?.tier, 'gifting');
    assert.equal(rows.find((row) => row.id === 'living-rent')?.tier, 'need');
    assert.equal(getCategory(db, 'coffee')?.tier, 'need');
    assert.equal(getCategory(db, 'snacks')?.tier, 'gifting');
  } finally {
    db.close();
  }
});

test('updateCategoryTiers rejects invalid tiers and unknown ids without partial writes', () => {
  const db = openStore();
  try {
    upsertCategory(db, {
      id: 'coffee',
      group: 'Food',
      leaf: 'Coffee',
      tier: 'want',
      active: true,
      sheetColumn: 'C'
    });
    upsertCategory(db, {
      id: 'snacks',
      group: 'Food',
      leaf: 'Snacks',
      tier: 'want',
      active: true,
      sheetColumn: 'D'
    });
    assert.throws(
      () => updateCategoryTiers(db, { coffee: 'luxury' as 'need' }),
      (err: unknown) => err instanceof Error && err.message.includes('invalid tier')
    );
    assert.equal(getCategory(db, 'coffee')?.tier, 'want');

    assert.throws(
      () => updateCategoryTiers(db, { coffee: 'need', 'missing-leaf': 'want' }),
      (err: unknown) => err instanceof Error && err.message.includes('not found')
    );
    assert.equal(getCategory(db, 'coffee')?.tier, 'want');
    assert.equal(getCategory(db, 'snacks')?.tier, 'want');
  } finally {
    db.close();
  }
});

test('createUserLeaf rejects empty names and case-insensitive duplicates in the group', () => {
  const db = openStore();
  try {
    upsertCategory(db, {
      id: 'coffee',
      group: 'Food',
      leaf: 'Coffee',
      tier: 'want',
      active: true,
      sheetColumn: 'C'
    });
    assert.throws(() => createUserLeaf(db, { group: 'Food', leaf: '  ' }), /invalid category name/);
    assert.throws(() => createUserLeaf(db, { group: 'Food', leaf: '' }), /invalid category name/);
    assert.throws(() => createUserLeaf(db, { group: 'Missing', leaf: 'Tea' }), /invalid category group/);
    assert.throws(
      () => createUserLeaf(db, { group: 'Food', leaf: 'coffee' }),
      (err: unknown) => err instanceof ConflictError && err.message.includes('duplicate')
    );
    assert.throws(
      () => createUserLeaf(db, { group: 'Food', leaf: 'Coffee' }),
      (err: unknown) => err instanceof ConflictError
    );
  } finally {
    db.close();
  }
});
