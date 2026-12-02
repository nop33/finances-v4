import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contentViolation, pathViolation } from './leak-scan.mjs';

test('allows example configs and env template', () => {
  assert.equal(pathViolation('.env.example'), null);
  assert.equal(pathViolation('data/fixed-bills.example.json'), null);
  assert.equal(pathViolation('.exclude-rules.example.json'), null);
  assert.equal(pathViolation('.own-accounts.example.json'), null);
  assert.equal(pathViolation('src/test-fixtures/synthetic-categories.json'), null);
});

test('rejects personal data, databases, and exports', () => {
  assert.equal(pathViolation('.env'), 'env file');
  assert.equal(pathViolation('data/finances.sqlite'), 'database file');
  assert.equal(pathViolation('exports/cembra.csv'), 'spreadsheet/csv export');
  assert.equal(pathViolation('data/expences-columns.json'), 'category config');
  assert.equal(pathViolation('fixed-bills.json'), 'fixed bills config');
});

test('rejects sqlite bytes', () => {
  assert.equal(contentViolation(Buffer.from('SQLite format 3\x00hello')), 'sqlite contents');
  assert.equal(contentViolation(Buffer.from('not a database')), null);
});
