import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ATTENTION_CONFIDENCE,
  hasAttentionFlag,
  isCategorised,
  isReviewed,
  needsAttention,
  type AttentionTx
} from './attention.js';
import { IGNORE_ID, SELF_TRANSFER_ID } from './buckets.js';
import { categoryId, txId } from './ids.js';
import { cents } from './money.js';
import type { Decision, Suggestion } from './types.js';

const COFFEE = categoryId('coffee');

function suggestion(over: Partial<Suggestion> = {}): Suggestion {
  return {
    verdict: { type: 'none' },
    confidence: 0,
    reasons: [{ t: 'none' }],
    flags: [],
    ...over
  };
}

function decision(over: Partial<Decision> = {}): Decision {
  return {
    txId: txId('tx-cafe'),
    verdict: { type: 'category', category: COFFEE },
    rememberMerchant: true,
    decidedAt: '2024-10-20T08:00:00.000Z',
    decidedBy: 'ui',
    rev: 1,
    ...over
  };
}

function tx(over: Partial<AttentionTx> = {}): AttentionTx {
  return {
    kind: 'tx',
    decision: null,
    suggestion: suggestion(),
    ...over
  };
}

test('isReviewed is derived: categorised (has a decision) is done', () => {
  assert.equal(isReviewed(null), false);
  assert.equal(isReviewed(undefined), false);
  assert.equal(isReviewed(decision()), true);
  assert.equal(
    isReviewed(decision({ verdict: { type: 'exclude', reason: 'transfer' } })),
    true
  );
  assert.equal(
    isReviewed(
      decision({
        verdict: {
          type: 'split',
          parts: [
            { category: COFFEE, amount: cents(500) },
            { category: categoryId('snacks'), amount: cents(500) }
          ]
        }
      })
    ),
    true
  );
});

test('isCategorised counts a saved decision or a non-none suggestion', () => {
  assert.equal(isCategorised(tx()), false);
  assert.equal(
    isCategorised(tx({ suggestion: suggestion({ verdict: { type: 'category', category: COFFEE } }) })),
    true
  );
  assert.equal(isCategorised(tx({ decision: decision() })), true);
});

test('needsAttention: uncategorised, listed flags, or auto-category confidence < 70%', () => {
  assert.equal(needsAttention(tx()), true);

  const high = tx({
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: ATTENTION_CONFIDENCE,
      flags: []
    })
  });
  assert.equal(needsAttention(high), false);

  const low = tx({
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.69,
      flags: []
    })
  });
  assert.equal(needsAttention(low), true);

  const newMerchant = tx({
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.9,
      flags: ['new_merchant']
    })
  });
  assert.equal(needsAttention(newMerchant), true);

  const savedNew = tx({
    decision: decision(),
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.9,
      flags: ['new_merchant']
    })
  });
  assert.equal(needsAttention(savedNew), true);

  const unusual = tx({
    decision: decision(),
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.9,
      flags: ['unusual_amount']
    })
  });
  assert.equal(needsAttention(unusual), true);

  const duplicate = tx({
    decision: decision(),
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.95,
      flags: ['near_duplicate']
    })
  });
  assert.equal(needsAttention(duplicate), true);

  const fx = tx({
    decision: decision(),
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.95,
      flags: ['fx_missing']
    })
  });
  assert.equal(needsAttention(fx), true);

  const changed = tx({
    decision: decision(),
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.95,
      flags: ['fixed_changed']
    })
  });
  assert.equal(needsAttention(changed), true);

  const overdueOnly = tx({
    decision: decision(),
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.95,
      flags: ['payback_overdue']
    })
  });
  assert.equal(needsAttention(overdueOnly), false);

  const savedLowAuto = tx({
    decision: decision(),
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.6,
      flags: []
    })
  });
  assert.equal(needsAttention(savedLowAuto), false);

  const savedOk = tx({
    decision: decision(),
    suggestion: suggestion({
      verdict: { type: 'category', category: COFFEE },
      confidence: 0.7,
      flags: []
    })
  });
  assert.equal(needsAttention(savedOk), false);
});

test('needsAttention: unacked missing/changed recurring flags only', () => {
  assert.equal(needsAttention({ kind: 'fixed_flag', ack: null }), true);
  assert.equal(needsAttention({ kind: 'fixed_flag', ack: { month: '2024-10' } }), false);
});

test('hasAttentionFlag is the listed set only', () => {
  assert.equal(hasAttentionFlag([]), false);
  assert.equal(hasAttentionFlag(['payback_overdue', 'pending']), false);
  assert.equal(hasAttentionFlag(['new_merchant']), true);
  assert.equal(hasAttentionFlag(['unusual_amount']), true);
  assert.equal(hasAttentionFlag(['near_duplicate']), true);
  assert.equal(hasAttentionFlag(['fx_missing']), true);
  assert.equal(hasAttentionFlag(['fixed_changed']), true);
});

test('Self transfer and Ignore are categorised; Ignore without a note needs attention', () => {
  const self = tx({
    decision: decision({ verdict: { type: 'category', category: SELF_TRANSFER_ID } }),
    suggestion: suggestion({
      verdict: { type: 'category', category: SELF_TRANSFER_ID },
      confidence: 0.9,
      flags: []
    })
  });
  assert.equal(isCategorised(self), true);
  assert.equal(needsAttention(self), false);

  const ignoreNoted = tx({
    decision: decision({
      verdict: { type: 'category', category: IGNORE_ID },
      note: 'duplicate of a test row'
    }),
    suggestion: suggestion({
      verdict: { type: 'category', category: IGNORE_ID },
      confidence: 1,
      flags: []
    })
  });
  assert.equal(isCategorised(ignoreNoted), true);
  assert.equal(needsAttention(ignoreNoted), false);

  const ignoreEmpty = tx({
    decision: decision({ verdict: { type: 'category', category: IGNORE_ID } }),
    suggestion: suggestion({
      verdict: { type: 'category', category: IGNORE_ID },
      confidence: 1,
      flags: []
    })
  });
  assert.equal(isCategorised(ignoreEmpty), true);
  assert.equal(needsAttention(ignoreEmpty), true);
});
