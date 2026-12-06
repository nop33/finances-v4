import type { CardJson, DecisionBody, FlagCardJson, TxCardJson, VerdictJson } from './api.js';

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

export function markAllTxBodies(cards: readonly CardJson[], remember: boolean): DecisionBody[] {
  const out: DecisionBody[] = [];
  for (const card of cards) {
    if (card.kind !== 'tx' || card.decision) continue;
    const body = confirmBody(card, remember);
    if (body) out.push(body);
  }
  return out;
}

export function unackedFlags(cards: readonly CardJson[]): FlagCardJson[] {
  return cards.filter((card): card is FlagCardJson => card.kind === 'fixed_flag' && !card.ack);
}
