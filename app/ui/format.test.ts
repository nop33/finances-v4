import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  avatarTone,
  flagLabel,
  formatBookedOn,
  formatBuildStamp,
  formatConfidence,
  formatConfidenceShort,
  formatDayHeading,
  formatRate,
  isWarnFlag,
  localIsoDate,
  merchantInitials,
  shortGitSha,
  sourceLabel
} from './format.js';
import { ICON_PATHS } from './lucide.js';

test('merchantInitials uses the first two letters or words', () => {
  assert.equal(merchantInitials('Cafe Example'), 'CE');
  assert.equal(merchantInitials('Migros'), 'MI');
  assert.equal(merchantInitials('  '), '?');
});

test('localIsoDate is the calendar date in local time', () => {
  assert.equal(localIsoDate(new Date(2024, 9, 12, 23, 30, 0)), '2024-10-12');
  assert.equal(localIsoDate(new Date(2024, 0, 5, 0, 0, 0)), '2024-01-05');
});

test('formatBookedOn is a short weekday date', () => {
  assert.equal(formatBookedOn('2024-10-12'), 'Sat 12 Oct');
  assert.equal(formatDayHeading('2024-10-12'), '12 Oct 2024');
});

test('formatBuildStamp is a muted short sha and Zurich date', () => {
  assert.equal(shortGitSha('41e243babcdef123'), '41e243b');
  assert.equal(shortGitSha('dev'), 'dev');
  assert.equal(formatBuildStamp('5d06cdfabcdef', '2026-12-07T13:28:40+01:00'), 'build 5d06cdf · 7 dec 2026 13:28');
  assert.equal(formatBuildStamp('41e243babcdef', '2026-12-07T12:56:00Z'), 'build 41e243b · 7 dec 2026 13:56');
  assert.equal(formatBuildStamp('41e243babcdef', '2026-07-15T12:00:00Z'), 'build 41e243b · 15 jul 2026 14:00');
  assert.equal(formatBuildStamp('dev', 'dev'), 'build dev');
  assert.equal(formatBuildStamp('dev', ''), 'build dev');
  assert.equal(formatBuildStamp('', 'not-a-date'), 'build dev');
});

test('formatConfidence and rate stay compact', () => {
  assert.equal(formatConfidence(0.7), '70% sure');
  assert.equal(formatConfidenceShort(0.7), '70%');
  assert.equal(formatConfidenceShort(0), '');
  assert.equal(formatConfidence(0), 'No guess');
  assert.equal(formatRate(1.1164), '1.116');
  assert.equal(sourceLabel('neon'), 'Neon');
  assert.equal(sourceLabel('splitwise'), 'Splitwise');
  assert.equal(sourceLabel('fixed'), 'Bill');
  assert.equal(sourceLabel('cash'), 'Cash');
  assert.equal(sourceLabel('twint'), 'Twint');
  assert.equal(avatarTone('cafe example'), avatarTone('cafe example'));
  assert.notEqual(avatarTone('cafe example'), avatarTone('shop example'));
});

test('flag labels are sentence case; warn flags include near_duplicate and unusual_amount', () => {
  assert.equal(flagLabel('new_merchant'), 'New merchant');
  assert.equal(flagLabel('pending'), 'Pending');
  assert.equal(flagLabel('fx_missing'), 'FX missing');
  assert.equal(flagLabel('near_duplicate'), 'Near duplicate');
  assert.equal(flagLabel('unusual_amount'), 'Unusual amount');
  assert.equal(flagLabel('fixed_changed'), 'Fixed changed');
  assert.equal(flagLabel('payback_overdue'), 'Payback overdue');
  assert.equal(flagLabel('paid_back'), 'Paid back');
  assert.equal(flagLabel('waiting_for_payback'), 'Waiting for payback');
  assert.equal(flagLabel('splitwise'), 'Splitwise');
  assert.equal(flagLabel('custom_note'), 'Custom note');
  assert.equal(isWarnFlag('fx_missing'), true);
  assert.equal(isWarnFlag('fixed_changed'), true);
  assert.equal(isWarnFlag('near_duplicate'), true);
  assert.equal(isWarnFlag('unusual_amount'), true);
  assert.equal(isWarnFlag('payback_overdue'), true);
  assert.equal(isWarnFlag('new_merchant'), false);
  assert.equal(isWarnFlag('pending'), false);
  assert.equal(isWarnFlag('paid_back'), false);
  assert.equal(isWarnFlag('waiting_for_payback'), false);
  assert.ok('alert-triangle' in ICON_PATHS);
});
