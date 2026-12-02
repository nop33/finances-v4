import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categoryId, merchantKey, txId } from './ids.js';
import {
  merchantKeyFromRaw,
  normalizeMerchant,
  projectMerchantMemory,
  type MemoryInput
} from './merchant.js';

const CASES: Array<[string, string]> = [
  ['Twint*Cafe Example', 'cafe example'],
  ['SumUp*Example Bakery', 'example bakery'],
  ['PayPal *Example Shop', 'example shop'],
  ['SQ *Example Diner', 'example diner'],
  ['Square*Example Mart', 'example mart'],
  ['Stripe*Example Store', 'example store'],
  ['Zettle*Example Bar', 'example bar'],
  ['Cafe Example 1234', 'cafe example'],
  ['Shop Example****5678', 'shop example'],
  ['Cafe Example Card 9999', 'cafe example'],
  ['Cafe Example Zurich', 'cafe example'],
  ['Cafe Example Zürich', 'cafe example'],
  ['Shop Example ZH', 'shop example'],
  ['Market Example Switzerland', 'market example'],
  ['Bakery Example Geneva', 'bakery example'],
  ['Example Cleaner 14.10.', 'example cleaner'],
  ['Example Cleaner 11.11.', 'example cleaner'],
  ['Example Cleaner 25.11.2026', 'example cleaner'],
  ['Example Cleaner 25/11', 'example cleaner'],
  ['EXAMPLESHOP Fil. 101', 'exampleshop'],
  ['EXAMPLESHOP Fil. 202', 'exampleshop'],
  ['EXAMPLESHOP Filiale 303', 'exampleshop'],
  ['EXAMPLE STORE 25', 'example store'],
  ['EXAMPLE STORE 12', 'example store'],
  ['EXAMPLECHAIN-1111 NORTH Rail', 'examplechain'],
  ['EXAMPLECHAIN-2222 SOUTH Hub', 'examplechain'],
  ['EXAMPLECHAIN M Town Limm', 'examplechain'],
  ['Twint*Cafe Example 1234 Zurich', 'cafe example'],
  ['EXAMPLESHOP Fil. 101 25.11.', 'exampleshop'],
  ['EXAMPLESHOP Fil. 202 11.11.', 'exampleshop']
];

test('normalizeMerchant table', () => {
  for (const [raw, want] of CASES) {
    assert.equal(normalizeMerchant(raw), want, raw);
    assert.equal(merchantKeyFromRaw(raw), merchantKey(want), raw);
  }
});

test('normalizeMerchant does not merge merchants that differ by a word', () => {
  assert.notEqual(normalizeMerchant('EXAMPLE PLACE'), normalizeMerchant('EXAMPLE KING'));
  assert.equal(normalizeMerchant('EXAMPLE PLACE'), 'example place');
  assert.equal(normalizeMerchant('EXAMPLE KING'), 'example king');
});

test('normalizeMerchant falls back when stripping would empty the key', () => {
  assert.equal(normalizeMerchant('1234'), '1234');
  assert.equal(merchantKeyFromRaw('1234'), merchantKey('1234'));
});

function remembered(over: Partial<MemoryInput> & Pick<MemoryInput, 'txId' | 'merchantRaw'>): MemoryInput {
  return {
    verdict: { type: 'category', category: categoryId('coffee') },
    rememberMerchant: true,
    decidedAt: '2026-01-16T08:00:00.000Z',
    ...over
  };
}

test('projectMerchantMemory keeps the latest remembered lesson per key', () => {
  const coffee = categoryId('coffee');
  const snacks = categoryId('snacks');
  const rows: MemoryInput[] = [
    remembered({
      txId: txId('tx-1'),
      merchantRaw: 'Cafe Example',
      verdict: { type: 'category', category: coffee },
      decidedAt: '2026-01-10T08:00:00.000Z'
    }),
    remembered({
      txId: txId('tx-2'),
      merchantRaw: 'Twint*Cafe Example Zurich',
      verdict: { type: 'category', category: snacks },
      decidedAt: '2026-01-12T08:00:00.000Z'
    }),
    remembered({
      txId: txId('tx-3'),
      merchantRaw: 'Example Bakery',
      verdict: { type: 'exclude', reason: 'top-up' },
      decidedAt: '2026-01-11T08:00:00.000Z'
    })
  ];
  const view = projectMerchantMemory(rows);
  assert.deepEqual(view, [
    {
      merchantKey: merchantKey('cafe example'),
      verdict: { type: 'category', category: snacks },
      uses: 1,
      decidedAt: '2026-01-12T08:00:00.000Z'
    },
    {
      merchantKey: merchantKey('example bakery'),
      verdict: { type: 'exclude', reason: 'top-up' },
      uses: 1,
      decidedAt: '2026-01-11T08:00:00.000Z'
    }
  ]);
});

test('projectMerchantMemory counts uses for the latest category or verdict', () => {
  const coffee = categoryId('coffee');
  const snacks = categoryId('snacks');
  const view = projectMerchantMemory([
    remembered({
      txId: txId('tx-1'),
      merchantRaw: 'Cafe Example',
      verdict: { type: 'category', category: coffee },
      decidedAt: '2026-01-10T08:00:00.000Z'
    }),
    remembered({
      txId: txId('tx-2'),
      merchantRaw: 'Cafe Example',
      verdict: { type: 'category', category: coffee },
      decidedAt: '2026-01-11T08:00:00.000Z'
    }),
    remembered({
      txId: txId('tx-3'),
      merchantRaw: 'Cafe Example',
      verdict: { type: 'category', category: snacks },
      decidedAt: '2026-01-09T08:00:00.000Z'
    })
  ]);
  assert.equal(view.length, 1);
  assert.equal(view[0]?.uses, 2);
  assert.deepEqual(view[0]?.verdict, { type: 'category', category: coffee });
});

test('just this one never enters merchant memory', () => {
  const view = projectMerchantMemory([
    remembered({
      txId: txId('tx-1'),
      merchantRaw: 'Cafe Example',
      rememberMerchant: false
    })
  ]);
  assert.deepEqual(view, []);
});

test('undo of the latest remembered decision lets an older lesson reappear', () => {
  const coffee = categoryId('coffee');
  const snacks = categoryId('snacks');
  const older = remembered({
    txId: txId('tx-1'),
    merchantRaw: 'Cafe Example',
    verdict: { type: 'category', category: coffee },
    decidedAt: '2026-01-10T08:00:00.000Z'
  });
  const newer = remembered({
    txId: txId('tx-2'),
    merchantRaw: 'Cafe Example',
    verdict: { type: 'category', category: snacks },
    decidedAt: '2026-01-12T08:00:00.000Z'
  });
  const before = projectMerchantMemory([older, newer]);
  assert.deepEqual(before[0]?.verdict, { type: 'category', category: snacks });
  const afterUndo = projectMerchantMemory([older]);
  assert.deepEqual(afterUndo[0]?.verdict, { type: 'category', category: coffee });
  assert.deepEqual(projectMerchantMemory([]), []);
});
