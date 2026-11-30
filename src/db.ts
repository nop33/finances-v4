import Database from 'better-sqlite3';
import { Transaction, FxRate, TransactionSplit } from './types.js';
import { importTransactionId, repairMojibake, swisscardSignedAmount } from './parsers/utils.js';

export const BANK_SOURCES = new Set(['cembra', 'swisscard', 'neon', 'revolut']);
export const MONTH_COVER_MIN_DISTINCT_DATES = 5;

function scaleSplitsTo(splits: TransactionSplit[], newTotal: number): TransactionSplit[] {
  const newCents = Math.round(newTotal * 100);
  const oldCents = splits.map(s => Math.round(s.chfAmount * 100));
  const oldSum = oldCents.reduce((sum, cents) => sum + cents, 0);
  if (oldSum === 0 || splits.length === 0) return splits;
  const raw = oldCents.map(cents => (cents * newCents) / oldSum);
  const floors = raw.map(value => Math.floor(value));
  let remainder = newCents - floors.reduce((sum, cents) => sum + cents, 0);
  const order = raw
    .map((value, i) => ({ i, frac: value - floors[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let n = 0; n < remainder; n++) floors[order[n % order.length].i]++;
  return splits.map((split, i) => ({ ...split, chfAmount: floors[i] / 100 }));
}

export interface FileImportRecord {
  file: string;
  source?: string;
  statementMonth?: string;
  dates: string[];
  importedAt?: string;
}

export class DB {
  private db: Database.Database;

  constructor(path: string = './data/finances.sqlite') {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    try {
      this.initSchema();
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  private initSchema() {
    this.db.exec(`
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
        fixed_override TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
      CREATE INDEX IF NOT EXISTS idx_transactions_source ON transactions(source);
      CREATE INDEX IF NOT EXISTS idx_transactions_merchant ON transactions(merchant);

      CREATE TABLE IF NOT EXISTS fx_rates (
        date TEXT NOT NULL,
        currency TEXT NOT NULL,
        rate_from_chf REAL NOT NULL,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (date, currency)
      );

      CREATE INDEX IF NOT EXISTS idx_fx_rates_currency ON fx_rates(currency, date);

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

      CREATE INDEX IF NOT EXISTS idx_splits_transaction ON transaction_splits(transaction_id);

      CREATE TABLE IF NOT EXISTS imports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file TEXT NOT NULL,
        source TEXT,
        min_date TEXT,
        max_date TEXT,
        statement_month TEXT,
        imported_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS import_dates (
        import_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        PRIMARY KEY (import_id, date),
        FOREIGN KEY (import_id) REFERENCES imports(id)
      );
    `);
    this.ensureColumn('transactions', 'exclude_override', 'TEXT');
    this.ensureColumn('transactions', 'fixed_override', 'TEXT');
    this.ensureColumn('transactions', 'pending', 'INTEGER DEFAULT 0');
    this.migrateImportIds();
  }

  runInTransaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  private ensureColumn(table: string, column: string, type: string): void {
    const cols = this.db.pragma(`table_info(${table})`) as Array<{ name: string }>;
    if (!cols.some(c => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }

  private migrateImportIds(): void {
    type Row = {
      id: string;
      date: string;
      source: string;
      merchant: string;
      description: string | null;
      originalAmount: number;
      chfAmount: number;
      kind: string | null;
      fileRowIndex: number;
      importedAt: string;
      reviewed: number;
      category: string | null;
    };

    const storedSwisscardIsCredit = (row: Row) => {
      if (row.originalAmount < 0 || row.kind === 'card-payment') return true;
      const text = `${row.description || ''} ${row.merchant}`.toLowerCase();
      return text.includes('refund') || text.includes('cashback');
    };

    const apply = this.db.transaction(() => {
      this.db.pragma('defer_foreign_keys = ON');

      const rows = this.db.prepare(`
        SELECT
          id, date, source, merchant, description, kind,
          original_amount as originalAmount,
          chf_amount as chfAmount,
          file_row_index as fileRowIndex,
          imported_at as importedAt,
          reviewed, category
        FROM transactions
        WHERE source NOT IN ('fixed', 'splitwise', 'sbb', 'twint')
          AND id NOT LIKE 'fixed:%'
          AND id NOT LIKE 'sw-%'
          AND id NOT LIKE 'twi-%'
      `).all() as Row[];

      if (rows.length === 0) return;

      const repairMerchant = this.db.prepare('UPDATE transactions SET merchant = ? WHERE id = ?');
      const repairSwisscardSign = this.db.prepare(
        'UPDATE transactions SET original_amount = ?, chf_amount = ? WHERE id = ?'
      );
      for (const row of rows) {
        const repaired = repairMojibake(row.merchant);
        if (repaired !== row.merchant) {
          repairMerchant.run(repaired, row.id);
          row.merchant = repaired;
        }
        if (row.source === 'swisscard') {
          const signed = swisscardSignedAmount(row.originalAmount, storedSwisscardIsCredit(row));
          if (signed !== row.originalAmount) {
            const signedChf = row.chfAmount === 0 ? 0 : Math.abs(row.chfAmount) * Math.sign(signed);
            repairSwisscardSign.run(signed, signedChf, row.id);
            row.originalAmount = signed;
            row.chfAmount = signedChf;
          }
        }
      }

      const deleteTx = this.db.prepare('DELETE FROM transactions WHERE id = ?');
      const deleteSplits = this.db.prepare('DELETE FROM transaction_splits WHERE transaction_id = ?');
      const moveSplits = this.db.prepare(
        'UPDATE transaction_splits SET transaction_id = ? WHERE transaction_id = ?'
      );
      const rename = this.db.prepare('UPDATE transactions SET id = ? WHERE id = ?');

      const score = (row: Row) => (row.reviewed ? 100 : 0) + (row.category ? 10 : 0);

      const collapseInto = (survivor: Row, extra: Row) => {
        const survivorHasSplits = this.db.prepare(
          'SELECT 1 FROM transaction_splits WHERE transaction_id = ?'
        ).get(survivor.id);
        if (!survivorHasSplits) {
          moveSplits.run(survivor.id, extra.id);
        } else {
          deleteSplits.run(extra.id);
        }
        deleteTx.run(extra.id);
      };

      const byRow = new Map<string, Row[]>();
      for (const row of rows) {
        const key = `${row.source}|${row.date}|${row.originalAmount}|${row.merchant}|${row.fileRowIndex}`;
        const group = byRow.get(key) || [];
        group.push(row);
        byRow.set(key, group);
      }

      const surviving: Row[] = [];
      for (const group of byRow.values()) {
        group.sort((a, b) => {
          const byScore = score(b) - score(a);
          if (byScore !== 0) return byScore;
          return a.importedAt < b.importedAt ? 1 : a.importedAt > b.importedAt ? -1 : a.id.localeCompare(b.id);
        });
        const survivor = group[0];
        for (const extra of group.slice(1)) {
          collapseInto(survivor, extra);
        }
        surviving.push(survivor);
      }

      surviving.sort((a, b) => {
        if (a.source !== b.source) return a.source.localeCompare(b.source);
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        if (a.originalAmount !== b.originalAmount) return a.originalAmount - b.originalAmount;
        if (a.merchant !== b.merchant) return a.merchant.localeCompare(b.merchant);
        if (a.fileRowIndex !== b.fileRowIndex) return a.fileRowIndex - b.fileRowIndex;
        return a.id.localeCompare(b.id);
      });

      const occurrence = new Map<string, number>();
      for (const row of surviving) {
        const tuple = `${row.source}|${row.date}|${row.originalAmount}|${row.merchant}`;
        const n = (occurrence.get(tuple) || 0) + 1;
        occurrence.set(tuple, n);
        const newId = importTransactionId(row.source, row.date, row.originalAmount, row.merchant, n);
        if (newId === row.id) continue;

        const taken = this.db.prepare('SELECT id FROM transactions WHERE id = ?').get(newId) as { id: string } | undefined;
        if (taken) {
          collapseInto({ ...row, id: taken.id }, row);
        } else {
          moveSplits.run(newId, row.id);
          rename.run(newId, row.id);
          row.id = newId;
        }
      }
    });
    apply();
  }

  // Turn a pre-split Revolut row (fee folded into the amount) into charge + fee.
  // Incoming rows already use the exclusive charge amount and a sibling Fee row.
  migrateFoldedRevolutFees(incoming: Transaction[]): { convertedIds: string[]; feeIds: string[] } {
    const convertedIds: string[] = [];
    const feeIds: string[] = [];
    const apply = this.db.transaction(() => {
      this.db.pragma('defer_foreign_keys = ON');
      const claimedOldIds = new Set<string>();
      const fees = incoming.filter(tx => tx.source === 'revolut' && tx.description === 'Fee');
      for (const fee of fees) {
        if (this.getTransaction(fee.id)) continue;
        const charge = incoming.find(tx =>
          tx.source === 'revolut' &&
          tx.id !== fee.id &&
          tx.date === fee.date &&
          tx.fileRowIndex === fee.fileRowIndex
        );
        if (!charge || this.getTransaction(charge.id)) continue;

        const inclusiveCents = Math.round((charge.originalAmount + fee.originalAmount) * 100);
        const oldRows = this.db.prepare(`
          SELECT id FROM transactions
          WHERE source = 'revolut' AND date = ? AND merchant = ?
            AND CAST(ROUND(original_amount * 100) AS INTEGER) = ?
          ORDER BY file_row_index, id
        `).all(charge.date, charge.merchant, inclusiveCents) as Array<{ id: string }>;
        const old = oldRows.find(row => !claimedOldIds.has(row.id));
        if (!old) continue;
        claimedOldIds.add(old.id);

        const oldTx = this.getTransaction(old.id);
        if (!oldTx) continue;

        const splits = this.getSplits(old.id);
        const feeCents = Math.round(fee.originalAmount * 100);
        const feeSplitIdxs = splits
          .map((part, i) => Math.round(part.chfAmount * 100) === feeCents ? i : -1)
          .filter(i => i >= 0);
        let movedFeeCategory: string | undefined;
        let chargeSplits = splits;
        if (feeSplitIdxs.length === 1) {
          const feeSplitAt = feeSplitIdxs[0];
          movedFeeCategory = splits[feeSplitAt].category;
          chargeSplits = splits.filter((_, i) => i !== feeSplitAt);
        }
        if (chargeSplits.length > 0) {
          chargeSplits = scaleSplitsTo(chargeSplits, charge.chfAmount);
        }

        this.db.prepare('UPDATE transactions SET original_amount = ?, chf_amount = ? WHERE id = ?')
          .run(charge.originalAmount, charge.chfAmount, old.id);
        if (charge.id !== old.id) {
          this.db.prepare('UPDATE transaction_splits SET transaction_id = ? WHERE transaction_id = ?')
            .run(charge.id, old.id);
          this.db.prepare('UPDATE transactions SET id = ? WHERE id = ?').run(charge.id, old.id);
        }
        this.db.prepare('DELETE FROM transaction_splits WHERE transaction_id = ?').run(charge.id);
        if (chargeSplits.length >= 2) {
          const insertSplit = this.db.prepare(
            'INSERT INTO transaction_splits (transaction_id, category, chf_amount) VALUES (?, ?, ?)'
          );
          for (const part of chargeSplits) {
            insertSplit.run(charge.id, part.category, part.chfAmount);
          }
        }

        const category = fee.category || movedFeeCategory;
        this.insertTransaction({
          ...oldTx,
          id: fee.id,
          merchant: fee.merchant,
          description: fee.description,
          originalAmount: fee.originalAmount,
          originalCurrency: fee.originalCurrency,
          chfAmount: fee.chfAmount,
          fileRowIndex: fee.fileRowIndex,
          kind: 'expense',
          category,
          reviewed: category ? !!oldTx.reviewed : false,
          coveredByFixedBill: undefined,
          fixedChanged: false,
          fixedMissing: false,
          splits: undefined
        });
        convertedIds.push(charge.id);
        feeIds.push(fee.id);
      }
    });
    apply();
    return { convertedIds, feeIds };
  }

  insertTransaction(tx: Transaction): void {
    const existing = this.getTransaction(tx.id);
    
    if (existing) {
      const updateStmt = this.db.prepare(`
        UPDATE transactions
        SET date = ?, source = ?, source_card = ?, merchant = ?, description = ?,
            original_amount = ?, original_currency = ?, chf_amount = ?,
            fx_rate = ?, fx_rate_date = ?, fx_conversion_failed = ?,
            file_row_index = ?, imported_at = ?, kind = ?, pending = ?
        WHERE id = ?
      `);
      
      updateStmt.run(
        tx.date,
        tx.source,
        tx.sourceCard || null,
        tx.merchant,
        tx.description || null,
        tx.originalAmount,
        tx.originalCurrency,
        tx.chfAmount,
        tx.fxRate || null,
        tx.fxRateDate || null,
        tx.fxConversionFailed ? 1 : 0,
        tx.fileRowIndex,
        tx.importedAt,
        tx.kind || null,
        tx.pending ? 1 : 0,
        tx.id
      );
    } else {
      const insertStmt = this.db.prepare(`
        INSERT INTO transactions (
          id, date, source, source_card, merchant, description,
          original_amount, original_currency, chf_amount,
          fx_rate, fx_rate_date, fx_conversion_failed,
          file_row_index, imported_at,
          category, confidence, explanation, categorization_source, reviewed,
          new_merchant, unusual_amount, possible_duplicate, unconverted_fx,
          fixed_missing, fixed_changed, covered_by_fixed_bill, kind, excluded,
          exclude_override, fixed_override, pending
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      insertStmt.run(
        tx.id,
        tx.date,
        tx.source,
        tx.sourceCard || null,
        tx.merchant,
        tx.description || null,
        tx.originalAmount,
        tx.originalCurrency,
        tx.chfAmount,
        tx.fxRate || null,
        tx.fxRateDate || null,
        tx.fxConversionFailed ? 1 : 0,
        tx.fileRowIndex,
        tx.importedAt,
        tx.category || null,
        tx.confidence ?? null,
        tx.explanation || null,
        tx.categorizationSource || null,
        tx.reviewed ? 1 : 0,
        tx.newMerchant ? 1 : 0,
        tx.unusualAmount ? 1 : 0,
        tx.possibleDuplicate ? 1 : 0,
        tx.unconvertedFx ? 1 : 0,
        tx.fixedMissing ? 1 : 0,
        tx.fixedChanged ? 1 : 0,
        tx.coveredByFixedBill || null,
        tx.kind || null,
        tx.excluded ? 1 : 0,
        tx.excludeOverride || null,
        tx.fixedOverride || null,
        tx.pending ? 1 : 0
      );
    }
  }

  insertTransactions(transactions: Transaction[]): void {
    const insert = this.db.transaction((txs: Transaction[]) => {
      for (const tx of txs) {
        this.insertTransaction(tx);
      }
    });
    insert(transactions);
  }

  getTransactionsByMonth(yearMonth: string): Transaction[] {
    const stmt = this.db.prepare(`
      SELECT
        id, date, source, source_card as sourceCard, merchant, description,
        original_amount as originalAmount, original_currency as originalCurrency,
        chf_amount as chfAmount, fx_rate as fxRate, fx_rate_date as fxRateDate,
        fx_conversion_failed as fxConversionFailed,
        file_row_index as fileRowIndex, imported_at as importedAt,
        category, confidence, explanation,
        categorization_source as categorizationSource, reviewed,
        new_merchant as newMerchant, unusual_amount as unusualAmount,
        possible_duplicate as possibleDuplicate, unconverted_fx as unconvertedFx,
        fixed_missing as fixedMissing, fixed_changed as fixedChanged,
        covered_by_fixed_bill as coveredByFixedBill, kind, excluded,
        exclude_override as excludeOverride,
        fixed_override as fixedOverride,
        pending
      FROM transactions
      WHERE date LIKE ? || '%'
      ORDER BY date, file_row_index
    `);
    const rows = stmt.all(yearMonth) as any[];
    return this.attachSplits(rows.map(row => this.mapTransaction(row)));
  }

  saveFxRate(rate: FxRate): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO fx_rates (date, currency, rate_from_chf, fetched_at)
      VALUES (?, ?, ?, ?)
    `);
    stmt.run(rate.date, rate.currency, rate.rateFromCHF, rate.fetchedAt);
  }

  getFxRate(date: string, currency: string): FxRate | undefined {
    const stmt = this.db.prepare(`
      SELECT date, currency, rate_from_chf as rateFromCHF, fetched_at as fetchedAt
      FROM fx_rates
      WHERE date = ? AND currency = ?
    `);
    return stmt.get(date, currency) as FxRate | undefined;
  }

  getTransaction(id: string): Transaction | undefined {
    const stmt = this.db.prepare(`
      SELECT
        id, date, source, source_card as sourceCard, merchant, description,
        original_amount as originalAmount, original_currency as originalCurrency,
        chf_amount as chfAmount, fx_rate as fxRate, fx_rate_date as fxRateDate,
        fx_conversion_failed as fxConversionFailed,
        file_row_index as fileRowIndex, imported_at as importedAt,
        category, confidence, explanation,
        categorization_source as categorizationSource, reviewed,
        new_merchant as newMerchant, unusual_amount as unusualAmount,
        possible_duplicate as possibleDuplicate, unconverted_fx as unconvertedFx,
        fixed_missing as fixedMissing, fixed_changed as fixedChanged,
        covered_by_fixed_bill as coveredByFixedBill, kind, excluded,
        exclude_override as excludeOverride,
        fixed_override as fixedOverride,
        pending
      FROM transactions
      WHERE id = ?
    `);
    const row = stmt.get(id) as any;
    if (!row) return undefined;
    return this.attachSplits([this.mapTransaction(row)])[0];
  }

  deleteTransaction(id: string): void {
    this.db.prepare('DELETE FROM transaction_splits WHERE transaction_id = ?').run(id);
    this.db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
  }

  updateTransactionCategorization(
    id: string,
    category: string,
    confidence: number,
    explanation: string,
    source: 'merchant_memory' | 'rule' | 'unknown',
    anomalies: {
      newMerchant: boolean;
      unusualAmount: boolean;
      possibleDuplicate: boolean;
      unconvertedFx: boolean;
    }
  ): void {
    const stmt = this.db.prepare(`
      UPDATE transactions
      SET category = ?, confidence = ?, explanation = ?, categorization_source = ?,
          new_merchant = ?, unusual_amount = ?, possible_duplicate = ?, unconverted_fx = ?
      WHERE id = ?
    `);
    stmt.run(
      category,
      confidence,
      explanation,
      source,
      anomalies.newMerchant ? 1 : 0,
      anomalies.unusualAmount ? 1 : 0,
      anomalies.possibleDuplicate ? 1 : 0,
      anomalies.unconvertedFx ? 1 : 0,
      id
    );
  }

  recordCorrection(normalizedMerchant: string, category: string): void {
    const now = new Date().toISOString();
    const existing = this.getMerchantMemory(normalizedMerchant);
    
    if (existing && existing.category !== category) {
      const stmt = this.db.prepare(`
        UPDATE merchant_memory
        SET category = ?, times_used = 1, last_used = ?
        WHERE normalized_merchant = ?
      `);
      stmt.run(category, now, normalizedMerchant);
    } else {
      const stmt = this.db.prepare(`
        INSERT INTO merchant_memory (normalized_merchant, category, times_used, last_used)
        VALUES (?, ?, 1, ?)
        ON CONFLICT(normalized_merchant) DO UPDATE SET
          category = excluded.category,
          times_used = times_used + 1,
          last_used = excluded.last_used
      `);
      stmt.run(normalizedMerchant, category, now);
    }
  }

  getMerchantMemory(normalizedMerchant: string): { category: string; timesUsed: number } | undefined {
    const stmt = this.db.prepare(`
      SELECT category, times_used as timesUsed
      FROM merchant_memory
      WHERE normalized_merchant = ?
    `);
    return stmt.get(normalizedMerchant) as { category: string; timesUsed: number } | undefined;
  }

  getAllMerchantHistory(): Array<{ normalizedMerchant: string; timesUsed: number }> {
    const stmt = this.db.prepare(`
      SELECT normalized_merchant as normalizedMerchant, times_used as timesUsed
      FROM merchant_memory
    `);
    return stmt.all() as Array<{ normalizedMerchant: string; timesUsed: number }>;
  }

  getTransactionsByMerchant(normalizedMerchant: string): Transaction[] {
    const stmt = this.db.prepare(`
      SELECT
        id, date, source, source_card as sourceCard, merchant, description,
        original_amount as originalAmount, original_currency as originalCurrency,
        chf_amount as chfAmount, fx_rate as fxRate, fx_rate_date as fxRateDate,
        fx_conversion_failed as fxConversionFailed,
        file_row_index as fileRowIndex, imported_at as importedAt,
        category, confidence, explanation,
        categorization_source as categorizationSource, reviewed,
        new_merchant as newMerchant, unusual_amount as unusualAmount,
        possible_duplicate as possibleDuplicate, unconverted_fx as unconvertedFx,
        fixed_missing as fixedMissing, fixed_changed as fixedChanged,
        covered_by_fixed_bill as coveredByFixedBill, kind, excluded,
        exclude_override as excludeOverride,
        fixed_override as fixedOverride,
        pending
      FROM transactions
      WHERE merchant = ?
      ORDER BY date DESC
    `);
    const rows = stmt.all(normalizedMerchant) as any[];
    return this.attachSplits(rows.map(row => this.mapTransaction(row)));
  }

  getTransactionsByDateRange(startDate: string, endDate: string): Transaction[] {
    const stmt = this.db.prepare(`
      SELECT
        id, date, source, source_card as sourceCard, merchant, description,
        original_amount as originalAmount, original_currency as originalCurrency,
        chf_amount as chfAmount, fx_rate as fxRate, fx_rate_date as fxRateDate,
        fx_conversion_failed as fxConversionFailed,
        file_row_index as fileRowIndex, imported_at as importedAt,
        category, confidence, explanation,
        categorization_source as categorizationSource, reviewed,
        new_merchant as newMerchant, unusual_amount as unusualAmount,
        possible_duplicate as possibleDuplicate, unconverted_fx as unconvertedFx,
        fixed_missing as fixedMissing, fixed_changed as fixedChanged,
        covered_by_fixed_bill as coveredByFixedBill, kind, excluded,
        exclude_override as excludeOverride,
        fixed_override as fixedOverride,
        pending
      FROM transactions
      WHERE date >= ? AND date <= ?
      ORDER BY date, file_row_index
    `);
    const rows = stmt.all(startDate, endDate) as any[];
    return this.attachSplits(rows.map(row => this.mapTransaction(row)));
  }

  getAllRules(): Array<{ id: number; pattern: string; category: string; description?: string }> {
    const stmt = this.db.prepare(`
      SELECT id, pattern, category, description
      FROM categorization_rules
      ORDER BY id
    `);
    return stmt.all() as Array<{ id: number; pattern: string; category: string; description?: string }>;
  }

  addRule(pattern: string, category: string, description?: string): void {
    const stmt = this.db.prepare(`
      INSERT INTO categorization_rules (pattern, category, description)
      VALUES (?, ?, ?)
    `);
    stmt.run(pattern, category, description || null);
  }

  markAsReviewed(id: string): void {
    const stmt = this.db.prepare(`
      UPDATE transactions
      SET reviewed = 1
      WHERE id = ?
    `);
    stmt.run(id);
  }

  markAsCoveredByFixedBill(id: string, billLabel: string, fixedChanged: boolean): void {
    const stmt = this.db.prepare(`
      UPDATE transactions
      SET covered_by_fixed_bill = ?,
          explanation = ?,
          fixed_changed = ?
      WHERE id = ?
    `);
    stmt.run(
      billLabel,
      `paid via fixed bill: ${billLabel}`,
      fixedChanged ? 1 : 0,
      id
    );
  }

  flagAmountChanged(id: string): void {
    const stmt = this.db.prepare(`
      UPDATE transactions SET fixed_changed = 1 WHERE id = ?
    `);
    stmt.run(id);
  }

  clearFixedCoverage(id: string): void {
    const stmt = this.db.prepare(`
      UPDATE transactions
      SET covered_by_fixed_bill = NULL,
          fixed_changed = 0,
          explanation = CASE
            WHEN explanation LIKE 'paid via fixed bill:%' THEN NULL
            ELSE explanation
          END
      WHERE id = ?
    `);
    stmt.run(id);
  }

  setFixedReviewFlags(id: string, missing: boolean, changed: boolean): void {
    const stmt = this.db.prepare(`
      UPDATE transactions
      SET fixed_missing = ?, fixed_changed = ?
      WHERE id = ?
    `);
    stmt.run(missing ? 1 : 0, changed ? 1 : 0, id);
  }

  getMonthTotal(yearMonth: string): number {
    const stmt = this.db.prepare(`
      SELECT SUM(chf_amount) as total
      FROM transactions
      WHERE date LIKE ? || '%'
        AND covered_by_fixed_bill IS NULL
        AND (excluded IS NULL OR excluded = 0)
    `);
    const result = stmt.get(yearMonth) as { total: number | null };
    return result.total || 0;
  }

  setSplits(transactionId: string, splits: TransactionSplit[]): void {
    const tx = this.getTransaction(transactionId);
    if (!tx) {
      throw new Error(`Transaction ${transactionId} not found`);
    }
    if (splits.length < 2) {
      throw new Error('A split needs at least two parts');
    }
    for (const part of splits) {
      if (!part.category.trim()) {
        throw new Error('Each split part needs a category');
      }
      if (!Number.isFinite(part.chfAmount)) {
        throw new Error(`Invalid amount for ${part.category}`);
      }
    }

    const sumCents = splits.reduce((acc, s) => acc + Math.round(s.chfAmount * 100), 0);
    const txCents = Math.round(tx.chfAmount * 100);
    if (sumCents !== txCents) {
      const sum = (sumCents / 100).toFixed(2);
      throw new Error(`Split amounts (${sum}) must sum to transaction amount (${tx.chfAmount.toFixed(2)})`);
    }

    const replace = this.db.transaction((parts: TransactionSplit[]) => {
      this.db.prepare('DELETE FROM transaction_splits WHERE transaction_id = ?').run(transactionId);
      const insert = this.db.prepare(`
        INSERT INTO transaction_splits (transaction_id, category, chf_amount)
        VALUES (?, ?, ?)
      `);
      for (const part of parts) {
        insert.run(transactionId, part.category, part.chfAmount);
      }
    });
    replace(splits);
  }

  setFixedOverride(id: string, override: 'unlink' | 'relink' | null): void {
    this.db.prepare('UPDATE transactions SET fixed_override = ? WHERE id = ?').run(override, id);
  }

  setExcluded(id: string, excluded: boolean, manual = false): void {
    if (manual) {
      const stmt = this.db.prepare(`
        UPDATE transactions
        SET excluded = ?, exclude_override = ?
        WHERE id = ?
      `);
      stmt.run(excluded ? 1 : 0, excluded ? 'exclude' : 'include', id);
      return;
    }
    const stmt = this.db.prepare('UPDATE transactions SET excluded = ? WHERE id = ?');
    stmt.run(excluded ? 1 : 0, id);
  }

  getSplits(transactionId: string): TransactionSplit[] {
    const stmt = this.db.prepare(`
      SELECT category, chf_amount as chfAmount
      FROM transaction_splits
      WHERE transaction_id = ?
      ORDER BY id
    `);
    return stmt.all(transactionId) as TransactionSplit[];
  }

  private mapTransaction(row: any): Transaction {
    return {
      ...row,
      fxConversionFailed: !!row.fxConversionFailed,
      reviewed: !!row.reviewed,
      newMerchant: !!row.newMerchant,
      unusualAmount: !!row.unusualAmount,
      possibleDuplicate: !!row.possibleDuplicate,
      unconvertedFx: !!row.unconvertedFx,
      fixedMissing: !!row.fixedMissing,
      fixedChanged: !!row.fixedChanged,
      excluded: !!row.excluded,
      excludeOverride: row.excludeOverride || undefined,
      fixedOverride: row.fixedOverride || undefined,
      pending: !!row.pending
    };
  }

  private attachSplits(transactions: Transaction[]): Transaction[] {
    if (transactions.length === 0) return transactions;

    const ids = transactions.map(t => t.id);
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db.prepare(`
      SELECT transaction_id as transactionId, category, chf_amount as chfAmount
      FROM transaction_splits
      WHERE transaction_id IN (${placeholders})
      ORDER BY id
    `).all(...ids) as Array<{ transactionId: string; category: string; chfAmount: number }>;

    const byId = new Map<string, TransactionSplit[]>();
    for (const row of rows) {
      const list = byId.get(row.transactionId) || [];
      list.push({ category: row.category, chfAmount: row.chfAmount });
      byId.set(row.transactionId, list);
    }

    return transactions.map(tx => {
      const splits = byId.get(tx.id);
      return splits && splits.length > 0 ? { ...tx, splits } : tx;
    });
  }

  recordFileImport(record: FileImportRecord): number {
    const dates = [...new Set(record.dates.filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)))].sort();
    const minDate = dates[0] || null;
    const maxDate = dates[dates.length - 1] || null;
    const importedAt = record.importedAt || new Date().toISOString();
    const insert = this.db.prepare(`
      INSERT INTO imports (file, source, min_date, max_date, statement_month, imported_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertDate = this.db.prepare('INSERT OR IGNORE INTO import_dates (import_id, date) VALUES (?, ?)');
    return this.db.transaction(() => {
      const result = insert.run(
        record.file,
        record.source || null,
        minDate,
        maxDate,
        record.statementMonth || null,
        importedAt
      );
      const importId = Number(result.lastInsertRowid);
      for (const date of dates) {
        insertDate.run(importId, date);
      }
      return importId;
    })();
  }

  monthCoveredByImport(yearMonth: string): boolean {
    const explicit = this.db.prepare(
      'SELECT 1 FROM imports WHERE statement_month = ? LIMIT 1'
    ).get(yearMonth);
    if (explicit) return true;

    const covered = this.db.prepare(`
      SELECT import_id FROM import_dates
      WHERE date LIKE ? || '%'
      GROUP BY import_id
      HAVING COUNT(*) >= ?
      LIMIT 1
    `).get(yearMonth, MONTH_COVER_MIN_DISTINCT_DATES);
    return !!covered;
  }

  close(): void {
    this.db.close();
  }
}
