import { readFileSync } from 'node:fs';
import type { ExcludeReason, PatternMatch } from '../domain/index.js';

export type OldExcludeRuleFile = {
  pattern: string;
  description?: string;
  kind?: string;
  source?: string;
  direction?: string;
  match?: string;
};

export type MappedExcludeRule = {
  pattern: string;
  label: string;
  reason: ExcludeReason;
  match: PatternMatch;
};

export type OldFixedBillFile = {
  id: string;
  label: string;
  category: string;
  monthlyAmount: number;
  renewalMonth?: number;
  periodMonths?: number;
  merchantPatterns?: string[];
  activeFrom?: string;
  activeUntil?: string;
  coverAnyAmount?: boolean;
  shareOf?: boolean;
};

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ENOENT') throw new Error(`config not found: ${path}`);
    throw err;
  }
}

function excludeReasonOf(kind: string | undefined): ExcludeReason {
  if (kind === 'transfer' || kind === 'card-payment' || kind === 'top-up') return kind;
  return 'other';
}

export function loadExcludeRulesFile(path: string): MappedExcludeRule[] {
  const parsed = readJson(path);
  if (!Array.isArray(parsed)) throw new Error('exclude-rules must be a JSON array');
  const out: MappedExcludeRule[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== 'object') continue;
    const rule = row as OldExcludeRuleFile;
    if (typeof rule.pattern !== 'string' || !rule.pattern) continue;
    out.push({
      pattern: rule.pattern,
      label: typeof rule.description === 'string' && rule.description ? rule.description : 'exclude',
      reason: excludeReasonOf(rule.kind),
      match: rule.match === 'exact' ? 'exact' : 'contains'
    });
  }
  return out;
}

export function loadOwnAccountsFile(path: string): string[] {
  const parsed = readJson(path);
  if (!Array.isArray(parsed)) throw new Error('own-accounts must be a JSON array');
  return parsed.filter((name): name is string => typeof name === 'string' && name.trim() !== '');
}

export function loadFixedBillsFile(path: string): OldFixedBillFile[] {
  const parsed = readJson(path);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { bills?: unknown }).bills)) {
    throw new Error('fixed-bills must be a JSON object with a bills array');
  }
  const out: OldFixedBillFile[] = [];
  for (const row of (parsed as { bills: unknown[] }).bills) {
    if (!row || typeof row !== 'object') continue;
    const bill = row as OldFixedBillFile;
    if (typeof bill.id !== 'string' || !bill.id) continue;
    if (typeof bill.label !== 'string' || !bill.label) continue;
    if (typeof bill.category !== 'string' || !bill.category) continue;
    if (typeof bill.monthlyAmount !== 'number' || !(bill.monthlyAmount > 0)) continue;
    out.push(bill);
  }
  return out;
}

export function nextYearMonth(ym: string): string {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  if (month === 12) return `${year + 1}-01`;
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

export type OldFixedAmountRow = { month: string; amount: number };

export type BillAmountVersion = {
  effectiveFrom: string;
  amount: number;
  ended: boolean;
};

export function distinctAmountStarts(
  rows: readonly OldFixedAmountRow[]
): OldFixedAmountRow[] {
  const byMonth = new Map<string, number>();
  for (const row of rows) byMonth.set(row.month, row.amount);
  const starts: OldFixedAmountRow[] = [];
  for (const month of [...byMonth.keys()].sort()) {
    const amount = byMonth.get(month)!;
    const last = starts.at(-1);
    if (!last || last.amount !== amount) starts.push({ month, amount });
  }
  return starts;
}

export function configBillSchedule(opts: {
  configAmount: number;
  configFrom: string;
  activeUntil?: string;
  oldRows: readonly OldFixedAmountRow[];
}): BillAmountVersion[] {
  const starts = distinctAmountStarts(opts.oldRows);
  const out: BillAmountVersion[] = [];
  if (starts.length === 0) {
    out.push({ effectiveFrom: opts.configFrom, amount: opts.configAmount, ended: false });
  } else {
    for (const step of starts) {
      out.push({ effectiveFrom: step.month, amount: step.amount, ended: false });
    }
    const lastStart = starts.at(-1)!;
    if (lastStart.amount !== opts.configAmount) {
      const lastOldMonth = [...opts.oldRows.map((row) => row.month)].sort().at(-1)!;
      const afterOld = nextYearMonth(lastOldMonth);
      const from = opts.configFrom > lastOldMonth ? opts.configFrom : afterOld;
      out.push({ effectiveFrom: from, amount: opts.configAmount, ended: false });
    }
  }
  if (opts.activeUntil) {
    out.push({
      effectiveFrom: nextYearMonth(opts.activeUntil),
      amount: opts.configAmount,
      ended: true
    });
  }
  return out;
}
