import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categoryId } from '../domain/index.js';
import { openStore } from './connection.js';
import {
  deleteCategorisationRule,
  deleteExcludeRule,
  listCategorisationRules,
  listExcludeRules,
  saveCategorisationRule,
  saveExcludeRule
} from './repos/rule.js';

test('exclude and categorisation rules persist, update, and delete', () => {
  const db = openStore();
  try {
    db.prepare(
      `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
       VALUES ('coffee', 'Food', 'Coffee', 'want', 1, NULL)`
    ).run();

    const exclude = saveExcludeRule(db, {
      id: 'excl-1',
      pattern: 'example wallet',
      label: 'Example wallet top-up',
      reason: 'top-up',
      match: 'exact'
    });
    assert.deepEqual(listExcludeRules(db), [exclude]);
    const updated = saveExcludeRule(db, {
      ...exclude,
      label: 'Example wallet',
      match: 'contains'
    });
    assert.deepEqual(listExcludeRules(db), [updated]);
    deleteExcludeRule(db, exclude.id);
    assert.deepEqual(listExcludeRules(db), []);

    const rule = saveCategorisationRule(db, {
      id: 'cat-1',
      pattern: 'cafe example',
      category: categoryId('coffee'),
      description: 'synthetic'
    });
    assert.deepEqual(listCategorisationRules(db), [rule]);
    saveCategorisationRule(db, { ...rule, description: undefined });
    assert.equal(listCategorisationRules(db)[0]?.description, undefined);
    deleteCategorisationRule(db, rule.id);
    assert.deepEqual(listCategorisationRules(db), []);
  } finally {
    db.close();
  }
});

test('categorisation_rule foreign keys reject a missing category', () => {
  const db = openStore();
  try {
    assert.throws(
      () =>
        saveCategorisationRule(db, {
          id: 'cat-missing',
          pattern: 'mystery',
          category: categoryId('no-such-category')
        }),
      /FOREIGN KEY constraint failed/
    );
  } finally {
    db.close();
  }
});
