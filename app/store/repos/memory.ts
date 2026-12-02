import { categoryId, cents, txId } from '../../domain/index.js';
import { projectMerchantMemory, type MemoryInput, type MerchantMemory } from '../../domain/merchant.js';
import type { Verdict as DomainVerdict } from '../../domain/types.js';
import type { Db } from '../connection.js';
import { getDecision } from './decision.js';
import type { Verdict } from '../types.js';

function toDomainVerdict(verdict: Verdict): DomainVerdict {
  if (verdict.type === 'category') {
    return { type: 'category', category: categoryId(verdict.category) };
  }
  if (verdict.type === 'exclude') {
    return { type: 'exclude', reason: verdict.reason };
  }
  return {
    type: 'split',
    parts: verdict.parts.map((part) => ({
      category: categoryId(part.category),
      amount: cents(part.amount)
    }))
  };
}

export function listRememberedDecisions(db: Db): MemoryInput[] {
  const rows = db.prepare(
    `SELECT d.tx_id, r.merchant_raw
     FROM decision d
     JOIN raw_transaction r ON r.id = d.tx_id
     WHERE d.remember_merchant = 1
     ORDER BY d.tx_id`
  ).all() as Array<{ tx_id: string; merchant_raw: string }>;

  const out: MemoryInput[] = [];
  for (const row of rows) {
    const decision = getDecision(db, row.tx_id);
    if (!decision) continue;
    out.push({
      txId: txId(decision.txId),
      merchantRaw: row.merchant_raw,
      verdict: toDomainVerdict(decision.verdict),
      rememberMerchant: decision.rememberMerchant,
      decidedAt: decision.decidedAt
    });
  }
  return out;
}

export function listMerchantMemory(db: Db): MerchantMemory[] {
  return projectMerchantMemory(listRememberedDecisions(db));
}
