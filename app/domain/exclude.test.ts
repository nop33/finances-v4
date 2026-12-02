import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  excludeRuleMatches,
  firstMatchingExcludeRule,
  matchingExcludeRules,
  type ExcludeRule
} from './exclude.js';

const TRANSFER: ExcludeRule = {
  pattern: 'example broker',
  label: 'Example broker transfer',
  reason: 'transfer'
};

const EXACT_TOPUP: ExcludeRule = {
  pattern: 'example wallet',
  label: 'Example wallet top-up',
  reason: 'top-up',
  match: 'exact'
};

const CASES: Array<{
  name: string;
  rule: ExcludeRule;
  tx: { merchantRaw: string; description?: string };
  want: boolean;
}> = [
  {
    name: 'contains merchant',
    rule: TRANSFER,
    tx: { merchantRaw: 'Example Broker Out' },
    want: true
  },
  {
    name: 'contains is case-insensitive',
    rule: TRANSFER,
    tx: { merchantRaw: 'EXAMPLE BROKER' },
    want: true
  },
  {
    name: 'contains description',
    rule: TRANSFER,
    tx: { merchantRaw: 'Other Shop', description: 'sent to example broker' },
    want: true
  },
  {
    name: 'no match',
    rule: TRANSFER,
    tx: { merchantRaw: 'Cafe Example' },
    want: false
  },
  {
    name: 'empty pattern never matches',
    rule: { ...TRANSFER, pattern: '' },
    tx: { merchantRaw: 'Example Broker' },
    want: false
  },
  {
    name: 'exact merchant',
    rule: EXACT_TOPUP,
    tx: { merchantRaw: 'example wallet' },
    want: true
  },
  {
    name: 'exact does not substring',
    rule: EXACT_TOPUP,
    tx: { merchantRaw: 'example wallet extra' },
    want: false
  },
  {
    name: 'exact ignores description',
    rule: EXACT_TOPUP,
    tx: { merchantRaw: 'Other Shop', description: 'example wallet' },
    want: false
  }
];

test('excludeRuleMatches table', () => {
  for (const row of CASES) {
    assert.equal(excludeRuleMatches(row.rule, row.tx), row.want, row.name);
  }
});

test('matchingExcludeRules returns every hit in rule order', () => {
  const tx = { merchantRaw: 'Example Broker' };
  assert.deepEqual(matchingExcludeRules(tx, [EXACT_TOPUP, TRANSFER]), [TRANSFER]);
  assert.equal(firstMatchingExcludeRule(tx, [EXACT_TOPUP, TRANSFER]), TRANSFER);
  assert.equal(firstMatchingExcludeRule({ merchantRaw: 'Cafe Example' }, [TRANSFER]), undefined);
});
