import { dirname, resolve } from 'node:path';
import { yearMonth } from '../domain/index.js';
import { openStore, runInTransaction, type Db } from '../store/connection.js';
import { runNightlySnapshot, snapshotDir } from './nightly.js';

export class PruneDecidedError extends Error {
  readonly code = 'has_decisions' as const;
  readonly count: number;

  constructor(count: number) {
    super(count === 1 ? '1 row has a decision' : `${count} rows have a decision`);
    this.name = 'PruneDecidedError';
    this.count = count;
  }
}

export type PruneArgs = {
  before: string;
  apply: boolean;
  includeDecided: boolean;
};

export type PruneYearCount = { year: string; count: number };

export type PrunePlan = {
  before: string;
  cutoff: string;
  byYear: PruneYearCount[];
  total: number;
  decided: number;
};

export type PruneResult = {
  plan: PrunePlan;
  deletedRaw: number;
  deletedDates: number;
  snapshotPath?: string;
};

const USAGE = 'usage: prune --before YYYY-MM [--apply] [--include-decided]';

export function parsePruneArgs(argv: string[]): PruneArgs {
  if (argv[0] !== 'prune') throw new Error(USAGE);
  let before: string | undefined;
  let apply = false;
  let includeDecided = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--before') {
      before = argv[++i];
      continue;
    }
    if (arg === '--apply') {
      apply = true;
      continue;
    }
    if (arg === '--include-decided') {
      includeDecided = true;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (!before) throw new Error(USAGE);
  yearMonth(before);
  return { before, apply, includeDecided };
}

export function cutoffDate(before: string): string {
  return `${yearMonth(before)}-01`;
}

export function planPrune(db: Db, before: string): PrunePlan {
  const cutoff = cutoffDate(before);
  const byYear = db
    .prepare(
      `SELECT substr(booked_on, 1, 4) AS year, COUNT(*) AS count
       FROM raw_transaction
       WHERE booked_on < ?
       GROUP BY year
       ORDER BY year`
    )
    .all(cutoff) as PruneYearCount[];
  const total = byYear.reduce((sum, row) => sum + row.count, 0);
  const decided = (
    db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM raw_transaction r
         INNER JOIN decision d ON d.tx_id = r.id
         WHERE r.booked_on < ?`
      )
      .get(cutoff) as { n: number }
  ).n;
  return { before: yearMonth(before), cutoff, byYear, total, decided };
}

function deleteBefore(db: Db, cutoff: string, includeDecided: boolean): { deletedRaw: number; deletedDates: number } {
  if (includeDecided) {
    db.prepare(
      `DELETE FROM decision
       WHERE tx_id IN (SELECT id FROM raw_transaction WHERE booked_on < ?)`
    ).run(cutoff);
  }
  const raw = db.prepare('DELETE FROM raw_transaction WHERE booked_on < ?').run(cutoff);
  const dates = db.prepare('DELETE FROM import_batch_date WHERE date < ?').run(cutoff);
  return { deletedRaw: raw.changes, deletedDates: dates.changes };
}

export async function pruneRawTransactions(
  db: Db,
  opts: {
    before: string;
    apply?: boolean;
    includeDecided?: boolean;
    snapshotDir?: string;
    now?: Date;
  }
): Promise<PruneResult> {
  const plan = planPrune(db, opts.before);
  if (plan.decided > 0 && !opts.includeDecided && opts.apply) {
    throw new PruneDecidedError(plan.decided);
  }
  if (!opts.apply) {
    return { plan, deletedRaw: 0, deletedDates: 0 };
  }
  let snapshotPath: string | undefined;
  if (opts.snapshotDir) {
    const snap = await runNightlySnapshot(db, { dir: opts.snapshotDir, now: opts.now });
    snapshotPath = snap.path;
  }
  const deleted = runInTransaction(db, () => deleteBefore(db, plan.cutoff, Boolean(opts.includeDecided)));
  return { plan, ...deleted, ...(snapshotPath ? { snapshotPath } : {}) };
}

export function formatPrunePlan(plan: PrunePlan, mode: 'dry-run' | 'apply'): string {
  const lines = [`${mode} before ${plan.before}`];
  for (const row of plan.byYear) lines.push(`${row.year}: ${row.count}`);
  lines.push(`total: ${plan.total}`);
  if (plan.decided > 0) lines.push(`decided: ${plan.decided}`);
  return `${lines.join('\n')}\n`;
}

export async function runPruneCli(args: PruneArgs, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const dbPath = env.DB_PATH ?? './data/finances.sqlite';
  const snaps = env.SNAPSHOT_DIR ?? snapshotDir(dirname(resolve(dbPath)));
  const db = openStore(dbPath);
  try {
    const result = await pruneRawTransactions(db, {
      before: args.before,
      apply: args.apply,
      includeDecided: args.includeDecided,
      snapshotDir: args.apply ? snaps : undefined
    });
    process.stdout.write(formatPrunePlan(result.plan, args.apply ? 'apply' : 'dry-run'));
    if (args.apply) {
      if (result.snapshotPath) process.stdout.write(`snapshot ${result.snapshotPath}\n`);
      process.stdout.write(`deleted ${result.deletedRaw} raw_transaction\n`);
      process.stdout.write(`deleted ${result.deletedDates} import_batch_date\n`);
    }
    return 0;
  } catch (err) {
    if (err instanceof PruneDecidedError) {
      process.stderr.write(`refusing: ${err.message}\n`);
      return 1;
    }
    throw err;
  } finally {
    db.close();
  }
}
