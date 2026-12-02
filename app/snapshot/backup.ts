import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync
} from 'node:fs';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Db } from '../store/connection.js';

export const SQLITE_MAGIC = Buffer.from('SQLite format 3\0');

export async function backupDatabase(db: Db, destPath: string): Promise<void> {
  mkdirSync(dirname(destPath), { recursive: true });
  const tmp = `${destPath}.${process.pid}.tmp`;
  try {
    if (existsSync(tmp)) unlinkSync(tmp);
    await db.backup(tmp);
    renameSync(tmp, destPath);
  } catch (err) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw err;
  }
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export function sqliteMagic(path: string): Buffer {
  const buf = Buffer.alloc(SQLITE_MAGIC.length);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, buf, 0, buf.length, 0);
    return buf;
  } finally {
    closeSync(fd);
  }
}

export function isPlainSqlite(path: string): boolean {
  return sqliteMagic(path).equals(SQLITE_MAGIC);
}

export function fileSize(path: string): number {
  return statSync(path).size;
}
