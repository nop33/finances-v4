import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsAttention } from './attention.js';
import { IGNORE_ID, SALARY_ID } from './buckets.js';
import { isoDate, yearMonth } from './dates.js';
import { buildExpencesRow } from './expences.js';
import { categoryId, merchantKey, txId } from './ids.js';
import { cents } from './money.js';
import { resolveMonth, type ResolveMonthInput, type Rules } from './resolve.js';
import { suggest } from './suggest.js';
import type { Category, Decision, RawTransaction } from './types.js';

const OCT = yearMonth('2024-10');
const COFFEE = categoryId('coffee');
const CATEGORIES: Category[] = [
  { id: COFFEE, group: 'Food', leaf: 'Coffee', tier: 'want', active: true },
  { id: SALARY_ID, group: 'Income', leaf: 'Salary', tier: 'want', active: true, kind: 'income' },
  { id: IGNORE_ID, group: 'Exclude', leaf: 'Ignore', tier: 'want', active: true }
];
const COLS = { coffee: 'C' };
const EMPTY_RULES: Rules = { exclude: [], categorisation: [] };

function raw(
  over: Partial<Omit<RawTransaction, 'id'>> & { id: string } & Partial<Pick<RawTransaction, 'chf'>>
): RawTransaction {
  const amount = over.chf?.amount ?? cents(1250);
  return {
    source: 'neon',
    account: 'neon-chf',
    bookedOn: isoDate('2024-10-12'),
    merchantRaw: 'Cafe Example',
    merchantKey: merchantKey('cafe example'),
    merchantKeyVersion: 1,
    original: { amount, currency: 'CHF' },
    pending: false,
    ...over,
    chf: over.chf ?? { amount, fx: null, status: 'ok' },
    id: txId(over.id)
  };
}

function decided(id: string, verdict: Decision['verdict']): Decision {
  return {
    txId: txId(id),
    verdict,
    rememberMerchant: true,
    decidedAt: '2024-10-20T08:00:00.000Z',
    decidedBy: 'ui',
    rev: 0
  };
}

function input(over: Partial<ResolveMonthInput> = {}): ResolveMonthInput {
  return {
    month: OCT,
    raw: [],
    decisions: new Map(),
    memory: [],
    rules: EMPTY_RULES,
    bills: [],
    acks: [],
    categories: CATEGORIES,
    ...over
  };
}

test('adding income rows leaves expense totals and Expences cells unchanged', () => {
  const cafe = raw({ id: 'tx-cafe' });
  const salary = raw({
    id: 'tx-salary',
    merchantRaw: 'Example Employer AG',
    merchantKey: merchantKey('example employer ag'),
    original: { amount: cents(-500000), currency: 'CHF' },
    chf: { amount: cents(-500000), fx: null, status: 'ok' }
  });
  const cashback = raw({
    id: 'tx-cashback',
    merchantRaw: 'Example Card Rewards',
    merchantKey: merchantKey('example card rewards'),
    original: { amount: cents(-1200), currency: 'CHF' },
    chf: { amount: cents(-1200), fx: null, status: 'ok' }
  });
  const expensesOnly = resolveMonth(
    input({
      raw: [cafe],
      decisions: new Map([[txId('tx-cafe'), decided('tx-cafe', { type: 'category', category: COFFEE })]])
    })
  );
  const withIncome = resolveMonth(
    input({
      raw: [cafe, salary, cashback],
      decisions: new Map([
        [txId('tx-cafe'), decided('tx-cafe', { type: 'category', category: COFFEE })],
        [txId('tx-salary'), decided('tx-salary', { type: 'category', category: SALARY_ID })],
        [
          txId('tx-cashback'),
          decided('tx-cashback', { type: 'category', category: categoryId('Income/Cashback-rewards') })
        ]
      ]),
      categories: [
        ...CATEGORIES,
        {
          id: categoryId('Income/Cashback-rewards'),
          group: 'Income',
          leaf: 'Cashback/rewards',
          tier: 'want',
          active: true,
          kind: 'income'
        }
      ]
    })
  );
  assert.equal(withIncome.totals.counted, expensesOnly.totals.counted);
  assert.equal(withIncome.totals.counted, 1250);
  assert.deepEqual(withIncome.totals.byCategory, expensesOnly.totals.byCategory);
  assert.deepEqual(buildExpencesRow(withIncome, COLS), buildExpencesRow(expensesOnly, COLS));
  assert.equal(buildExpencesRow(withIncome, COLS).cells.C, 1250);
  assert.equal(withIncome.lines.some((line) => isIncomeLine(line.category)), false);
  assert.equal(withIncome.incomeLines.length, 2);
  assert.equal(withIncome.incomeTotals.counted, -501200);
  assert.equal(withIncome.incomeTotals.byCategory.find((row) => row.category === SALARY_ID)?.amount, -500000);
});

function isIncomeLine(category: string): boolean {
  return category.startsWith('Income/');
}

test('a salary rule categorises an employer credit', () => {
  const suggestion = suggest(
    { merchantRaw: 'Example Employer AG' },
    {
      memory: [],
      excludeRules: [],
      categorisationRules: [{ pattern: 'example employer', category: SALARY_ID }]
    }
  );
  assert.deepEqual(suggestion.verdict, { type: 'category', category: SALARY_ID });
  assert.equal(suggestion.reasons[0]?.t, 'rule');
});

test('unmatched incoming money needs attention; ignored historic rows stay ignored', () => {
  const incoming = raw({
    id: 'tx-in',
    merchantRaw: 'Mystery Credit',
    merchantKey: merchantKey('mystery credit'),
    original: { amount: cents(-8000), currency: 'CHF' },
    chf: { amount: cents(-8000), fx: null, status: 'ok' }
  });
  const ignored = raw({
    id: 'tx-old',
    merchantRaw: 'Old Credit Example',
    merchantKey: merchantKey('old credit example'),
    bookedOn: isoDate('2024-10-02'),
    original: { amount: cents(-3000), currency: 'CHF' },
    chf: { amount: cents(-3000), fx: null, status: 'ok' }
  });
  const view = resolveMonth(
    input({
      raw: [incoming, ignored],
      memory: [
        {
          merchantKey: merchantKey('old credit example'),
          verdict: { type: 'category', category: IGNORE_ID },
          uses: 2,
          decidedAt: '2024-09-01T00:00:00.000Z'
        }
      ],
      decisions: new Map([
        [
          txId('tx-old'),
          {
            ...decided('tx-old', { type: 'category', category: IGNORE_ID }),
            note: 'used to skip this credit'
          }
        ]
      ])
    })
  );
  const open = view.cards.find((card) => card.kind === 'tx' && card.tx.id === incoming.id);
  const old = view.cards.find((card) => card.kind === 'tx' && card.tx.id === ignored.id);
  assert.equal(open?.kind, 'tx');
  assert.equal(old?.kind, 'tx');
  if (open?.kind === 'tx') {
    assert.equal(open.suggestion.verdict.type, 'none');
    assert.equal(needsAttention(open), true);
  }
  if (old?.kind === 'tx') {
    assert.equal(old.decision?.verdict.type, 'category');
    assert.equal(old.decision && old.decision.verdict.type === 'category' && old.decision.verdict.category, IGNORE_ID);
    assert.equal(needsAttention(old), false);
  }
  assert.equal(view.incomeLines.length, 0);
  assert.equal(view.lines.length, 0);
});
