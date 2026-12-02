import Database from 'better-sqlite3';

export const OLD_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  source TEXT NOT NULL,
  source_card TEXT,
  merchant TEXT NOT NULL,
  description TEXT,
  original_amount REAL NOT NULL,
  original_currency TEXT NOT NULL,
  chf_amount REAL NOT NULL,
  fx_rate REAL,
  fx_rate_date TEXT,
  fx_conversion_failed INTEGER DEFAULT 0,
  file_row_index INTEGER NOT NULL,
  imported_at TEXT NOT NULL,
  category TEXT,
  confidence REAL,
  explanation TEXT,
  categorization_source TEXT,
  reviewed INTEGER DEFAULT 0,
  new_merchant INTEGER DEFAULT 0,
  unusual_amount INTEGER DEFAULT 0,
  possible_duplicate INTEGER DEFAULT 0,
  unconverted_fx INTEGER DEFAULT 0,
  fixed_missing INTEGER DEFAULT 0,
  fixed_changed INTEGER DEFAULT 0,
  covered_by_fixed_bill TEXT,
  kind TEXT,
  excluded INTEGER DEFAULT 0,
  exclude_override TEXT,
  fixed_override TEXT,
  pending INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS merchant_memory (
  normalized_merchant TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  times_used INTEGER DEFAULT 1,
  last_used TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categorization_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pattern TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS transaction_splits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id TEXT NOT NULL,
  category TEXT NOT NULL,
  chf_amount REAL NOT NULL,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id)
);
`;

export type OldTransaction = {
  id: string;
  date: string;
  source: string;
  sourceCard: string | null;
  merchant: string;
  description: string | null;
  originalAmount: number;
  originalCurrency: string;
  chfAmount: number;
  fileRowIndex: number;
  importedAt: string;
  category: string | null;
  reviewed: boolean;
  kind: string | null;
  excluded: boolean;
  excludeOverride: string | null;
  coveredByFixedBill: string | null;
};

export type OldSplit = {
  transactionId: string;
  category: string;
  chfAmount: number;
};

export type OldMemory = {
  normalizedMerchant: string;
  category: string;
  timesUsed: number;
  lastUsed: string;
};

export type OldRule = {
  id: number;
  pattern: string;
  category: string;
  description: string | null;
};

export type OldDb = {
  sqlite: Database.Database;
  listTransactions(): OldTransaction[];
  listSplits(): OldSplit[];
  splitsByTx(): Map<string, OldSplit[]>;
  listMemory(): OldMemory[];
  listRules(): OldRule[];
  close(): void;
};

type TxRow = {
  id: string;
  date: string;
  source: string;
  source_card: string | null;
  merchant: string;
  description: string | null;
  original_amount: number;
  original_currency: string;
  chf_amount: number;
  file_row_index: number;
  imported_at: string;
  category: string | null;
  reviewed: number | null;
  kind: string | null;
  excluded: number | null;
  exclude_override: string | null;
  covered_by_fixed_bill: string | null;
};

function mapTx(row: TxRow): OldTransaction {
  return {
    id: row.id,
    date: row.date,
    source: row.source,
    sourceCard: row.source_card,
    merchant: row.merchant,
    description: row.description,
    originalAmount: row.original_amount,
    originalCurrency: row.original_currency,
    chfAmount: row.chf_amount,
    fileRowIndex: row.file_row_index,
    importedAt: row.imported_at,
    category: row.category,
    reviewed: row.reviewed === 1,
    kind: row.kind,
    excluded: row.excluded === 1,
    excludeOverride: row.exclude_override,
    coveredByFixedBill: row.covered_by_fixed_bill
  };
}

export function openOldDb(path: string): OldDb {
  const sqlite = new Database(path, { readonly: true, fileMustExist: true });
  sqlite.pragma('query_only = ON');

  const listTransactions = (): OldTransaction[] => {
    const rows = sqlite.prepare(
      `SELECT
        id, date, source, source_card, merchant, description,
        original_amount, original_currency, chf_amount, file_row_index, imported_at,
        category, reviewed, kind, excluded, exclude_override, covered_by_fixed_bill
       FROM transactions
       ORDER BY date, file_row_index, id`
    ).all() as TxRow[];
    return rows.map(mapTx);
  };

  const listSplits = (): OldSplit[] => {
    return sqlite.prepare(
      `SELECT transaction_id as transactionId, category, chf_amount as chfAmount
       FROM transaction_splits
       ORDER BY transaction_id, id`
    ).all() as OldSplit[];
  };

  const splitsByTx = (): Map<string, OldSplit[]> => {
    const map = new Map<string, OldSplit[]>();
    for (const part of listSplits()) {
      const list = map.get(part.transactionId) ?? [];
      list.push(part);
      map.set(part.transactionId, list);
    }
    return map;
  };

  const listMemory = (): OldMemory[] => {
    return sqlite.prepare(
      `SELECT normalized_merchant as normalizedMerchant, category,
              times_used as timesUsed, last_used as lastUsed
       FROM merchant_memory
       ORDER BY normalized_merchant`
    ).all() as OldMemory[];
  };

  const listRules = (): OldRule[] => {
    return sqlite.prepare(
      `SELECT id, pattern, category, description
       FROM categorization_rules
       ORDER BY id`
    ).all() as OldRule[];
  };

  return {
    sqlite,
    listTransactions,
    listSplits,
    splitsByTx,
    listMemory,
    listRules,
    close() {
      sqlite.close();
    }
  };
}

export function toCents(chf: number): number {
  return Math.round(chf * 100);
}

export function oldCategoryTotals(txs: readonly OldTransaction[], splits: Map<string, OldSplit[]>): Map<string, number> {
  const totals = new Map<string, number>();
  const add = (category: string, cents: number) => {
    totals.set(category, (totals.get(category) ?? 0) + cents);
  };
  for (const tx of txs) {
    if (tx.excluded || tx.coveredByFixedBill) continue;
    const parts = splits.get(tx.id);
    if (parts && parts.length > 0) {
      for (const part of parts) add(part.category, toCents(part.chfAmount));
    } else {
      add(tx.category || '(uncategorised)', toCents(tx.chfAmount));
    }
  }
  return totals;
}
