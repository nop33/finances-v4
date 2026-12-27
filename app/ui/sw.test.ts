import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { extractModuleSpecifiers } from '../scripts/lint-domain-imports.js';

function precachePaths(source: string): string[] {
  const block = source.match(/const PRECACHE = \[([\s\S]*?)\];/);
  assert.ok(block, 'PRECACHE array is missing from sw.js');
  return [...block[1]!.matchAll(/'([^']+)'/g)].map((row) => row[1]!);
}

function walkRelativeJs(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of extractModuleSpecifiers(readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      const resolved = join(dirname(file), spec);
      if (!existsSync(resolved)) throw new Error(`missing import ${spec} from ${file}`);
      queue.push(resolved);
    }
  }
  return [...seen].sort();
}

test('service-worker PRECACHE includes every /ui/*.js module imported from app.js', () => {
  const entry = fileURLToPath(new URL('./app.js', import.meta.url));
  const swPath = fileURLToPath(new URL('../../ui/sw.js', import.meta.url));
  assert.equal(existsSync(entry), true, 'compiled dist/ui/app.js is missing');
  assert.equal(existsSync(swPath), true);

  const uiModules = walkRelativeJs(entry).map((file) => `/ui/${file.split(/[/\\]/).pop()}`);
  const precache = precachePaths(readFileSync(swPath, 'utf8'));
  const missing = uiModules.filter((path) => !precache.includes(path));
  assert.deepEqual(missing, [], `PRECACHE is missing imported modules: ${missing.join(', ')}`);
  assert.ok(precache.includes('/ui/ledger-state.js'));
  assert.ok(precache.includes('/ui/category-picker.js'));
  assert.ok(precache.includes('/ui/bills-view.js'));
  assert.equal(precache.includes('/ui/month-select.js'), false);
});
