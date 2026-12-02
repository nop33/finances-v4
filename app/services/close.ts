import {
  buildLedger,
  cents,
  ledgerHash,
  yearMonth,
  type Blocker,
  type YearMonth
} from '../domain/index.js';
import {
  assertMonthOpen,
  getLatestMonthClose,
  getMonth,
  insertMonth,
  insertMonthClose,
  isMonthClosed,
  listFeedsMissingMonthCoverage,
  MonthClosedError,
  reopenLatestMonthClose,
  runInImmediateAsync,
  runInTransaction,
  setMonthState,
  type Db
} from '../store/index.js';
import { resolveStoredMonth } from './resolve.js';

export { assertMonthOpen, isMonthClosed, MonthClosedError };

export type FeedCoverageBlocker = { kind: 'no_coverage'; source: string; account: string };
export type CloseBlocker = Blocker | FeedCoverageBlocker;
export type Warning =
  | { kind: 'vanished'; txId: string }
  | { kind: 'near_duplicate'; txId: string };
export type Preflight = { blockers: CloseBlocker[]; warnings: Warning[] };

export type CloseResult = {
  status: 'closed' | 'already_closed';
  version: number;
  ledgerHash: string;
};

export class CloseBlockedError extends Error {
  readonly code = 'blocked' as const;
  readonly blockers: CloseBlocker[];

  constructor(blockers: CloseBlocker[]) {
    super('close blocked');
    this.name = 'CloseBlockedError';
    this.blockers = blockers;
  }
}

export class CloseDriftError extends Error {
  readonly code = 'drift' as const;
  readonly ym: YearMonth;
  readonly storedHash: string;
  readonly computedHash: string;

  constructor(ym: YearMonth, storedHash: string, computedHash: string) {
    super(`close drift: ${ym}`);
    this.name = 'CloseDriftError';
    this.ym = ym;
    this.storedHash = storedHash;
    this.computedHash = computedHash;
  }
}

export class ExpectVersionError extends Error {
  readonly code = 'expect_version' as const;
  readonly ym: YearMonth;
  readonly expected: number;
  readonly actual: number;

  constructor(ym: YearMonth, expected: number, actual: number) {
    super(`expectVersion ${expected} != ${actual}`);
    this.name = 'ExpectVersionError';
    this.ym = ym;
    this.expected = expected;
    this.actual = actual;
  }
}

export class EmptyReopenReasonError extends Error {
  readonly code = 'empty_reason' as const;

  constructor() {
    super('reopen reason is required');
    this.name = 'EmptyReopenReasonError';
  }
}

function coverageBlockers(db: Db, ym: YearMonth): FeedCoverageBlocker[] {
  return listFeedsMissingMonthCoverage(db, ym).map((feed) => ({
    kind: 'no_coverage' as const,
    source: feed.source,
    account: feed.account
  }));
}

function sortBlockers(blockers: CloseBlocker[]): CloseBlocker[] {
  return [...blockers].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    if (a.kind === 'no_coverage' && b.kind === 'no_coverage') {
      return a.source.localeCompare(b.source) || a.account.localeCompare(b.account);
    }
    if (a.kind === 'fixed_flag' && b.kind === 'fixed_flag') {
      return a.billId.localeCompare(b.billId) || a.flagKind.localeCompare(b.flagKind);
    }
    if ('txId' in a && 'txId' in b) return a.txId.localeCompare(b.txId);
    return 0;
  });
}

export function preflight(db: Db, ym: string): Preflight {
  const month = yearMonth(ym);
  const view = resolveStoredMonth(db, month);
  return {
    blockers: sortBlockers([...view.blockers, ...coverageBlockers(db, month)]),
    warnings: []
  };
}

export async function close(
  db: Db,
  ym: string,
  opts?: { expectVersion?: number }
): Promise<CloseResult> {
  const monthKey = yearMonth(ym);
  return runInImmediateAsync(db, async () => {
    let month = getMonth(db, monthKey);
    const currentVersion = month?.currentVersion ?? 0;
    if (opts?.expectVersion !== undefined && opts.expectVersion !== currentVersion) {
      throw new ExpectVersionError(monthKey, opts.expectVersion, currentVersion);
    }
    if (!month) {
      month = insertMonth(db, {
        ym: monthKey,
        kind: 'transactional',
        state: 'open',
        currentVersion: 0
      });
    }

    const pf = preflight(db, monthKey);
    if (pf.blockers.length > 0) throw new CloseBlockedError(pf.blockers);

    const view = resolveStoredMonth(db, monthKey);
    const lines = buildLedger(view);
    const hash = await ledgerHash({ lines });
    const total = cents(view.totals.counted);

    if (month.state === 'closed') {
      const latest = getLatestMonthClose(db, monthKey);
      if (!latest) throw new Error(`closed month missing month_close: ${monthKey}`);
      if (latest.ledgerHash === hash) {
        return { status: 'already_closed', version: month.currentVersion, ledgerHash: hash };
      }
      throw new CloseDriftError(monthKey, latest.ledgerHash, hash);
    }

    const version = month.currentVersion + 1;
    insertMonthClose(db, {
      ym: monthKey,
      version,
      closedAt: new Date().toISOString(),
      ledgerHash: hash,
      total,
      lineCount: lines.length,
      reopenedAt: null,
      reopenReason: null
    });
    setMonthState(db, monthKey, 'closed', version);
    return { status: 'closed', version, ledgerHash: hash };
  });
}

export function reopen(db: Db, ym: string, reason: string): void {
  const monthKey = yearMonth(ym);
  if (reason.trim() === '') throw new EmptyReopenReasonError();
  runInTransaction(db, () => {
    const month = getMonth(db, monthKey);
    if (!month || month.state === 'open') return;
    setMonthState(db, monthKey, 'open', month.currentVersion);
    reopenLatestMonthClose(db, monthKey, reason, new Date().toISOString());
  });
}
