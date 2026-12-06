import { createHash } from 'node:crypto';
import {
  bucketIdForExcludeReason,
  categoryId,
  normalizeMerchant,
  type ExcludeReason
} from '../domain/index.js';
import { addManualEntry, assignTxId, type FxPort } from '../ingest/index.js';
import {
  getDecision,
  getRawTransaction,
  listBillVersions,
  listCategorisationRules,
  listExcludeRules,
  listRawBySourceAccount,
  listRawTransactions,
  openStore,
  saveCategorisationRule,
  saveDecision,
  saveExcludeRule,
  upsertBill,
  upsertCategory,
  type BillInput,
  type Db,
  type RawTransaction,
  type StoredCategory,
  type StoredFixedBill,
  type Verdict
} from '../store/index.js';
import { categoryLookup, loadCategoryConfig, resolveCategoryId } from './categories.js';
import {
  configBillSchedule,
  loadExcludeRulesFile,
  loadFixedBillsFile,
  loadOwnAccountsFile,
  type MappedExcludeRule,
  type OldFixedAmountRow
} from './configs.js';
import {
  openOldDb,
  toCents,
  type OldDb,
  type OldMemory,
  type OldSplit,
  type OldTransaction
} from './old-db.js';

export type KindCounts = { imported: number; skipped: number; unmatched: number };

export type ImportResult = {
  counts: {
    categories: KindCounts;
    merchant_memory: KindCounts;
    rules: KindCounts;
    exclude_rules: KindCounts;
    own_accounts: KindCounts;
    bills: KindCounts;
    twint: KindCounts;
    splits: KindCounts;
    decisions: KindCounts;
  };
  unmatchedIds: string[];
};

const ZERO: KindCounts = { imported: 0, skipped: 0, unmatched: 0 };
const NO_FX: FxPort = { async getRate() { return null; } };
const FIXED_ID = /^fixed:([^:]+):(\d{4}-\d{2})$/;
const KIND_HINTS = new Set(['expense', 'transfer', 'income', 'card-payment', 'top-up', 'exchange']);
const KIND_ORDER = [
  'categories',
  'merchant_memory',
  'rules',
  'exclude_rules',
  'own_accounts',
  'bills',
  'twint',
  'splits',
  'decisions'
] as const;

function emptyResult(): ImportResult {
  return {
    counts: {
      categories: { ...ZERO },
      merchant_memory: { ...ZERO },
      rules: { ...ZERO },
      exclude_rules: { ...ZERO },
      own_accounts: { ...ZERO },
      bills: { ...ZERO },
      twint: { ...ZERO },
      splits: { ...ZERO },
      decisions: { ...ZERO }
    },
    unmatchedIds: []
  };
}

function bump(counts: KindCounts, field: keyof KindCounts): void {
  counts[field]++;
}

function ruleId(pattern: string): string {
  return createHash('sha256').update(`categorisation:${pattern}`).digest('hex').slice(0, 32);
}

function excludeId(rule: MappedExcludeRule): string {
  return createHash('sha256').update(`exclude:${rule.pattern}:${rule.match}:${rule.reason}`).digest('hex').slice(0, 32);
}

function ownAccountId(name: string): string {
  return createHash('sha256').update(`own-account:${name}`).digest('hex').slice(0, 32);
}

function excludeReasonOf(kind: string | null): ExcludeReason {
  if (kind === 'transfer' || kind === 'card-payment' || kind === 'top-up') return kind;
  return 'other';
}

function isExcluded(tx: OldTransaction): boolean {
  if (tx.excludeOverride === 'include') return false;
  if (tx.excludeOverride === 'exclude') return true;
  return tx.excluded;
}

function identityKey(source: string, date: string, merchant: string, amountCents: number, currency: string): string {
  return [source, date, merchant, String(amountCents), currency].join('\0');
}

function reconstructedAccount(tx: OldTransaction): string {
  if (tx.source === 'twint') return 'twint';
  return tx.sourceCard ?? '';
}

export async function expectedNewId(tx: OldTransaction, ordinal: number): Promise<string> {
  return assignTxId(
    {
      source: tx.source,
      account: reconstructedAccount(tx),
      bookedOn: tx.date,
      merchantRaw: tx.merchant,
      amount: toCents(tx.originalAmount),
      currency: tx.originalCurrency
    },
    ordinal
  );
}

