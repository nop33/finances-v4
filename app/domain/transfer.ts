import { daysBetween, isoDate, type IsoDate } from './dates.js';
import type { CategoryId, TxId } from './ids.js';
import { cents, type Cents } from './money.js';
import type { Decision } from './types.js';
import { isSelfTransferVerdict, SELF_TRANSFER_ID } from './buckets.js';

export const PAIR_WINDOW_DAYS = 3;
export const PAIR_UNIQUE_CONFIDENCE = 0.9;
export const PAIR_AMBIGUOUS_CONFIDENCE = 0.45;

export type TransferPair = {
  a: string;
  b: string;
};

export type TransferMatch = {
  counterpartId: TxId;
  counterpartSource: string;
  counterpartAccount: string;
  counterpartDate: IsoDate;
  counterpartMerchant: string;
  counterpartAmount: Cents;
  unique: boolean;
  confidence: number;
};

export type TransferTx = {
  id: string;
  source: string;
  account: string;
  bookedOn: string;
  merchantRaw: string;
  merchantKey: string;
  chf: { amount: number };
};

export type MatchSelfTransfersInput = {
  txs: readonly TransferTx[];
  decisions: ReadonlyMap<string, Decision>;
  suppressed: ReadonlySet<string>;
};

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function transferPairKey(a: string, b: string): string {
  return pairKey(a, b);
}

function lockedByUser(decision: Decision | undefined): boolean {
  if (!decision) return false;
  return !isSelfTransferVerdict(decision.verdict);
}

function differentPocket(a: TransferTx, b: TransferTx): boolean {
  if (a.source !== b.source) return true;
  if (a.account !== b.account) return true;
  if (!a.account && !b.account && a.merchantKey !== b.merchantKey) return true;
  return false;
}

function gapDays(a: TransferTx, b: TransferTx): number {
  return Math.abs(daysBetween(isoDate(a.bookedOn), isoDate(b.bookedOn)));
}

function canPair(a: TransferTx, b: TransferTx): boolean {
  if (a.id === b.id) return false;
  if (a.chf.amount === 0 || a.chf.amount !== -b.chf.amount) return false;
  if (gapDays(a, b) > PAIR_WINDOW_DAYS) return false;
  return differentPocket(a, b);
}

type Edge = { out: TransferTx; inn: TransferTx; days: number };

function parentOf(parents: Map<string, string>, id: string): string {
  let cur = id;
  while (parents.get(cur) !== cur) cur = parents.get(cur)!;
  return cur;
}

function union(parents: Map<string, string>, a: string, b: string): void {
  const pa = parentOf(parents, a);
  const pb = parentOf(parents, b);
  if (pa !== pb) parents.set(pa, pb);
}

/**
 * Unique opposite-amount pairs within ±3 days become links.
 * A component that cannot be perfectly matched stays unlinked (ambiguous).
 * Same-day identical amounts are 1:1, never double-paired.
 */
export function matchSelfTransfers(input: MatchSelfTransfersInput): {
  unique: TransferPair[];
  matches: Map<string, TransferMatch>;
} {
  const eligible = input.txs.filter((tx) => !lockedByUser(input.decisions.get(tx.id)));
  const outs = eligible.filter((tx) => tx.chf.amount > 0);
  const ins = eligible.filter((tx) => tx.chf.amount < 0);
  const edges: Edge[] = [];
  for (const out of outs) {
    for (const inn of ins) {
      if (!canPair(out, inn)) continue;
      if (input.suppressed.has(pairKey(out.id, inn.id))) continue;
      edges.push({
        out,
        inn,
        days: gapDays(out, inn)
      });
    }
  }

  const parents = new Map<string, string>();
  const byId = new Map<string, TransferTx>();
  for (const edge of edges) {
    byId.set(edge.out.id, edge.out);
    byId.set(edge.inn.id, edge.inn);
    if (!parents.has(edge.out.id)) parents.set(edge.out.id, edge.out.id);
    if (!parents.has(edge.inn.id)) parents.set(edge.inn.id, edge.inn.id);
    union(parents, edge.out.id, edge.inn.id);
  }

  const components = new Map<string, Edge[]>();
  for (const edge of edges) {
    const root = parentOf(parents, edge.out.id);
    const list = components.get(root) ?? [];
    list.push(edge);
    components.set(root, list);
  }

  const unique: TransferPair[] = [];
  const matches = new Map<string, TransferMatch>();

  for (const componentEdges of components.values()) {
    const nodes = new Set<string>();
    for (const edge of componentEdges) {
      nodes.add(edge.out.id);
      nodes.add(edge.inn.id);
    }
    const sorted = [...componentEdges].sort(
      (a, b) =>
        a.days - b.days ||
        a.out.id.localeCompare(b.out.id) ||
        a.inn.id.localeCompare(b.inn.id)
    );
    const used = new Set<string>();
    const taken: Edge[] = [];
    for (const edge of sorted) {
      if (used.has(edge.out.id) || used.has(edge.inn.id)) continue;
      used.add(edge.out.id);
      used.add(edge.inn.id);
      taken.push(edge);
    }
    const perfect = used.size === nodes.size;
    if (perfect) {
      for (const edge of taken) {
        unique.push({ a: edge.out.id, b: edge.inn.id });
        recordMatch(matches, edge.out, edge.inn, true, PAIR_UNIQUE_CONFIDENCE);
        recordMatch(matches, edge.inn, edge.out, true, PAIR_UNIQUE_CONFIDENCE);
      }
      continue;
    }
    for (const id of nodes) {
      const tx = byId.get(id)!;
      const counterpart = componentEdges
        .filter((edge) => edge.out.id === id || edge.inn.id === id)
        .map((edge) => (edge.out.id === id ? edge.inn : edge.out))
        .sort((a, b) => a.id.localeCompare(b.id))[0];
      if (!counterpart) continue;
      recordMatch(matches, tx, counterpart, false, PAIR_AMBIGUOUS_CONFIDENCE);
    }
  }

  return { unique, matches };
}

function recordMatch(
  matches: Map<string, TransferMatch>,
  tx: TransferTx,
  counterpart: TransferTx,
  unique: boolean,
  confidence: number
): void {
  matches.set(tx.id, {
    counterpartId: counterpart.id as TxId,
    counterpartSource: counterpart.source,
    counterpartAccount: counterpart.account,
    counterpartDate: isoDate(counterpart.bookedOn),
    counterpartMerchant: counterpart.merchantRaw,
    counterpartAmount: cents(counterpart.chf.amount),
    unique,
    confidence
  });
}

export function selfTransferVerdict(): { type: 'category'; category: CategoryId } {
  return { type: 'category', category: SELF_TRANSFER_ID };
}
