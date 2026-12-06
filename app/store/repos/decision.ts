import { bucketIdForExcludeReason } from '../../domain/index.js';
import type { Db } from '../connection.js';
import {
  StaleRevisionError,
  type Decision,
  type ExcludeReason,
  type Verdict
} from '../types.js';

function storedVerdict(verdict: Verdict): Verdict {
  if (verdict.type !== 'exclude') return verdict;
  return { type: 'category', category: bucketIdForExcludeReason(verdict.reason) };
}

type DecisionRow = {
  tx_id: string;
  amount_cents: number;
  verdict_type: 'category' | 'split' | 'exclude';
  category_id: string | null;
  exclude_reason: ExcludeReason | null;
  note: string | null;
  remember_merchant: number;
  decided_at: string;
  decided_by: 'ui' | 'agent';
  rev: number;
};

type SplitRow = {
  decision_id: string;
  position: number;
  category_id: string;
  amount_cents: number;
};

function verdictFromRow(row: DecisionRow, splits: SplitRow[]): Verdict {
  if (row.verdict_type === 'split') {
    return {
      type: 'split',
      parts: [...splits]
        .sort((a, b) => a.position - b.position)
        .map((part) => ({ category: part.category_id, amount: part.amount_cents }))
    };
  }
  if (row.verdict_type === 'exclude') {
    return { type: 'exclude', reason: row.exclude_reason! };
  }
  return { type: 'category', category: row.category_id! };
}

function mapDecision(row: DecisionRow, splits: SplitRow[]): Decision {
  const decision: Decision = {
    txId: row.tx_id,
    verdict: verdictFromRow(row, splits),
    rememberMerchant: row.remember_merchant === 1,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    rev: row.rev
  };
  if (row.note != null) decision.note = row.note;
  return decision;
}

function verdictColumns(verdict: Verdict): {
  verdict_type: Verdict['type'];
  category_id: string | null;
  exclude_reason: ExcludeReason | null;
} {
  if (verdict.type === 'category') {
    return { verdict_type: 'category', category_id: verdict.category, exclude_reason: null };
  }
  if (verdict.type === 'exclude') {
    return { verdict_type: 'exclude', category_id: null, exclude_reason: verdict.reason };
  }
  return { verdict_type: 'split', category_id: null, exclude_reason: null };
}

function sameDecisionContent(a: Decision, b: Decision): boolean {
  return (
    a.txId === b.txId &&
    JSON.stringify(a.verdict) === JSON.stringify(b.verdict) &&
    (a.note ?? null) === (b.note ?? null) &&
    a.rememberMerchant === b.rememberMerchant &&
    a.decidedBy === b.decidedBy
  );
}

function loadSplits(db: Db, txId: string): SplitRow[] {
  return db.prepare(
    'SELECT decision_id, position, category_id, amount_cents FROM decision_split WHERE decision_id = ? ORDER BY position'
  ).all(txId) as SplitRow[];
}

export function getDecision(db: Db, txId: string): Decision | undefined {
  const row = db.prepare('SELECT * FROM decision WHERE tx_id = ?').get(txId) as DecisionRow | undefined;
  if (!row) return undefined;
  return mapDecision(row, loadSplits(db, txId));
}

export function listDecisions(db: Db): Decision[] {
  const rows = db.prepare('SELECT * FROM decision ORDER BY tx_id').all() as DecisionRow[];
  return rows.map((row) => mapDecision(row, loadSplits(db, row.tx_id)));
}

export function deleteDecision(db: Db, txId: string): void {
  db.prepare('DELETE FROM decision WHERE tx_id = ?').run(txId);
}

function writeSplits(db: Db, txId: string, verdict: Verdict): void {
  db.prepare('DELETE FROM decision_split WHERE decision_id = ?').run(txId);
  if (verdict.type !== 'split') return;
  const insert = db.prepare(
    'INSERT INTO decision_split (decision_id, position, category_id, amount_cents) VALUES (?, ?, ?, ?)'
  );
  verdict.parts.forEach((part, position) => {
    insert.run(txId, position, part.category, part.amount);
  });
}

export function saveDecision(db: Db, input: Omit<Decision, 'rev'> & { rev?: number }): Decision {
  const resolved = { ...input, verdict: storedVerdict(input.verdict) };
  const existing = getDecision(db, resolved.txId);
  if (existing && sameDecisionContent(existing, { ...resolved, rev: existing.rev })) {
    return existing;
  }

  const raw = db.prepare('SELECT chf_amount_cents FROM raw_transaction WHERE id = ?').get(input.txId) as
    | { chf_amount_cents: number }
    | undefined;
  if (!raw) {
    throw new Error(`raw_transaction not found: ${input.txId}`);
  }

  const cols = verdictColumns(resolved.verdict);
  const write = db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    writeSplits(db, resolved.txId, resolved.verdict);

    if (!existing) {
      db.prepare(
        `INSERT INTO decision (
          tx_id, amount_cents, verdict_type, category_id, exclude_reason,
          note, remember_merchant, decided_at, decided_by, rev
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
      ).run(
        resolved.txId,
        raw.chf_amount_cents,
        cols.verdict_type,
        cols.category_id,
        cols.exclude_reason,
        resolved.note ?? null,
        resolved.rememberMerchant ? 1 : 0,
        resolved.decidedAt,
        resolved.decidedBy
      );
      return 0;
    }

    const expectedRev = resolved.rev ?? existing.rev;
    const result = db.prepare(
      `UPDATE decision SET
        amount_cents = ?, verdict_type = ?, category_id = ?, exclude_reason = ?,
        note = ?, remember_merchant = ?, decided_at = ?, decided_by = ?, rev = rev + 1
      WHERE tx_id = ? AND rev = ?`
    ).run(
      raw.chf_amount_cents,
      cols.verdict_type,
      cols.category_id,
      cols.exclude_reason,
      resolved.note ?? null,
      resolved.rememberMerchant ? 1 : 0,
      resolved.decidedAt,
      resolved.decidedBy,
      resolved.txId,
      expectedRev
    );
    if (result.changes === 0) {
      throw new StaleRevisionError(input.txId, expectedRev);
    }
    return expectedRev + 1;
  });

  const rev = write();
  return { ...resolved, rev };
}
