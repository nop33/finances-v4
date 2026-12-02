import { copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { SCHEMA_VERSION } from '../store/migrations.js';
import { isPlainSqlite } from './backup.js';
import { runningServePid, servePidPath } from './lock.js';

export class RestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoreError';
  }
}

export type RestoreOpts = {
  from: string;
  to: string;
  pidPath?: string;
  expectedSchemaVersion?: number;
};

export function readSnapshotSchemaVersion(path: string): number {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const table = db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migration'`
    ).get() as { name: string } | undefined;
    if (!table) throw new RestoreError('snapshot has no schema_migration table');
    const row = db.prepare('SELECT MAX(id) AS v FROM schema_migration').get() as { v: number | null };
    if (row.v == null) throw new RestoreError('snapshot has no applied migrations');
    return row.v;
  } finally {
    db.close();
  }
}

export function restoreSnapshot(opts: RestoreOpts): { to: string; schemaVersion: number } {
  const from = resolve(opts.from);
  const to = resolve(opts.to);
  const expected = opts.expectedSchemaVersion ?? SCHEMA_VERSION;
  const pidPath = opts.pidPath ?? servePidPath(dirname(to));
  const running = runningServePid(pidPath);
  if (running !== undefined) {
    throw new RestoreError(`app is running (pid ${running}); stop it before restore`);
  }
  if (!existsSync(from)) throw new RestoreError(`snapshot not found: ${from}`);
  if (!isPlainSqlite(from)) throw new RestoreError('snapshot is not a plain sqlite database');
  const schemaVersion = readSnapshotSchemaVersion(from);
  if (schemaVersion > expected) {
    throw new RestoreError(
      `snapshot schema version ${schemaVersion} is newer than app ${expected}`
    );
  }
  mkdirSync(dirname(to), { recursive: true });
  const tmp = `${to}.${process.pid}.restore-tmp`;
  try {
    copyFileSync(from, tmp);
    renameSync(tmp, to);
  } catch (err) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw err;
  }
  for (const extra of [`${to}-wal`, `${to}-shm`]) {
    if (existsSync(extra)) unlinkSync(extra);
  }
  return { to, schemaVersion };
}
