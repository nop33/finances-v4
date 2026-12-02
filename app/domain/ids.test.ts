import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categoryId, merchantKey, txId } from './ids.js';

test('TxId rejects empty, spaces, and other invalid shapes', () => {
  assert.equal(txId('tx-001'), 'tx-001');
  assert.equal(txId('cem:20241003.01'), 'cem:20241003.01');
  assert.throws(() => txId(''));
  assert.throws(() => txId('tx 001'));
  assert.throws(() => txId('-leading'));
  assert.throws(() => txId('has/slash'));
});

test('CategoryId rejects empty and whitespace', () => {
  assert.equal(categoryId('Meals/Snacks'), 'Meals/Snacks');
  assert.equal(categoryId('work.tools'), 'work.tools');
  assert.throws(() => categoryId(''));
  assert.throws(() => categoryId('Meals Snacks'));
  assert.throws(() => categoryId('/leaf'));
});

test('MerchantKey rejects empty, padded, and control characters', () => {
  assert.equal(merchantKey('Corner Shop'), 'Corner Shop');
  assert.equal(merchantKey('City Cafe'), 'City Cafe');
  assert.equal(merchantKey('Cafe Example'), 'Cafe Example');
  assert.throws(() => merchantKey(''));
  assert.throws(() => merchantKey('  Corner Shop'));
  assert.throws(() => merchantKey('Corner Shop '));
  assert.throws(() => merchantKey('Corner\nShop'));
  assert.throws(() => merchantKey('Cafe\nExample'));
});
