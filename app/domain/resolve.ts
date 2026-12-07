import { addMonths, type YearMonth } from './dates.js';
import { explain } from './explain.js';
import {
  effectiveBills,
  expectedChargeCents,
  matchBills,
  type FixedAck,
  type FixedBill,
  type FixedFlagKind
} from './fixed.js';
import type { TxId } from './ids.js';
import { countedLedger, incomeLedger, totalsFromLines, type LedgerLine } from './ledger.js';
import type { MerchantMemory } from './merchant.js';
import type { Cents } from './money.js';
import { suggest, type CategorisationRule } from './suggest.js';
import type { ExcludeRule } from './exclude.js';
import type { PaybackLink } from './payback.js';
import type { Category, Decision, RawTransaction, Suggestion } from './types.js';

export type FixedBillVersion = FixedBill;

export type Rules = {
  exclude: readonly ExcludeRule[];
  categorisation: readonly CategorisationRule[];
};

export type TxCard = {
  kind: 'tx';
  tx: RawTransaction;
  suggestion: Suggestion;
  decision: Decision | null;
  explanation: string;
};

export type FlagCard = {
  kind: 'fixed_flag';
  month: YearMonth;
  billId: string;
  flagKind: FixedFlagKind;
  ack: FixedAck | null;
};

export type Card = TxCard | FlagCard;

export type Blocker =
  | { kind: 'undecided'; txId: TxId }
  | { kind: 'fx_missing'; txId: TxId }
  | { kind: 'split_sum'; txId: TxId }
  | { kind: 'fixed_flag'; billId: string; flagKind: FixedFlagKind };

export type MonthTotals = {
  counted: Cents;
  byCategory: Array<{ category: LedgerLine['category']; amount: Cents }>;
};

export type MonthView = {
  cards: Card[];
  lines: LedgerLine[];
  incomeLines: LedgerLine[];
  totals: MonthTotals;
  incomeTotals: MonthTotals;
  blockers: Blocker[];
};

export type ResolveMonthInput = {
  month: YearMonth;
  raw: RawTransaction[];
  decisions: Map<TxId, Decision>;
  memory: readonly MerchantMemory[];
  rules: Rules;
  bills: FixedBillVersion[];
  acks: FixedAck[];
  categories: Category[];
  paybacks?: readonly PaybackLink[];
};

function inMonth(tx: RawTransaction, month: YearMonth): boolean {
  return tx.bookedOn.startsWith(month);
}

function inBillWindow(tx: RawTransaction, month: YearMonth): boolean {
  return inMonth(tx, addMonths(month, -1)) || inMonth(tx, month) || inMonth(tx, addMonths(month, 1));
}

function splitSum(decision: Decision): number | null {
  if (decision.verdict.type !== 'split') return null;
  return decision.verdict.parts.reduce((sum, part) => sum + part.amount, 0);
}

export function resolveMonth(i: ResolveMonthInput): MonthView {
  const raw = [...i.raw]
    .filter((tx) => inMonth(tx, i.month))
    .sort((a, b) => a.bookedOn.localeCompare(b.bookedOn) || a.id.localeCompare(b.id));
  const charges = i.raw.filter((tx) => inBillWindow(tx, i.month)).map((tx) => ({
    id: tx.id,
    merchant: tx.merchantRaw,
    amount: tx.chf.amount,
    bookedOn: tx.bookedOn
  }));
  const bills = effectiveBills(i.month, i.bills);
  const matched = matchBills(i.month, i.bills, charges, []);
  const covered = new Set(matched.coverage.map((row) => row.txId as string));
  const ackByKey = new Map(i.acks.filter((ack) => ack.month === i.month).map((ack) => [`${ack.billId}:${ack.kind}`, ack]));
  const ctx = {
    memory: i.memory,
    excludeRules: i.rules.exclude,
    categorisationRules: i.rules.categorisation
  };

  const cards: Card[] = [];
  const blockers: Blocker[] = [];

  for (const tx of raw) {
    const decision = i.decisions.get(tx.id) ?? null;
    const cover = matched.coverage.find((row) => row.txId === tx.id);
    const bill = cover ? bills.find((b) => b.billId === cover.billId) : undefined;
    const changed = Boolean(
      cover &&
        !cover.paidLate &&
        matched.flags.some((flag) => flag.billId === cover.billId && flag.kind === 'fixed_changed')
    );
    const suggestion = suggest(
      {
        merchantRaw: tx.merchantRaw,
        description: tx.description,
        fxStatus: tx.chf.status,
        ...(bill && cover
          ? {
              fixed: {
                billId: cover.billId,
                expected: expectedChargeCents(bill),
                changed,
                ...(cover.paidLate && cover.coversMonth
                  ? { coversMonth: cover.coversMonth, paidLate: true as const }
                  : {})
              }
            }
          : {})
      },
      ctx
    );
    cards.push({
      kind: 'tx',
      tx,
      suggestion,
      decision,
      explanation: explain(suggestion.reasons)
    });

    if (!decision) {
      blockers.push({ kind: 'undecided', txId: tx.id });
    }
    if (tx.chf.status === 'fx_missing') {
      blockers.push({ kind: 'fx_missing', txId: tx.id });
    }
    if (decision) {
      const sum = splitSum(decision);
      if (sum !== null && sum !== tx.chf.amount) {
        blockers.push({ kind: 'split_sum', txId: tx.id });
      }
    }
  }

  for (const flag of matched.flags) {
    const ack = ackByKey.get(`${flag.billId}:${flag.kind}`) ?? null;
    cards.push({
      kind: 'fixed_flag',
      month: i.month,
      billId: flag.billId,
      flagKind: flag.kind,
      ack
    });
    if (!ack) {
      blockers.push({ kind: 'fixed_flag', billId: flag.billId, flagKind: flag.kind });
    }
  }

  const lines = countedLedger({
    month: i.month,
    raw,
    decisions: i.decisions,
    coverage: covered,
    billLines: matched.lines,
    paybacks: i.paybacks ?? []
  });
  const incomeLines = incomeLedger({
    month: i.month,
    raw,
    decisions: i.decisions,
    paybacks: i.paybacks ?? []
  });
  const totals = totalsFromLines(lines);
  const incomeTotals = totalsFromLines(incomeLines);

  blockers.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    if (a.kind === 'fixed_flag' && b.kind === 'fixed_flag') {
      return a.billId.localeCompare(b.billId) || a.flagKind.localeCompare(b.flagKind);
    }
    if ('txId' in a && 'txId' in b) return a.txId.localeCompare(b.txId);
    return 0;
  });

  return { cards, lines, incomeLines, totals, incomeTotals, blockers };
}
