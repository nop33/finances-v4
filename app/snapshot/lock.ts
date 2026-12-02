import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function servePidPath(dataDir: string): string {
  return join(dataDir, 'serve.pid');
}

export function writeServePid(pidPath: string, pid: number = process.pid): void {
  writeFileSync(pidPath, `${pid}\n`, 'utf8');
}

export function clearServePid(pidPath: string, pid: number = process.pid): void {
  if (!existsSync(pidPath)) return;
  const stored = Number.parseInt(readFileSync(pidPath, 'utf8').trim(), 10);
  if (stored === pid) unlinkSync(pidPath);
}

export function pidIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function runningServePid(pidPath: string): number | undefined {
  if (!existsSync(pidPath)) return undefined;
  const pid = Number.parseInt(readFileSync(pidPath, 'utf8').trim(), 10);
  return pidIsAlive(pid) ? pid : undefined;
}
