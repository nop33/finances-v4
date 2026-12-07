import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  IGNORE_ID,
  SELF_TRANSFER_ID,
  isNonSpending,
  isNonSpendingVerdict
} from './buckets.js';
import { categoryId } from './ids.js';
import { PAID_FOR_SOMEONE_ID } from './payback.js';

test('Paid for someone, Self transfer, and Ignore share one non-spending check', () => {
  assert.equal(isNonSpending(SELF_TRANSFER_ID), true);
  assert.equal(isNonSpending(IGNORE_ID), true);
  assert.equal(isNonSpending(PAID_FOR_SOMEONE_ID), true);
  assert.equal(isNonSpending('Exclude'), false);
  assert.equal(isNonSpending('Food/Coffee'), false);
  assert.equal(isNonSpendingVerdict({ type: 'category', category: PAID_FOR_SOMEONE_ID }), true);
  assert.equal(isNonSpendingVerdict({ type: 'category', category: SELF_TRANSFER_ID }), true);
  assert.equal(isNonSpendingVerdict({ type: 'exclude', reason: 'other' }), true);
  assert.equal(isNonSpendingVerdict({ type: 'category', category: categoryId('Food/Coffee') }), false);
});
