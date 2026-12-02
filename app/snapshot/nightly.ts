import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { insertSnapshotLog, type Db } from '../store/index.js';
import { backupDatabase, sha256File } from './backup.js';

export const DATED_SNAPSHOT = /^finances-(\d{8})\.sqlite$/;
export const SNAPSHOT_KEEP = 14;

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function datedSnapshotName(now: Date): string {
  return `finances-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}.sqlite`;
}

export function snapshotDir(dataDir: string): string {
  return join(dataDir, 'snapshots');
}

export function listDatedSnapshots(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => DATED_SNAPSHOT.test(name))
    .sort()
    .reverse();
}

export function pruneDatedSnapshots(dir: string, keep: number = SNAPSHOT_KEEP): string[] {
  const files = listDatedSnapshots(dir);
  const removed: string[] = [];
  for (const name of files.slice(keep)) {
    unlinkSync(join(dir, name));
    removed.push(name);
  }
  return removed;
}

export async function runNightlySnapshot(
  db: Db,
  opts: { dir: string; now?: Date; keep?: number }
): Promise<{ path: string; sha256: string }> {
  mkdirSync(opts.dir, { recursive: true });
  const path = join(opts.dir, datedSnapshotName(opts.now ?? new Date()));
  await backupDatabase(db, path);
  const sha256 = await sha256File(path);
  insertSnapshotLog(db, { sha256, kind: 'nightly', path });
  pruneDatedSnapshots(opts.dir, opts.keep ?? SNAPSHOT_KEEP);
  return { path, sha256 };
}

export function msUntilNextLocalMidnight(now: Date): number {
  const next = new Date(now.getTime());
  next.setHours(24, 0, 0, 0);
  return Math.max(1, next.getTime() - now.getTime());
}

export type NightlySchedulerOpts = {
  run: () => Promise<void>;
  now?: () => Date;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
};

export function startNightlyScheduler(opts: NightlySchedulerOpts): () => void {
  const now = opts.now ?? (() => new Date());
  const setTimer = opts.setTimeoutFn ?? setTimeout;
  const clearTimer = opts.clearTimeoutFn ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (): void => {
    timer = setTimer(() => {
      void (async () => {
        try {
          await opts.run();
        } finally {
          schedule();
        }
      })();
    }, msUntilNextLocalMidnight(now()));
  };
  schedule();
  return () => {
    if (timer !== undefined) clearTimer(timer);
  };
}
