import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SALARY_ID, SELF_TRANSFER_ID } from './buckets.js';
import { isoDate } from './dates.js';
import { categoryId, merchantKey, txId } from './ids.js';
import { explain } from './explain.js';
import type { ExcludeRule } from './exclude.js';
import { merchantKeyFromRaw, type MerchantMemory } from './merchant.js';
import { cents } from './money.js';
import {
  applySelfTransferMatch,
  memoryConfidence,
  suggest,
  type CategorisationRule,
  type SuggestContext,
  type SuggestTx
} from './suggest.js';
import type { Suggestion, SuggestionVerdict } from './types.js';

const COFFEE = categoryId('coffee');
const SNACKS = categoryId('snacks');

const EXCLUDE_BROKER: ExcludeRule = {
  pattern: 'example broker',
  label: 'Example broker transfer',
  reason: 'transfer'
};

const RULE_CAFE: CategorisationRule = { pattern: 'cafe example', category: COFFEE };
const RULE_SNACKS: CategorisationRule = { pattern: 'cafe example', category: SNACKS };

function memory(over: Partial<MerchantMemory> = {}): MerchantMemory {
  return {
    merchantKey: merchantKey('cafe example'),
    verdict: { type: 'category', category: COFFEE },
    uses: 2,
    decidedAt: '2026-01-12T08:00:00.000Z',
    ...over
  };
}

function ctx(over: Partial<SuggestContext> = {}): SuggestContext {
  return {
    memory: [],
    excludeRules: [],
    categorisationRules: [],
    ...over
  };
}

function reasonTs(suggestion: Suggestion): Array<Suggestion['reasons'][number]['t']> {
  return suggestion.reasons.map((reason) => reason.t);
}