async function matchMap(oldTxs: readonly OldTransaction[], newDb: Db): Promise<Map<string, string>> {
  const byOldId = new Map<string, string>();
  const newByKey = new Map<string, RawTransaction[]>();
  for (const tx of listRawTransactions(newDb)) {
    const key = identityKey(tx.source, tx.bookedOn, tx.merchantRaw, tx.original.amount, tx.original.currency);
    const list = newByKey.get(key) ?? [];
    list.push(tx);
    newByKey.set(key, list);
  }
  for (const list of newByKey.values()) list.sort((a, b) => a.id.localeCompare(b.id));

  const ordinals = new Map<string, number>();
  const usedNew = new Set<string>();
  for (const tx of oldTxs) {
    if (tx.source === 'fixed' || tx.source === 'twint') continue;
    const key = identityKey(tx.source, tx.date, tx.merchant, toCents(tx.originalAmount), tx.originalCurrency);
    const ordinal = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, ordinal);
    const hashed = await expectedNewId(tx, ordinal);
    if (getRawTransaction(newDb, hashed) && !usedNew.has(hashed)) {
      byOldId.set(tx.id, hashed);
      usedNew.add(hashed);
      continue;
    }
    const candidates = (newByKey.get(key) ?? []).filter((row) => !usedNew.has(row.id));
    const hit = candidates[ordinal - 1] ?? candidates[0];
    if (hit) {
      byOldId.set(tx.id, hit.id);
      usedNew.add(hit.id);
    }
  }
  return byOldId;
}

function importCategories(newDb: Db, rows: StoredCategory[], counts: KindCounts): void {
  for (const row of rows) {
    const before = newDb.prepare('SELECT id FROM category WHERE id = ?').get(row.id);
    upsertCategory(newDb, row);
    bump(counts, before ? 'skipped' : 'imported');
  }
}

function importRules(
  newDb: Db,
  old: OldDb,
  lookup: ReturnType<typeof categoryLookup>,
  counts: KindCounts
): void {
  const existing = new Set(listCategorisationRules(newDb).map((row) => row.pattern));
  for (const rule of old.listRules()) {
    const category = resolveCategoryId(rule.category, lookup);
    if (!category) {
      bump(counts, 'unmatched');
      continue;
    }
    if (existing.has(rule.pattern)) {
      bump(counts, 'skipped');
      continue;
    }
    saveCategorisationRule(newDb, {
      id: ruleId(rule.pattern),
      pattern: rule.pattern,
      category: categoryId(category),
      ...(rule.description ? { description: rule.description } : {})
    });
    existing.add(rule.pattern);
    bump(counts, 'imported');
  }
}

function importExcludeRules(newDb: Db, path: string, counts: KindCounts): void {
  const existing = listExcludeRules(newDb);
  const byId = new Map(existing.map((row) => [row.id, row]));
  for (const rule of loadExcludeRulesFile(path)) {
    const id = excludeId(rule);
    const current = byId.get(id);
    if (
      current &&
      current.pattern === rule.pattern &&
      current.label === rule.label &&
      current.reason === rule.reason &&
      current.match === rule.match
    ) {
      bump(counts, 'skipped');
      continue;
    }
    saveExcludeRule(newDb, { id, ...rule });
    byId.set(id, { id, ...rule });
    bump(counts, 'imported');
  }
}

function importOwnAccounts(newDb: Db, path: string, counts: KindCounts): void {
  const existing = listExcludeRules(newDb);
  const byId = new Map(existing.map((row) => [row.id, row]));
  for (const name of loadOwnAccountsFile(path)) {
    const id = ownAccountId(name);
    const rule: MappedExcludeRule = {
      pattern: name,
      label: 'own-account',
      reason: 'transfer',
      match: 'exact'
    };
    const current = byId.get(id);
    if (
      current &&
      current.pattern === rule.pattern &&
      current.label === rule.label &&
      current.reason === rule.reason &&
      current.match === rule.match
    ) {
      bump(counts, 'skipped');
      continue;
    }
    saveExcludeRule(newDb, { id, ...rule });
    byId.set(id, { id, ...rule });
    bump(counts, 'imported');
  }
}

function billMatches(stored: StoredFixedBill, input: BillInput): boolean {
  const periodMonths = input.periodMonths ?? (input.renewalMonth ? 12 : 1);
  return (
    stored.effectiveFrom === input.effectiveFrom &&
    stored.amount === input.amount &&
    stored.category === input.category &&
    stored.label === input.label &&
    stored.periodMonths === periodMonths &&
    (stored.renewalMonth ?? null) === (input.renewalMonth ?? null) &&
    JSON.stringify(stored.merchantPatterns) === JSON.stringify(input.merchantPatterns ?? []) &&
    stored.coverAnyAmount === !!input.coverAnyAmount &&
    stored.shareOf === !!input.shareOf &&
    stored.ended === !!input.ended
  );
}

