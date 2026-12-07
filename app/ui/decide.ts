import type { DecisionBody, TxCardJson, VerdictJson } from './api.js';

export function expectedRev(card: TxCardJson): number {
  return card.decision?.rev ?? 0;
}

export function verdictForPost(verdict: VerdictJson): DecisionBody['verdict'] | null {
  if (verdict.type === 'none') return null;
  if (verdict.type === 'category') return { type: 'category', category: verdict.category };
  if (verdict.type === 'exclude') {
    const reason = verdict.reason;
    if (reason === 'transfer' || reason === 'card-payment' || reason === 'top-up' || reason === 'other') {
      return { type: 'exclude', reason };
    }
    return { type: 'exclude', reason: 'other' };
  }
  return {
    type: 'split',
    parts: verdict.parts.map((part) => ({ category: part.category, amount_cents: part.amount_cents }))
  };
}

export function confirmVerdict(card: TxCardJson): DecisionBody['verdict'] | null {
  return verdictForPost(card.decision?.verdict ?? card.suggestion.verdict);
}

export function decisionBody(
  card: TxCardJson,
  verdict: DecisionBody['verdict'],
  remember: boolean,
  note?: string
): DecisionBody {
  const body: DecisionBody = {
    tx_id: card.tx.id,
    expected_rev: expectedRev(card),
    verdict,
    remember
  };
  if (note !== undefined) body.note = note;
  return body;
}

export function changeCategoryBody(card: TxCardJson, category: string, remember: boolean): DecisionBody {
  return decisionBody(card, { type: 'category', category }, remember);
}

export function changeSplitPartVerdict(
  card: TxCardJson,
  partIndex: number,
  category: string
): DecisionBody['verdict'] | null {
  const verdict = card.decision?.verdict ?? card.suggestion.verdict;
  if (verdict.type !== 'split') return null;
  if (partIndex < 0 || partIndex >= verdict.parts.length) return null;
  return {
    type: 'split',
    parts: verdict.parts.map((part, i) => ({
      category: i === partIndex ? category : part.category,
      amount_cents: part.amount_cents
    }))
  };
}

export function changeSplitPartBody(
  card: TxCardJson,
  partIndex: number,
  category: string,
  remember: boolean
): DecisionBody | null {
  const verdict = changeSplitPartVerdict(card, partIndex, category);
  if (!verdict) return null;
  return decisionBody(card, verdict, remember);
}

export function confirmBody(card: TxCardJson, remember: boolean): DecisionBody | null {
  const verdict = confirmVerdict(card);
  if (!verdict) return null;
  return decisionBody(card, verdict, remember);
}

export const TREATS_LEAF = 'Treats';

type CategoryRef = { id: string; leaf?: string };

/** Prefer a real id (`Recreation/Treats`) over the display leaf (`Treats`). */
export function categoryIdByLeaf(
  leaf: string,
  map: Record<string, unknown>,
  live: readonly CategoryRef[] = []
): string | undefined {
  const fromLiveLeaf = live.find((row) => row.leaf === leaf)?.id;
  if (fromLiveLeaf) return fromLiveLeaf;
  const ids = [...live.map((row) => row.id), ...Object.keys(map)];
  const suffix = `/${leaf}`;
  return ids.find((id) => id.endsWith(suffix)) ?? (ids.includes(leaf) ? leaf : undefined);
}

export function defaultSplitExtraCategory(
  map: Record<string, unknown>,
  live: readonly CategoryRef[] = [],
  chosen?: string
): string {
  if (chosen) return chosen;
  return categoryIdByLeaf(TREATS_LEAF, map, live) ?? '';
}

export const EVEN_PEOPLE_MIN = 2;
export const EVEN_PEOPLE_MAX = 20;
export const EVEN_PEOPLE_PRESETS = [2, 3, 4, 5, 6] as const;

export type SplitPartDraft = { category: string; amount_cents: number };
export type SplitRemainder = {
  remainingCents: number;
  kind: 'remaining' | 'balanced' | 'over';
};

/** Equal shares in cents; leftover cents all go to my share (first part). */
export function evenShareCents(totalCents: number, people: number): number[] {
  if (!Number.isSafeInteger(people) || people < EVEN_PEOPLE_MIN || people > EVEN_PEOPLE_MAX) {
    throw new Error(`invalid people: ${people}`);
  }
  if (!Number.isSafeInteger(totalCents)) throw new Error(`invalid cents: ${totalCents}`);
  const share = Math.trunc(totalCents / people);
  const leftover = totalCents - share * people;
  return Array.from({ length: people }, (_, i) => share + (i === 0 ? leftover : 0));
}

export function clampEvenPeople(people: number): number {
  if (!Number.isSafeInteger(people)) return EVEN_PEOPLE_MIN;
  return Math.min(EVEN_PEOPLE_MAX, Math.max(EVEN_PEOPLE_MIN, people));
}

export function evenSplitParts(
  currentCategory: string,
  extraCategory: string,
  totalCents: number,
  people: number
): SplitPartDraft[] {
  return evenShareCents(totalCents, people).map((amount_cents, i) => ({
    category: i === 0 ? currentCategory : extraCategory,
    amount_cents
  }));
}

/** Map a stored split back to even-N when amounts match leftover-to-mine shares. */
export function evenPeopleFromParts(
  parts: readonly SplitPartDraft[],
  totalCents: number
): number | null {
  const n = parts.length;
  if (n < EVEN_PEOPLE_MIN || n > EVEN_PEOPLE_MAX) return null;
  const expected = evenShareCents(totalCents, n);
  if (parts.some((part, i) => part.amount_cents !== expected[i])) return null;
  const other = parts[1]?.category;
  if (other === undefined) return null;
  if (parts.slice(1).some((part) => part.category !== other)) return null;
  return n;
}

export function splitRemainder(totalCents: number, allocatedCents: number): SplitRemainder {
  const remainingCents = totalCents - allocatedCents;
  const kind = remainingCents > 0 ? 'remaining' : remainingCents < 0 ? 'over' : 'balanced';
  return { remainingCents, kind };
}

export function canSaveCustomSplit(totalCents: number, allocatedCents: number): boolean {
  return allocatedCents === totalCents;
}

export function fillRemainingPart(
  parts: readonly SplitPartDraft[],
  index: number,
  totalCents: number
): SplitPartDraft[] {
  if (index < 0 || index >= parts.length) return [...parts];
  const others = parts.reduce((sum, part, i) => sum + (i === index ? 0 : part.amount_cents), 0);
  return parts.map((part, i) => (i === index ? { ...part, amount_cents: totalCents - others } : part));
}

export function initialSplitDraft(
  currentCategory: string,
  extraCategory: string,
  totalCents: number,
  people = EVEN_PEOPLE_MIN
): {
  even: { a: string; b: string };
  people: number;
  parts: SplitPartDraft[];
} {
  const n = clampEvenPeople(people);
  return {
    even: { a: currentCategory, b: extraCategory },
    people: n,
    parts: evenSplitParts(currentCategory, extraCategory, totalCents, n)
  };
}
