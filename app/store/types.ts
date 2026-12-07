export type Cents = number;
export type FxStatus = 'ok' | 'fx_missing';
export type EnteredBy = 'import' | 'manual';
export type DecidedBy = 'ui' | 'agent';
export type ExcludeReason = 'transfer' | 'card-payment' | 'top-up' | 'other';
export type Tier = 'need' | 'want' | 'gifting' | 'savings';
export type CategoryKind = 'expense' | 'income';
export type MonthKind = 'transactional' | 'aggregate';
export type MonthState = 'open' | 'closed';

export type FxRate = {
  date: string;
  currency: string;
  rateFromChf: number;
  fetchedAt: string;
};

export type Month = {
  ym: string;
  kind: MonthKind;
  state: MonthState;
  currentVersion: number;
};

export type MonthClose = {
  ym: string;
  version: number;
  closedAt: string;
  ledgerHash: string;
  total: Cents;
  lineCount: number;
  reopenedAt: string | null;
  reopenReason: string | null;
};

export type FxApplied = {
  rate: number;
  asOf: string;
};

export type RawTransaction = {
  id: string;
  source: string;
  account: string;
  bookedOn: string;
  merchantRaw: string;
  merchantKey: string;
  merchantKeyVersion: number;
  description?: string;
  original: { amount: Cents; currency: string };
  chf: { amount: Cents; fx: FxApplied | null; status: FxStatus };
  kindHint?: string;
  pending: boolean;
  batchId: string | null;
  enteredBy: EnteredBy;
};

export type ImportBatch = {
  id: string;
  sha256: string;
  source: string;
  account: string;
  fileName: string;
  receivedAt: string;
  minDate: string | null;
  maxDate: string | null;
  rowCount: number;
  parseReport: string | null;
};

export type Verdict =
  | { type: 'category'; category: string }
  | { type: 'split'; parts: Array<{ category: string; amount: Cents }> }
  | { type: 'exclude'; reason: ExcludeReason };

export type Decision = {
  txId: string;
  verdict: Verdict;
  note?: string;
  rememberMerchant: boolean;
  decidedAt: string;
  decidedBy: DecidedBy;
  rev: number;
};

export class StaleRevisionError extends Error {
  readonly txId: string;
  readonly expectedRev: number;

  constructor(txId: string, expectedRev: number) {
    super(`stale rev for ${txId}: expected ${expectedRev}`);
    this.name = 'StaleRevisionError';
    this.txId = txId;
    this.expectedRev = expectedRev;
  }
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class MonthClosedError extends Error {
  readonly code = 'month_closed' as const;
  readonly ym: string;

  constructor(ym: string) {
    super(`month_closed: ${ym}`);
    this.name = 'MonthClosedError';
    this.ym = ym;
  }
}

export class MonthHasTransactionsError extends Error {
  readonly code = 'month_has_transactions' as const;
  readonly ym: string;

  constructor(ym: string) {
    super(`month_has_transactions: ${ym}`);
    this.name = 'MonthHasTransactionsError';
    this.ym = ym;
  }
}

export class MonthIsAggregateError extends Error {
  readonly code = 'month_is_aggregate' as const;
  readonly ym: string;

  constructor(ym: string) {
    super(`month_is_aggregate: ${ym}`);
    this.name = 'MonthIsAggregateError';
    this.ym = ym;
  }
}

export class UnknownCategoryError extends Error {
  readonly code = 'unknown_category' as const;
  readonly unknown: string[];

  constructor(unknown: string[]) {
    super(`unknown category: ${unknown.join(', ')}`);
    this.name = 'UnknownCategoryError';
    this.unknown = unknown;
  }
}