function ensureBill(newDb: Db, input: BillInput): 'imported' | 'skipped' {
  const before = listBillVersions(newDb, input.billId);
  if (before.some((row) => billMatches(row, input))) return 'skipped';
  const stored = upsertBill(newDb, input);
  if (before.some((row) => row.version === stored.version)) return 'skipped';
  return 'imported';
}

function oldFixedRowsForBill(
  billId: string,
  label: string,
  txs: readonly OldTransaction[]
): OldFixedAmountRow[] {
  const rows: OldFixedAmountRow[] = [];
  for (const tx of txs) {
    if (tx.source !== 'fixed') continue;
    const parsed = FIXED_ID.exec(tx.id);
    if (parsed) {
      if (parsed[1] !== billId) continue;
      rows.push({ month: parsed[2]!, amount: toCents(tx.chfAmount) });
      continue;
    }
    if (tx.merchant !== label) continue;
    rows.push({ month: tx.date.slice(0, 7), amount: toCents(tx.chfAmount) });
  }
  return rows;
}

function importBillsFromConfig(
  newDb: Db,
  path: string,
  txs: readonly OldTransaction[],
  lookup: ReturnType<typeof categoryLookup>,
  counts: KindCounts
): void {
  for (const bill of loadFixedBillsFile(path)) {
    const category = resolveCategoryId(bill.category, lookup);
    if (!category) {
      bump(counts, 'unmatched');
      continue;
    }
    const fields: Omit<BillInput, 'effectiveFrom' | 'amount' | 'ended'> = {
      billId: bill.id,
      category,
      label: bill.label,
      merchantPatterns: bill.merchantPatterns ?? [],
      coverAnyAmount: !!bill.coverAnyAmount,
      shareOf: !!bill.shareOf
    };
    if (bill.periodMonths != null) fields.periodMonths = bill.periodMonths;
    else if (bill.renewalMonth != null) fields.periodMonths = 12;
    if (bill.renewalMonth != null) fields.renewalMonth = bill.renewalMonth;
    const schedule = configBillSchedule({
      configAmount: toCents(bill.monthlyAmount),
      configFrom: bill.activeFrom ?? '1970-01',
      ...(bill.activeUntil ? { activeUntil: bill.activeUntil } : {}),
      oldRows: oldFixedRowsForBill(bill.id, bill.label, txs)
    });
    let imported = false;
    for (const step of schedule) {
      const result = ensureBill(newDb, {
        ...fields,
        effectiveFrom: step.effectiveFrom,
        amount: step.amount,
        ended: step.ended
      });
      if (result === 'imported') imported = true;
    }
    bump(counts, imported ? 'imported' : 'skipped');
  }
}

function importBills(
  newDb: Db,
  txs: readonly OldTransaction[],
  lookup: ReturnType<typeof categoryLookup>,
  counts: KindCounts
): void {
  type Acc = {
    billId: string;
    label: string;
    category: string;
    amount: number;
    effectiveFrom: string;
    patterns: Set<string>;
    coverAnyAmount: boolean;
  };
  const bills = new Map<string, Acc>();
  const labelToBill = new Map<string, string>();

  for (const tx of txs) {
    if (tx.source !== 'fixed') continue;
    const parsed = FIXED_ID.exec(tx.id);
    const billId = parsed?.[1] ?? `fixed-${createHash('sha256').update(tx.id).digest('hex').slice(0, 12)}`;
    const month = parsed?.[2] ?? tx.date.slice(0, 7);
    const category = resolveCategoryId(tx.category, lookup);
    if (!category) {
      bump(counts, 'unmatched');
      continue;
    }
    const existing = bills.get(billId);
    if (!existing) {
      bills.set(billId, {
        billId,
        label: tx.merchant,
        category,
        amount: toCents(tx.chfAmount),
        effectiveFrom: month,
        patterns: new Set(),
        coverAnyAmount: false
      });
    } else if (month < existing.effectiveFrom) {
      existing.effectiveFrom = month;
    }
    labelToBill.set(tx.merchant, billId);
  }

  for (const tx of txs) {
    if (!tx.coveredByFixedBill) continue;
    const bill = bills.get(labelToBill.get(tx.coveredByFixedBill) ?? '');
    if (!bill) continue;
    bill.patterns.add(tx.merchant);
    if (toCents(tx.chfAmount) !== bill.amount) bill.coverAnyAmount = true;
  }

  for (const bill of bills.values()) {
    const before = listBillVersions(newDb, bill.billId);
    const stored = upsertBill(newDb, {
      billId: bill.billId,
      effectiveFrom: bill.effectiveFrom,
      amount: bill.amount,
      category: bill.category,
      label: bill.label,
      merchantPatterns: [...bill.patterns],
      coverAnyAmount: bill.coverAnyAmount
    });
    bump(counts, !before.length || stored.version !== before.at(-1)?.version ? 'imported' : 'skipped');
  }
}

