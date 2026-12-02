import type { ExcludeReason } from './types.js';

export type PatternMatch = 'contains' | 'exact';

export type ExcludeRule = {
  pattern: string;
  label: string;
  reason: ExcludeReason;
  match?: PatternMatch;
};

export type ExcludeCandidate = {
  merchantRaw: string;
  description?: string;
};

export function excludeRuleMatches(rule: ExcludeRule, tx: ExcludeCandidate): boolean {
  if (!rule.pattern) return false;
  const pattern = rule.pattern.toLowerCase();
  const merchant = tx.merchantRaw.toLowerCase();
  if (rule.match === 'exact') return merchant === pattern;
  const description = (tx.description ?? '').toLowerCase();
  return merchant.includes(pattern) || description.includes(pattern);
}

export function matchingExcludeRules(
  tx: ExcludeCandidate,
  rules: readonly ExcludeRule[]
): ExcludeRule[] {
  return rules.filter((rule) => excludeRuleMatches(rule, tx));
}

export function firstMatchingExcludeRule(
  tx: ExcludeCandidate,
  rules: readonly ExcludeRule[]
): ExcludeRule | undefined {
  return rules.find((rule) => excludeRuleMatches(rule, tx));
}
