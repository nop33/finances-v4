import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

test('serve --help prints usage and does not open a database', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'finances-help-'));
  const dbPath = join(tmp, 'finances.sqlite');
  try {
    const result = spawnSync(
      process.execPath,
      ['dist/cli.js', 'serve', '--help'],
      {
        encoding: 'utf8',
        env: { ...process.env, DB_PATH: dbPath },
        timeout: 5000
      }
    );
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage:/);
    assert.match(result.stdout, /serve/);
    assert.ok(!existsSync(dbPath), 'serve --help must not create a database');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
