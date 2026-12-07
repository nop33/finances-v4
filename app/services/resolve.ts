import {
  addMonths,
  buildExpencesRow,
  categoryId,
  cents,
  isoDate,
  merchantKey,
  resolveMonth,
  txId,
  yearMonth,
  type Category,
  type Cents,
  type Decision,
  type ExpencesRow,
  type MonthView,
  type RawTransaction as DomainRaw,
  type SheetColumnMap,
  type TxId,
  type Verdict,
  type YearMonth
} from '../domain/index.js';
import {
  listAcks,
  listBillVersions,
  listAggregateMonths,
  listCategories,
  listDecisions,
  listMerchantMemory,
  listMonths,
  listRawTransactions,
  listCategorisationRules,
  listExcludeRules,
  listPaybackLinks,
  sheetColumnMap,
  toDomainPaybacks,
  toCategorisationRules,
  toDomainCategories,
  toExcludeRules,
  toFixedAcks,
  toFixedBills,
  type Db,
  type Decision as StoredDecision,
  type MonthKind,
  type RawTransaction as StoredRaw,
  type Verdict as StoredVerdict
} from '../store/index.js';

export type MonthCategoryTotal = {
  ym: YearMonth;
  category: Category['id'];
  amount: Cents;
  kind: MonthKind;
};

function toDomainVerdict(verdict: StoredVerdict): Verdict {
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

function toDomainDecision(row: StoredDecision): Decision {
  const decision: Decision = {
    txId: txId(row.txId),
    verdict: toDomainVerdict(row.verdict),
    rememberMerchant: row.rememberMerchant,
    decidedAt: row.decidedAt,
    decidedBy: row.decidedBy,
    rev: row.rev
  };
  if (row.note != null) decision.note = row.note;
  return decision;
}

function toDomainRaw(tx: StoredRaw): DomainRaw {
  const raw: DomainRaw = {
    id: txId(tx.id),
    source: tx.source,
    account: tx.account,
    bookedOn: isoDate(tx.bookedOn),
    merchantRaw: tx.merchantRaw,
    merchantKey: merchantKey(tx.merchantKey),
    merchantKeyVersion: tx.merchantKeyVersion,
    original: { amount: cents(tx.original.amount), currency: tx.original.currency },
    chf: {
      amount: cents(tx.chf.amount),
      fx: tx.chf.fx,
      status: tx.chf.status
    },
    pending: tx.pending
  };
  if (tx.description != null) raw.description = tx.description;
  if (tx.kindHint != null) raw.kindHint = tx.kindHint;
  return raw;
}

function decisionMap(rows: StoredDecision[]): Map<TxId, Decision> {
  const map = new Map<TxId, Decision>();
  for (const row of rows) {
    const decision = toDomainDecision(row);
    map.set(decision.txId, decision);
  }
  return map;
}

export function resolveStoredMonth(db: Db, ym: string): MonthView {
  const month = yearMonth(ym);
  const prev = addMonths(month, -1);
  const next = addMonths(month, 1);
  const raw = listRawTransactions(db)
    .filter((tx) => {
      const booked = tx.bookedOn.slice(0, 7);
      return booked === prev || booked === ym || booked === next;
    })
    .map(toDomainRaw);
  return resolveMonth({
    month,
    raw,
    decisions: decisionMap(listDecisions(db)),
    memory: listMerchantMemory(db),
    rules: {
      exclude: toExcludeRules(listExcludeRules(db)),
      categorisation: toCategorisationRules(listCategorisationRules(db))
    },
    bills: toFixedBills(listBillVersions(db)),
    acks: toFixedAcks(listAcks(db, ym)),
    categories: toDomainCategories(listCategories(db)),
    paybacks: toDomainPaybacks(listPaybackLinks(db))
  });
}

export function expencesRowForMonth(db: Db, ym: string, cols?: SheetColumnMap): ExpencesRow {
  const view = resolveStoredMonth(db, ym);
  return buildExpencesRow(view, cols ?? sheetColumnMap(listCategories(db)));
}

export function monthCategoryTotals(db: Db): MonthCategoryTotal[] {
  const out: MonthCategoryTotal[] = [];
  for (const month of listMonths(db)) {
    const ym = yearMonth(month.ym);
    if (month.kind === 'aggregate') {
      for (const row of listAggregateMonths(db, month.ym)) {
        out.push({
          ym,
          category: categoryId(row.category),
          amount: cents(row.amount),
          kind: 'aggregate'
        });
      }
      continue;
    }
    const view = resolveStoredMonth(db, month.ym);
    for (const row of view.totals.byCategory) {
      out.push({ ym, category: row.category, amount: row.amount, kind: 'transactional' });
    }
  }
  out.sort((a, b) => a.ym.localeCompare(b.ym) || a.category.localeCompare(b.category));
  return out;
}
