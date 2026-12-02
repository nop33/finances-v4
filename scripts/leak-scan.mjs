#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const SQLITE_MAGIC = Buffer.from('SQLite format 3');

export function pathViolation(relPath) {
  const n = relPath.replaceAll('\\', '/');
  const base = n.slice(n.lastIndexOf('/') + 1);
  if (base === '.env') return 'env file';
  if (base.startsWith('.env.') && !base.endsWith('.example')) return 'env file';
  if (/\.(sqlite3?|db)$/i.test(base)) return 'database file';
  if (/\.(csv|xlsx|xls)$/i.test(base)) return 'spreadsheet/csv export';
  if (base === 'expences-columns.json') return 'category config';
  if (base === 'fixed-bills.json') return 'fixed bills config';
  if (base === '.exclude-rules.json') return 'exclude rules';
  if (base === '.own-accounts.json') return 'own-accounts config';
  if (n === 'uploads' || n.startsWith('uploads/')) return 'uploads/';
  if (n === 'exports' || n.startsWith('exports/')) return 'exports/';
  return null;
}

export function contentViolation(bytes) {
  if (bytes.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) return 'sqlite contents';
  const head = bytes.subarray(0, 4096).toString('utf8');
  if (/BEGIN [A-Z ]*PRIVATE KEY/.test(head)) return 'private key';
  return null;
}

function gitTrackedFiles() {
  const result = spawnSync('git', ['ls-files', '-z'], { encoding: 'buffer' });
  if (result.status !== 0) {
    throw new Error(result.stderr.toString('utf8') || 'git ls-files failed');
  }
  return result.stdout.toString('utf8').split('\0').filter(Boolean);
}

function main() {
  const files = gitTrackedFiles();
  const issues = [];
  for (const file of files) {
    const whyPath = pathViolation(file);
    if (whyPath) issues.push(`${file}: ${whyPath}`);
    if (!existsSync(file)) continue;
    const whyContent = contentViolation(readFileSync(file));
    if (whyContent) issues.push(`${file}: ${whyContent}`);
  }
  if (issues.length > 0) {
    console.error('leak scan failed:');
    for (const issue of issues) console.error(`  ${issue}`);
    process.exitCode = 1;
    return;
  }
  console.log(`ok: ${files.length} tracked files, no leaks`);
}

const invoked =
  Boolean(process.argv[1]) && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (invoked) main();
