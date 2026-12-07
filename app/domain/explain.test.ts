import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yearMonth } from './dates.js';
import { categoryId, merchantKey, txId } from './ids.js';
import { cents } from './money.js';
import { explain } from './explain.js';
import type { Reason } from './types.js';

const CASES: Array<{ name: string; reasons: Reason[]; want: string }> = [
  {
    name: 'empty is none',
    reasons: [],
    want: 'no matching memory or rule'
  },
  {
    name: 'none',
    reasons: [{ t: 'none' }],
    want: 'no matching memory or rule'
  },
  {
    name: 'memory category singular uses',
    reasons: [
      { t: 'memory', merchantKey: merchantKey('cafe example'), uses: 1, category: categoryId('coffee') }
    ],
    want: 'merchant memory: cafe example filed as coffee (1 use)'
  },
  {
    name: 'memory category plural uses',
    reasons: [
      { t: 'memory', merchantKey: merchantKey('cafe example'), uses: 3, category: categoryId('coffee') }
    ],
    want: 'merchant memory: cafe example filed as coffee (3 uses)'
  },
  {
    name: 'memory exclude',
    reasons: [
      {
        t: 'memory',
        merchantKey: merchantKey('example wallet'),
        uses: 2,
        exclude: 'top-up'
      }
    ],
    want: 'merchant memory: example wallet excluded as top-up (2 uses)'
  },
  {
    name: 'rule',
    reasons: [{ t: 'rule', pattern: 'cafe example', category: categoryId('coffee') }],
    want: 'rule: contains "cafe example"'
  },
  {
    name: 'exclude rule',
    reasons: [{ t: 'exclude_rule', label: 'Example broker transfer' }],
    want: 'exclude rule: Example broker transfer'
  },
  {
    name: 'own account',
    reasons: [{ t: 'own_account', payee: 'Example Exchange' }],
    want: 'you marked Example Exchange as your own account'
  },
  {
    name: 'self transfer pair',
    reasons: [
      {
        t: 'self_transfer_pair',
        counterpartId: txId('tx-in'),
        source: 'neon',
        date: '2026-11-12',
        amount: cents(-5000)
      }
    ],
    want: 'matches +50.00 on neon on 2026-11-12'
  },
  {
    name: 'memory and agreeing rule',
    reasons: [
      { t: 'memory', merchantKey: merchantKey('cafe example'), uses: 2, category: categoryId('coffee') },
      { t: 'rule', pattern: 'cafe', category: categoryId('coffee') }
    ],
    want: 'merchant memory: cafe example filed as coffee (2 uses); rule: contains "cafe"'
  },
  {
    name: 'fixed bill and splitwise are typed even if unused this unit',
    reasons: [
      { t: 'fixed_bill', billId: 'rent-example', expected: cents(100000) },
      { t: 'splitwise_link', txId: txId('tx-sw-1') }
    ],
    want: 'fixed bill: rent-example; splitwise: tx-sw-1'
  },
  {
    name: 'fixed bill paid late names the covered month',
    reasons: [
      {
        t: 'fixed_bill',
        billId: 'example-health',
        expected: cents(10000),
        coversMonth: yearMonth('2024-10'),
        paidLate: true
      }
    ],
    want: 'covers example-health for 2024-10 (paid late)'
  }
];

test('explain table is deterministic', () => {
  for (const row of CASES) {
    assert.equal(explain(row.reasons), row.want, row.name);
    assert.equal(explain(row.reasons), explain(row.reasons), row.name);
  }
});
