import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isoDate } from './dates.js';
import { merchantKey, txId } from './ids.js';
import { cents } from './money.js';
import {
  PAIR_AMBIGUOUS_CONFIDENCE,
  PAIR_UNIQUE_CONFIDENCE,
  matchSelfTransfers,
  transferPairKey
} from './transfer.js';
import { SELF_TRANSFER_ID } from './buckets.js';
import type { Decision, RawTransaction } from './types.js';

function raw(
  over: Partial<Omit<RawTransaction, 'id'>> & { id: string; amount: number }
): RawTransaction {
  return {
    source: 'neon',
    account: 'neon-chf',
    bookedOn: isoDate('2026-11-10'),
    merchantRaw: 'Example Vault',
    merchantKey: merchantKey('example vault'),
    merchantKeyVersion: 1,
    original: { amount: cents(over.amount), currency: 'CHF' },
    chf: { amount: cents(over.amount), fx: null, status: 'ok' },
    pending: false,
    ...over,
    id: txId(over.id)
  };
}

function decided(id: string, verdict: Decision['verdict']): Decision {
  return {
    txId: txId(id),
    verdict,
    rememberMerchant: true,
    decidedAt: '2026-11-10T12:00:00.000Z',
    decidedBy: 'ui',
    rev: 0
  };
}

test('exact opposite amounts on different sources pair uniquely', () => {
  const out = raw({
    id: 'tx-out',
    source: 'neon',
    account: 'neon-chf',
    merchantRaw: 'Example Card Bill',
    merchantKey: merchantKey('example card bill'),
    amount: 12500
  });
  const inn = raw({
    id: 'tx-in',
    source: 'cembra',
    account: 'card-1',
    bookedOn: isoDate('2026-11-10'),
    merchantRaw: 'Payment Received',
    merchantKey: merchantKey('payment received'),
    amount: -12500
  });
  const { unique, matches } = matchSelfTransfers({
    txs: [out, inn],
    decisions: new Map(),
    suppressed: new Set()
  });
  assert.deepEqual(unique, [{ a: out.id, b: inn.id }]);
  assert.equal(matches.get(out.id)?.unique, true);
  assert.equal(matches.get(out.id)?.confidence, PAIR_UNIQUE_CONFIDENCE);
  assert.equal(matches.get(out.id)?.counterpartId, inn.id);
  assert.equal(matches.get(inn.id)?.counterpartId, out.id);
});

test('pairs within ±3 days and skips a 4-day miss', () => {
  const out = raw({ id: 'tx-out', source: 'neon', account: 'main', amount: 8000 });
  const inn = raw({
    id: 'tx-in',
    source: 'revolut',
    account: 'rev-chf',
    bookedOn: isoDate('2026-11-13'),
    merchantRaw: 'Example Top Up',
    merchantKey: merchantKey('example top up'),
    amount: -8000
  });
  const late = raw({
    id: 'tx-late',
    source: 'revolut',
    account: 'rev-chf',
    bookedOn: isoDate('2026-11-14'),
    merchantRaw: 'Example Top Up',
    merchantKey: merchantKey('example top up'),
    amount: -8000
  });
  const hit = matchSelfTransfers({
    txs: [out, inn],
    decisions: new Map(),
    suppressed: new Set()
  });
  assert.equal(hit.unique.length, 1);
  const miss = matchSelfTransfers({
    txs: [out, late],
    decisions: new Map(),
    suppressed: new Set()
  });
  assert.equal(miss.unique.length, 0);
  assert.equal(miss.matches.size, 0);
});

test('ambiguous 1-to-many does not link and lowers confidence', () => {
  const out = raw({ id: 'tx-out', source: 'neon', account: 'main', amount: 5000 });
  const a = raw({
    id: 'tx-a',
    source: 'revolut',
    account: 'rev-a',
    merchantRaw: 'In A',
    merchantKey: merchantKey('in a'),
    amount: -5000
  });
  const b = raw({
    id: 'tx-b',
    source: 'cembra',
    account: 'card-1',
    merchantRaw: 'In B',
    merchantKey: merchantKey('in b'),
    amount: -5000
  });
  const { unique, matches } = matchSelfTransfers({
    txs: [out, a, b],
    decisions: new Map(),
    suppressed: new Set()
  });
  assert.deepEqual(unique, []);
  assert.equal(matches.get(out.id)?.unique, false);
  assert.equal(matches.get(out.id)?.confidence, PAIR_AMBIGUOUS_CONFIDENCE);
  assert.equal(matches.get(a.id)?.unique, false);
  assert.equal(matches.get(b.id)?.unique, false);
});

test('same-day identical amounts are 1:1 and not double-paired', () => {
  const out1 = raw({
    id: 'tx-out-1',
    source: 'neon',
    account: 'vault-a',
    merchantRaw: 'To Vault B',
    merchantKey: merchantKey('to vault b'),
    amount: 3000
  });
  const out2 = raw({
    id: 'tx-out-2',
    source: 'neon',
    account: 'vault-c',
    merchantRaw: 'To Vault D',
    merchantKey: merchantKey('to vault d'),
    amount: 3000
  });
  const in1 = raw({
    id: 'tx-in-1',
    source: 'neon',
    account: 'vault-b',
    merchantRaw: 'From Vault A',
    merchantKey: merchantKey('from vault a'),
    amount: -3000
  });
  const in2 = raw({
    id: 'tx-in-2',
    source: 'neon',
    account: 'vault-d',
    merchantRaw: 'From Vault C',
    merchantKey: merchantKey('from vault c'),
    amount: -3000
  });
  const { unique, matches } = matchSelfTransfers({
    txs: [out1, out2, in1, in2],
    decisions: new Map(),
    suppressed: new Set()
  });
  assert.equal(unique.length, 2);
  const used = new Set<string>();
  for (const pair of unique) {
    assert.equal(used.has(pair.a), false);
    assert.equal(used.has(pair.b), false);
    used.add(pair.a);
    used.add(pair.b);
  }
  assert.equal(used.size, 4);
  assert.equal(matches.get(out1.id)?.unique, true);
  assert.equal(matches.get(out2.id)?.unique, true);
});

test('a user spending category blocks pairing; Self transfer does not', () => {
  const out = raw({ id: 'tx-out', source: 'neon', account: 'main', amount: 4000 });
  const inn = raw({
    id: 'tx-in',
    source: 'revolut',
    account: 'rev',
    merchantRaw: 'In',
    merchantKey: merchantKey('in'),
    amount: -4000
  });
  const blocked = matchSelfTransfers({
    txs: [out, inn],
    decisions: new Map([
      [out.id, decided('tx-out', { type: 'category', category: 'coffee' as never })]
    ]),
    suppressed: new Set()
  });
  assert.equal(blocked.unique.length, 0);

  const allowed = matchSelfTransfers({
    txs: [out, inn],
    decisions: new Map([
      [out.id, decided('tx-out', { type: 'category', category: SELF_TRANSFER_ID })]
    ]),
    suppressed: new Set()
  });
  assert.equal(allowed.unique.length, 1);
});

test('suppressed pairs are not linked again', () => {
  const out = raw({ id: 'tx-out', source: 'neon', account: 'main', amount: 2100 });
  const inn = raw({
    id: 'tx-in',
    source: 'revolut',
    account: 'rev',
    merchantRaw: 'In',
    merchantKey: merchantKey('in'),
    amount: -2100
  });
  const { unique } = matchSelfTransfers({
    txs: [out, inn],
    decisions: new Map(),
    suppressed: new Set([transferPairKey(out.id, inn.id)])
  });
  assert.equal(unique.length, 0);
});
