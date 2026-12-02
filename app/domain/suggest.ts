import type { CategoryId } from './ids.js';
import { firstMatchingExcludeRule, type ExcludeRule } from './exclude.js';
import { merchantKeyFromRaw, type MerchantMemory } from './merchant.js';
import type { Cents } from './money.js';
import type { Flag, Reason, Suggestion, Verdict } from './types.js';

export type CategorisationRule = {
  pattern: string;
  category: CategoryId;
};

export type SuggestTx = {
  merchantRaw: string;
  description?: string;
  fxStatus?: 'ok' | 'fx_missing';
  fixed?: { billId: string; expected: Cents; changed?: boolean };
};

export type SuggestContext = {
  memory: readonly MerchantMemory[];
  excludeRules: readonly ExcludeRule[];
  categorisationRules: readonly CategorisationRule[];
};

const EXCLUDE_CONFIDENCE = 0.99;
const RULE_CONFIDENCE = 0.7;
const MEMORY_BASE = 0.5;
const MEMORY_STEP = 0.1;
const MEMORY_CAP = 0.95;
const AGREE_BOOST = 0.15;
const AGREE_CAP = 0.99;

export function memoryConfidence(uses: number): number {
  return Math.min(MEMORY_BASE + MEMORY_STEP * uses, MEMORY_CAP);
}

export function categorisationRuleMatches(rule: CategorisationRule, tx: SuggestTx): boolean {
  if (!rule.pattern) return false;
  const pattern = rule.pattern.toLowerCase();
  const merchant = tx.merchantRaw.toLowerCase();
  const description = (tx.description ?? '').toLowerCase();
  const key = merchantKeyFromRaw(tx.merchantRaw);
  return merchant.includes(pattern) || description.includes(pattern) || key.includes(pattern);
}

function firstMatchingCategorisationRule(
  tx: SuggestTx,
  rules: readonly CategorisationRule[]
): CategorisationRule | undefined {
  return rules.find((rule) => categorisationRuleMatches(rule, tx));
}

function flagsFor(tx: SuggestTx, memory: MerchantMemory | undefined): Flag[] {
  const flags: Flag[] = [];
  if (!memory) flags.push('new_merchant');
  if (tx.fxStatus === 'fx_missing') flags.push('fx_missing');
  return flags;
}

function memoryReason(entry: MerchantMemory): Reason {
  if (entry.verdict.type === 'exclude') {
    return {
      t: 'memory',
      merchantKey: entry.merchantKey,
      uses: entry.uses,
      exclude: entry.verdict.reason
    };
  }
  const category =
    entry.verdict.type === 'category' ? entry.verdict.category : entry.verdict.parts[0]!.category;
  return { t: 'memory', merchantKey: entry.merchantKey, uses: entry.uses, category };
}

function findMemory(tx: SuggestTx, memory: readonly MerchantMemory[]): MerchantMemory | undefined {
  const key = merchantKeyFromRaw(tx.merchantRaw);
  return memory.find((entry) => entry.merchantKey === key);
}

function categoryOf(verdict: Verdict): CategoryId | undefined {
  return verdict.type === 'category' ? verdict.category : undefined;
}

function attachFixed(suggestion: Suggestion, tx: SuggestTx): Suggestion {
  if (!tx.fixed) return suggestion;
  const flags = tx.fixed.changed ? [...suggestion.flags, 'fixed_changed' as const] : suggestion.flags;
  const fixedReason: Reason = {
    t: 'fixed_bill',
    billId: tx.fixed.billId,
    expected: tx.fixed.expected
  };
  const reasons =
    suggestion.reasons.length === 1 && suggestion.reasons[0]?.t === 'none'
      ? [fixedReason]
      : [...suggestion.reasons, fixedReason];
  return { ...suggestion, reasons, flags };
}

export function suggest(tx: SuggestTx, ctx: SuggestContext): Suggestion {
  const memory = findMemory(tx, ctx.memory);
  const flags = flagsFor(tx, memory);

  const exclude = firstMatchingExcludeRule(tx, ctx.excludeRules);
  if (exclude) {
    return {
      verdict: { type: 'exclude', reason: exclude.reason },
      confidence: EXCLUDE_CONFIDENCE,
      reasons: [{ t: 'exclude_rule', label: exclude.label }],
      flags
    };
  }

  const rule = firstMatchingCategorisationRule(tx, ctx.categorisationRules);

  if (memory) {
    const reasons: Reason[] = [memoryReason(memory)];
    let confidence = memoryConfidence(memory.uses);
    const remembered = categoryOf(memory.verdict);
    if (rule && remembered !== undefined && remembered === rule.category) {
      reasons.push({ t: 'rule', pattern: rule.pattern, category: rule.category });
      confidence = Math.min(AGREE_CAP, confidence + AGREE_BOOST);
    }
    return attachFixed({ verdict: memory.verdict, confidence, reasons, flags }, tx);
  }

  if (rule) {
    return attachFixed(
      {
        verdict: { type: 'category', category: rule.category },
        confidence: RULE_CONFIDENCE,
        reasons: [{ t: 'rule', pattern: rule.pattern, category: rule.category }],
        flags
      },
      tx
    );
  }

  return attachFixed(
    {
      verdict: { type: 'none' },
      confidence: 0,
      reasons: [{ t: 'none' }],
      flags
    },
    tx
  );
}
