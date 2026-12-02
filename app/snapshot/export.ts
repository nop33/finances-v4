import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { insertSnapshotLog, type Db } from '../store/index.js';
import { backupDatabase, fileSize, sha256File } from './backup.js';

export async function exportAgentSnapshot(
  db: Db,
  dir: string
): Promise<{ path: string; sha256: string; size: number }> {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `agent-${Date.now()}-${process.pid}-${randomBytes(4).toString('hex')}.sqlite`);
  await backupDatabase(db, path);
  const sha256 = await sha256File(path);
  const size = fileSize(path);
  insertSnapshotLog(db, { sha256, kind: 'agent', path });
  return { path, sha256, size };
}