const CASES: Array<{
  name: string;
  tx: SuggestTx;
  ctx: SuggestContext;
  wantVerdict: SuggestionVerdict;
  wantReasons: Array<Suggestion['reasons'][number]['t']>;
  wantFlags: Suggestion['flags'];
  wantConfidence: number;
  explainIncludes?: string;
}> = [
  {
    name: 'none when nothing matches',
    tx: { merchantRaw: 'Mystery Kiosk' },
    ctx: ctx(),
    wantVerdict: { type: 'none' },
    wantReasons: ['none'],
    wantFlags: ['new_merchant'],
    wantConfidence: 0,
    explainIncludes: 'no matching memory or rule'
  },
  {
    name: 'employer rule files as Salary',
    tx: { merchantRaw: 'Example Employer AG' },
    ctx: ctx({
      categorisationRules: [{ pattern: 'example employer', category: SALARY_ID }]
    }),
    wantVerdict: { type: 'category', category: SALARY_ID },
    wantReasons: ['rule'],
    wantFlags: ['new_merchant'],
    wantConfidence: 0.7,
    explainIncludes: 'rule: contains "example employer"'
  },
  {
    name: 'exclude rule wins over memory and categorisation',
    tx: { merchantRaw: 'Example Broker Out' },
    ctx: ctx({
      memory: [
        memory({
          merchantKey: merchantKeyFromRaw('Example Broker Out'),
          verdict: { type: 'category', category: COFFEE }
        })
      ],
      excludeRules: [EXCLUDE_BROKER],
      categorisationRules: [{ pattern: 'example broker', category: COFFEE }]
    }),
    wantVerdict: { type: 'category', category: SELF_TRANSFER_ID },
    wantReasons: ['exclude_rule'],
    wantFlags: [],
    wantConfidence: 0.99,
    explainIncludes: 'exclude rule: Example broker transfer'
  },
  {
    name: 'memory is the verdict when not overridden',
    tx: { merchantRaw: 'Twint*Cafe Example Zurich' },
    ctx: ctx({ memory: [memory({ uses: 3 })] }),
    wantVerdict: { type: 'category', category: COFFEE },
    wantReasons: ['memory'],
    wantFlags: [],
    wantConfidence: memoryConfidence(3),
    explainIncludes: '3 uses'
  },
  {
    name: 'memory exclude is remembered the same way',
    tx: { merchantRaw: 'Example Wallet' },
    ctx: ctx({
      memory: [
        memory({
          merchantKey: merchantKey('example wallet'),
          verdict: { type: 'exclude', reason: 'top-up' },
          uses: 1
        })
      ]
    }),
    wantVerdict: { type: 'exclude', reason: 'top-up' },
    wantReasons: ['memory'],
    wantFlags: [],
    wantConfidence: memoryConfidence(1)
  },
  {
    name: 'learned Self transfer uses own-account explanation',
    tx: { merchantRaw: 'Example Exchange' },
    ctx: ctx({
      memory: [
        memory({
          merchantKey: merchantKeyFromRaw('Example Exchange'),
          verdict: { type: 'category', category: SELF_TRANSFER_ID },
          uses: 1
        })
      ]
    }),
    wantVerdict: { type: 'category', category: SELF_TRANSFER_ID },
    wantReasons: ['own_account'],
    wantFlags: [],
    wantConfidence: memoryConfidence(1),
    explainIncludes: 'you marked Example Exchange as your own account'
  },
  {
    name: 'categorisation rule when there is no memory',
    tx: { merchantRaw: 'Cafe Example' },
    ctx: ctx({ categorisationRules: [RULE_CAFE] }),
    wantVerdict: { type: 'category', category: COFFEE },
    wantReasons: ['rule'],
    wantFlags: ['new_merchant'],
    wantConfidence: 0.7,
    explainIncludes: 'rule: contains "cafe example"'
  },
  {
    name: 'memory and agreeing rule both appear with raised confidence',
    tx: { merchantRaw: 'Cafe Example' },
    ctx: ctx({ memory: [memory({ uses: 2 })], categorisationRules: [RULE_CAFE] }),
    wantVerdict: { type: 'category', category: COFFEE },
    wantReasons: ['memory', 'rule'],
    wantFlags: [],
    wantConfidence: Math.min(0.99, memoryConfidence(2) + 0.15)
  },
  {
    name: 'disagreeing rule is ignored when memory is present',
    tx: { merchantRaw: 'Cafe Example' },
    ctx: ctx({ memory: [memory({ uses: 1 })], categorisationRules: [RULE_SNACKS] }),
    wantVerdict: { type: 'category', category: COFFEE },
    wantReasons: ['memory'],
    wantFlags: [],
    wantConfidence: memoryConfidence(1)
  },
  {
    name: 'new_merchant when the key has no memory',
    tx: { merchantRaw: 'Cafe Example', fxStatus: 'ok' },
    ctx: ctx({ memory: [memory({ merchantKey: merchantKey('example bakery') })] }),
    wantVerdict: { type: 'none' },
    wantReasons: ['none'],
    wantFlags: ['new_merchant'],
    wantConfidence: 0
  },
  {
    name: 'fx_missing is flagged without guessing a category',
    tx: { merchantRaw: 'Foreign Example Kiosk', fxStatus: 'fx_missing' },
    ctx: ctx(),
    wantVerdict: { type: 'none' },
    wantReasons: ['none'],
    wantFlags: ['new_merchant', 'fx_missing'],
    wantConfidence: 0
  },
  {
    name: 'fx_missing still flags when memory hits',
    tx: { merchantRaw: 'Cafe Example', fxStatus: 'fx_missing' },
    ctx: ctx({ memory: [memory()] }),
    wantVerdict: { type: 'category', category: COFFEE },
    wantReasons: ['memory'],
    wantFlags: ['fx_missing'],
    wantConfidence: memoryConfidence(2)
  }
];

test('suggest precedence table', () => {
  for (const row of CASES) {
    const got = suggest(row.tx, row.ctx);
    assert.deepEqual(got.verdict, row.wantVerdict, row.name);
    assert.deepEqual(reasonTs(got), row.wantReasons, row.name);
    assert.deepEqual(got.flags, row.wantFlags, row.name);
    assert.equal(got.confidence, row.wantConfidence, row.name);
    if (row.explainIncludes) {
      assert.match(explain(got.reasons), new RegExp(row.explainIncludes), row.name);
    }
  }
});

