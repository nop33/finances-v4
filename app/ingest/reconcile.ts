import type { Db } from '../store/connection.js';
import {
  deleteDecision,
  deleteRawTransaction,
  getDecision,
  listRawBySourceAccount,
  saveDecision
} from '../store/index.js';
import type { RawTransaction } from '../store/types.js';

export const PENDING_MATCH_DAYS = 4;
export const PENDING_SUPERSEDE_DAYS = 3;

function isoDaysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000;
}

function merchantNorm(value: string): string {
  return value.trim().toLowerCase();
}

function samePendingFacts(posted: RawTransaction, pending: RawTransaction): boolean {
  return (
    pending.pending &&
    !posted.pending &&
    posted.source === pending.source &&
    posted.account === pending.account &&
    posted.original.amount === pending.original.amount &&
    posted.original.currency === pending.original.currency
  );
}

export function isPendingMatch(posted: RawTransaction, pending: RawTransaction): boolean {
  return (
    samePendingFacts(posted, pending) &&
    merchantNorm(posted.merchantRaw) === merchantNorm(pending.merchantRaw) &&
    isoDaysApart(posted.bookedOn, pending.bookedOn) <= PENDING_MATCH_DAYS
  );
}

function isPendingSupersedeCandidate(posted: RawTransaction, pending: RawTransaction): boolean {
  return (
    samePendingFacts(posted, pending) &&
    isoDaysApart(posted.bookedOn, pending.bookedOn) <= PENDING_SUPERSEDE_DAYS
  );
}

export function findUniquePendingSupersede(
  db: Db,
  posted: RawTransaction,
  presentIds: ReadonlySet<string>,
  used: ReadonlySet<string>
): RawTransaction | undefined {
  const candidates = listRawBySourceAccount(db, posted.source, posted.account).filter(
    (other) =>
      other.id !== posted.id &&
      !used.has(other.id) &&
      !presentIds.has(other.id) &&
      isPendingSupersedeCandidate(posted, other)
  );
  if (candidates.length !== 1) return undefined;
  return candidates[0];
}

export function applyPendingSupersede(existing: RawTransaction, incoming: RawTransaction): RawTransaction {
  return {
    ...incoming,
    id: existing.id,
    batchId: existing.batchId,
    enteredBy: existing.enteredBy,
    chf: existing.chf.status === 'ok' ? existing.chf : incoming.chf
  };
}

function splitSum(tx: RawTransaction, verdict: { type: string; parts?: Array<{ amount: number }> }): boolean {
  if (verdict.type !== 'split' || !verdict.parts) return true;
  const sum = verdict.parts.reduce((s, part) => s + part.amount, 0);
  return sum === tx.chf.amount;
}

function moveDecision(db: Db, fromId: string, posted: RawTransaction): void {
  const pendingDec = getDecision(db, fromId);
  deleteDecision(db, fromId);
  if (!pendingDec) return;
  if (getDecision(db, posted.id)) return;
  if (!splitSum(posted, pendingDec.verdict)) return;
  const input: Parameters<typeof saveDecision>[1] = {
    txId: posted.id,
    verdict: pendingDec.verdict,
    rememberMerchant: pendingDec.rememberMerchant,
    decidedAt: pendingDec.decidedAt,
    decidedBy: pendingDec.decidedBy
  };
  if (pendingDec.note !== undefined) input.note = pendingDec.note;
  saveDecision(db, input);
}

export function reconcilePending(db: Db, posted: readonly RawTransaction[]): void {
  const used = new Set<string>();
  for (const tx of posted) {
    if (tx.pending) continue;
    const candidates = listRawBySourceAccount(db, tx.source, tx.account)
      .filter((other) => other.id !== tx.id && !used.has(other.id) && isPendingMatch(tx, other))
      .sort(
        (a, b) =>
          isoDaysApart(a.bookedOn, tx.bookedOn) - isoDaysApart(b.bookedOn, tx.bookedOn) ||
          a.id.localeCompare(b.id)
      );
    const match = candidates[0];
    if (!match) continue;
    used.add(match.id);
    moveDecision(db, match.id, tx);
    deleteRawTransaction(db, match.id);
  }
}