function twintKey(date: string, merchant: string, amountCents: number, currency: string): string {
  return [date, merchant, String(amountCents), currency].join('\0');
}

async function importTwint(
  newDb: Db,
  oldTxs: readonly OldTransaction[],
  fx: FxPort,
  counts: KindCounts
): Promise<Map<string, string>> {
  const matched = new Map<string, string>();
  const existing = listRawBySourceAccount(newDb, 'twint', 'twint').filter((tx) => tx.enteredBy === 'manual');
  const used = new Set<string>();

  for (const tx of oldTxs.filter((row) => row.source === 'twint')) {
    const key = twintKey(tx.date, tx.merchant, toCents(tx.originalAmount), tx.originalCurrency);
    const already = existing.find(
      (row) => !used.has(row.id) && twintKey(row.bookedOn, row.merchantRaw, row.original.amount, row.original.currency) === key
    );
    if (already) {
      used.add(already.id);
      matched.set(tx.id, already.id);
      bump(counts, 'skipped');
      continue;
    }
    const created = await addManualEntry(
      newDb,
      {
        source: 'twint',
        account: 'twint',
        bookedOn: tx.date,
        merchantRaw: tx.merchant,
        amount: toCents(tx.originalAmount),
        currency: tx.originalCurrency,
        ...(tx.description ? { description: tx.description } : {}),
        ...(tx.kind && KIND_HINTS.has(tx.kind) ? { kindHint: tx.kind } : {})
      },
      fx
    );
    existing.push(created);
    used.add(created.id);
    matched.set(tx.id, created.id);
    bump(counts, 'imported');
  }
  return matched;
}

function splitVerdict(
  parts: OldSplit[],
  lookup: ReturnType<typeof categoryLookup>,
  txCents: number
): Verdict | undefined {
  const mapped: Array<{ category: string; amount: number }> = [];
  for (const part of parts) {
    const category = resolveCategoryId(part.category, lookup);
    if (!category) return undefined;
    mapped.push({ category, amount: toCents(part.chfAmount) });
  }
  const sum = mapped.reduce((n, part) => n + part.amount, 0);
  if (sum !== txCents && mapped.length > 0) {
    mapped[mapped.length - 1]!.amount += txCents - sum;
  }
  return { type: 'split', parts: mapped };
}

function verdictFor(
  tx: OldTransaction,
  parts: OldSplit[] | undefined,
  lookup: ReturnType<typeof categoryLookup>,
  newTx: RawTransaction
): Verdict | undefined {
  if (parts && parts.length >= 2) return splitVerdict(parts, lookup, newTx.chf.amount);
  if (isExcluded(tx)) {
    return { type: 'category', category: bucketIdForExcludeReason(excludeReasonOf(tx.kind)) };
  }
  const category = resolveCategoryId(tx.category, lookup);
  if (category) return { type: 'category', category };
  return undefined;
}

function rememberedMerchantKeys(newDb: Db): Set<string> {
  const rows = newDb.prepare(
    `SELECT r.merchant_raw AS merchant
     FROM decision d JOIN raw_transaction r ON r.id = d.tx_id
     WHERE d.remember_merchant = 1`
  ).all() as Array<{ merchant: string }>;
  return new Set(rows.map((row) => normalizeMerchant(row.merchant)));
}

