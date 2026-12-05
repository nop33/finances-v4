import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  avatarTone,
  formatBookedOn,
  formatConfidence,
  formatConfidenceShort,
  formatDayHeading,
  formatRate,
  merchantInitials,
  sourceLabel
} from './format.js';

test('merchantInitials uses the first two letters or words', () => {
  assert.equal(merchantInitials('Cafe Example'), 'CE');
  assert.equal(merchantInitials('Migros'), 'MI');
  assert.equal(merchantInitials('  '), '?');
});

test('formatBookedOn is a short weekday date', () => {
  assert.equal(formatBookedOn('2024-10-12'), 'Sat 12 Oct');
  assert.equal(formatDayHeading('2024-10-12'), '12 Oct 2024');
});

test('formatConfidence and rate stay compact', () => {
  assert.equal(formatConfidence(0.7), '70% sure');
  assert.equal(formatConfidenceShort(0.7), '70%');
  assert.equal(formatConfidenceShort(0), '');
  assert.equal(formatConfidence(0), 'No guess');
  assert.equal(formatRate(1.1164), '1.116');
  assert.equal(sourceLabel('neon'), 'Neon');
  assert.equal(avatarTone('cafe example'), avatarTone('cafe example'));
  assert.notEqual(avatarTone('cafe example'), avatarTone('shop example'));
});
