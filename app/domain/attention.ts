import { isIgnore } from './buckets.js';
import type { Decision, Flag, Suggestion, SuggestionVerdict } from './types.js';

export const ATTENTION_CONFIDENCE = 0.7;

const ATTENTION_FLAGS = new Set<Flag>([
  'new_merchant',
  'unusual_amount',
  'near_duplicate',
  'fx_missing',
  'fixed_changed'
]);

export type AttentionTx = {
  kind: 'tx';
  decision: Decision | null;
  suggestion: Pick<Suggestion, 'confidence' | 'flags'> & { verdict: SuggestionVerdict };
};

export type AttentionFlag = {
  kind: 'fixed_flag';
  ack: object | null;
};

export type AttentionCard = AttentionTx | AttentionFlag;

export function isReviewed(decision: Decision | null | undefined): boolean {
  return decision != null;
}

export function isCategorised(card: AttentionTx): boolean {
  if (isReviewed(card.decision)) return true;
  return card.suggestion.verdict.type !== 'none';
}

export function hasAttentionFlag(flags: readonly string[]): boolean {
  return flags.some((flag) => ATTENTION_FLAGS.has(flag as Flag));
}

function activeCategory(card: AttentionTx): string | null {
  const verdict = card.decision?.verdict ?? card.suggestion.verdict;
  return verdict.type === 'category' ? verdict.category : null;
}

function isIgnoreWithoutReason(card: AttentionTx): boolean {
  if (!isIgnore(activeCategory(card))) return false;
  return !card.decision?.note?.trim();
}

export function needsAttention(card: AttentionCard): boolean {
  if (card.kind === 'fixed_flag') return card.ack == null;
  if (hasAttentionFlag(card.suggestion.flags)) return true;
  if (isIgnoreWithoutReason(card)) return true;
  if (isReviewed(card.decision)) return false;
  if (card.suggestion.verdict.type === 'none') return true;
  return card.suggestion.confidence < ATTENTION_CONFIDENCE;
}