function importDecisions(
  newDb: Db,
  oldTxs: readonly OldTransaction[],
  splits: Map<string, OldSplit[]>,
  memory: readonly OldMemory[],
  lookup: ReturnType<typeof categoryLookup>,
  idMap: Map<string, string>,
  result: ImportResult
): void {
  const memoryByMerchant = new Map(memory.map((row) => [row.normalizedMerchant, row]));
  const rememberedBefore = rememberedMerchantKeys(newDb);

  for (const tx of oldTxs) {
    if (tx.source === 'fixed') continue;
    const parts = splits.get(tx.id);
    const hasSplit = !!parts && parts.length >= 2;
    const wantsDecision = hasSplit || isExcluded(tx) || !!tx.category || tx.reviewed;
    if (!wantsDecision) continue;
    const newId = idMap.get(tx.id);
    if (!newId) {
      bump(result.counts.decisions, 'unmatched');
      if (hasSplit) bump(result.counts.splits, 'unmatched');
      result.unmatchedIds.push(tx.id);
      continue;
    }
    const raw = getRawTransaction(newDb, newId);
    if (!raw) {
      bump(result.counts.decisions, 'unmatched');
      if (hasSplit) bump(result.counts.splits, 'unmatched');
      result.unmatchedIds.push(tx.id);
      continue;
    }
    const verdict = verdictFor(tx, parts, lookup, raw);
    if (!verdict) {
      bump(result.counts.decisions, 'unmatched');
      if (hasSplit) bump(result.counts.splits, 'unmatched');
      result.unmatchedIds.push(tx.id);
      continue;
    }
    const rememberMerchant = verdict.type !== 'split' && (memoryByMerchant.has(normalizeMerchant(tx.merchant)) || tx.reviewed);
    const existing = getDecision(newDb, newId);
    if (
      existing &&
      JSON.stringify(existing.verdict) === JSON.stringify(verdict) &&
      existing.rememberMerchant === rememberMerchant
    ) {
      bump(result.counts.decisions, 'skipped');
      if (verdict.type === 'split') bump(result.counts.splits, 'skipped');
      continue;
    }
    saveDecision(newDb, {
      txId: newId,
      verdict,
      rememberMerchant,
      decidedAt: tx.importedAt || new Date().toISOString(),
      decidedBy: 'agent'
    });
    bump(result.counts.decisions, 'imported');
    if (verdict.type === 'split') bump(result.counts.splits, 'imported');
  }

  const rememberedAfter = rememberedMerchantKeys(newDb);
  for (const row of memory) {
    if (rememberedAfter.has(row.normalizedMerchant)) {
      bump(result.counts.merchant_memory, rememberedBefore.has(row.normalizedMerchant) ? 'skipped' : 'imported');
    } else {
      bump(result.counts.merchant_memory, 'unmatched');
    }
  }
}

export function formatImportSummary(result: ImportResult): string {
  const lines = KIND_ORDER.map((kind) => {
    const row = result.counts[kind];
    return `${kind} imported=${row.imported} skipped=${row.skipped} unmatched=${row.unmatched}`;
  });
  if (result.unmatchedIds.length > 0) {
    lines.push('unmatched');
    for (const id of result.unmatchedIds) lines.push(id);
  }
  return `${lines.join('\n')}\n`;
}

export async function runLegacyImport(opts: {
  oldPath: string;
  newPath: string;
  categoriesPath: string;
  excludeRulesPath?: string;
  ownAccountsPath?: string;
  fixedBillsPath?: string;
  fx?: FxPort;
}): Promise<ImportResult> {
  const old = openOldDb(opts.oldPath);
  const newDb = openStore(opts.newPath);
  try {
    const result = emptyResult();
    const categories = loadCategoryConfig(opts.categoriesPath);
    importCategories(newDb, categories, result.counts.categories);
    const lookup = categoryLookup(categories);
    importRules(newDb, old, lookup, result.counts.rules);
    if (opts.excludeRulesPath) {
      importExcludeRules(newDb, opts.excludeRulesPath, result.counts.exclude_rules);
    }
    if (opts.ownAccountsPath) {
      importOwnAccounts(newDb, opts.ownAccountsPath, result.counts.own_accounts);
    }
    const txs = old.listTransactions();
    if (opts.fixedBillsPath) {
      importBillsFromConfig(newDb, opts.fixedBillsPath, txs, lookup, result.counts.bills);
    } else {
      importBills(newDb, txs, lookup, result.counts.bills);
    }
    const twintIds = await importTwint(newDb, txs, opts.fx ?? NO_FX, result.counts.twint);
    const matched = await matchMap(txs, newDb);
    for (const [oldId, newId] of twintIds) matched.set(oldId, newId);
    importDecisions(newDb, txs, old.splitsByTx(), old.listMemory(), lookup, matched, result);
    result.unmatchedIds.sort();
    return result;
  } finally {
    old.close();
    newDb.close();
  }
}