test('suggest does not write into the context', () => {
  const context = ctx({ memory: [memory()], categorisationRules: [RULE_CAFE] });
  const before = structuredClone(context);
  suggest({ merchantRaw: 'Cafe Example' }, context);
  assert.deepEqual(context, before);
});

test('memory reason includes uses', () => {
  const got = suggest({ merchantRaw: 'Cafe Example' }, ctx({ memory: [memory({ uses: 4 })] }));
  assert.equal(got.reasons[0]?.t, 'memory');
  if (got.reasons[0]?.t === 'memory') {
    assert.equal(got.reasons[0].uses, 4);
    assert.equal(got.reasons[0].merchantKey, merchantKey('cafe example'));
  }
});

test('fixed coverage adds a reason without changing exclude → memory → rule → none', () => {
  const fixed = { billId: 'example-rent', expected: cents(80000), changed: true as const };
  const excluded = suggest(
    { merchantRaw: 'Example Broker Out', fixed },
    ctx({ excludeRules: [EXCLUDE_BROKER] })
  );
  assert.deepEqual(excluded.verdict, { type: 'category', category: SELF_TRANSFER_ID });
  assert.deepEqual(reasonTs(excluded), ['exclude_rule']);
  assert.equal(excluded.flags.includes('fixed_changed'), false);

  const none = suggest({ merchantRaw: 'Example Landlord Inc', fixed }, ctx());
  assert.deepEqual(none.verdict, { type: 'none' });
  assert.deepEqual(reasonTs(none), ['fixed_bill']);
  assert.deepEqual(none.flags, ['new_merchant', 'fixed_changed']);
  if (none.reasons[0]?.t === 'fixed_bill') {
    assert.equal(none.reasons[0].billId, 'example-rent');
    assert.equal(none.reasons[0].expected, 80000);
  }

  const remembered = suggest(
    { merchantRaw: 'Cafe Example', fixed: { billId: 'example-rent', expected: cents(80000) } },
    ctx({ memory: [memory({ uses: 2 })] })
  );
  assert.deepEqual(remembered.verdict, { type: 'category', category: COFFEE });
  assert.deepEqual(reasonTs(remembered), ['memory', 'fixed_bill']);
  assert.equal(remembered.flags.includes('fixed_changed'), false);
});

test('unique pair overlay replaces a spending suggestion; ambiguous only fills none', () => {
  const none: Suggestion = {
    verdict: { type: 'none' },
    confidence: 0,
    reasons: [{ t: 'none' }],
    flags: ['new_merchant']
  };
  const coffee: Suggestion = {
    verdict: { type: 'category', category: COFFEE },
    confidence: memoryConfidence(2),
    reasons: [{ t: 'memory', merchantKey: merchantKey('cafe example'), uses: 2, category: COFFEE }],
    flags: []
  };
  const unique = {
    counterpartId: txId('tx-in'),
    counterpartSource: 'neon',
    counterpartAccount: 'neon-chf',
    counterpartDate: isoDate('2026-11-12'),
    counterpartMerchant: 'Example Vault',
    counterpartAmount: cents(-5000),
    unique: true,
    confidence: 0.9
  };
  const fromCoffee = applySelfTransferMatch(coffee, unique);
  assert.deepEqual(fromCoffee.verdict, { type: 'category', category: SELF_TRANSFER_ID });
  assert.equal(fromCoffee.reasons[0]?.t, 'self_transfer_pair');
  const fromNoneUnique = applySelfTransferMatch(none, unique);
  assert.equal(fromNoneUnique.flags.includes('new_merchant'), false);
  const amb = applySelfTransferMatch(coffee, { ...unique, unique: false, confidence: 0.45 });
  assert.deepEqual(amb.verdict, coffee.verdict);
  const filled = applySelfTransferMatch(none, { ...unique, unique: false, confidence: 0.45 });
  assert.deepEqual(filled.verdict, { type: 'category', category: SELF_TRANSFER_ID });
  assert.equal(filled.confidence, 0.45);
});
