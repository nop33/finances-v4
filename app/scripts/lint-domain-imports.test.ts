import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  domainRootFromThisFile,
  extractModuleSpecifiers,
  findImportCycles,
  isAllowedDomainImport,
  isUiAppImport,
  lintDomainDir,
  lintUiDir,
  uiRootFromThisFile
} from './lint-domain-imports.js';

const domainFile = join('/tmp', 'app-domain', 'money.ts');
const domainRoot = join('/tmp', 'app-domain');

test('relative imports inside domain are allowed', () => {
  assert.equal(isAllowedDomainImport(domainFile, './ids.js', domainRoot), true);
  assert.equal(isAllowedDomainImport(domainFile, './ledger/hash.js', domainRoot), true);
});

test('node builtins, packages, and other layers are forbidden', () => {
  assert.equal(isAllowedDomainImport(domainFile, 'node:fs', domainRoot), false);
  assert.equal(isAllowedDomainImport(domainFile, 'better-sqlite3', domainRoot), false);
  assert.equal(isAllowedDomainImport(domainFile, '../store/connection.js', domainRoot), false);
  assert.equal(isAllowedDomainImport(domainFile, '../http/agent-server.js', domainRoot), false);
  assert.equal(isAllowedDomainImport(domainFile, '../ingest/service.js', domainRoot), false);
});

test('extracts static, side-effect, and dynamic specifiers', () => {
  const source = `
    import { x } from '../store/connection.js';
    import './ids.js';
    export { y } from 'node:fs';
    const z = await import('../http/errors.js');
  `;
  assert.deepEqual(extractModuleSpecifiers(source), [
    '../store/connection.js',
    'node:fs',
    '../http/errors.js',
    './ids.js'
  ]);
});

test('current domain tree passes lint', () => {
  const issues = lintDomainDir(domainRootFromThisFile());
  assert.deepEqual(issues, []);
});

test('a domain file that imports another layer fails lint', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'domain-lint-'));
  try {
    const dir = join(tmp, 'domain');
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'bad.ts'),
      "import { open } from '../store/connection.js';\nexport const n = 1;\n"
    );
    writeFileSync(join(dir, 'ok.ts'), "import { n } from './bad.js';\nexport { n };\n");
    const issues = lintDomainDir(dir);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.spec, '../store/connection.js');
    assert.match(issues[0]?.file ?? '', /bad\.ts$/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('lint CLI exits non-zero for a throwaway bad import', () => {
  const appRoot = fileURLToPath(new URL('../..', import.meta.url));
  const cli = join(appRoot, 'dist', 'scripts', 'lint-domain-imports.js');
  const tmp = mkdtempSync(join(tmpdir(), 'domain-lint-cli-'));
  try {
    const dir = join(tmp, 'domain');
    mkdirSync(dir);
    writeFileSync(join(dir, 'bad.ts'), "import fs from 'node:fs';\nexport const leak = fs;\n");
    const result = spawnSync(process.execPath, [cli, dir], {
      encoding: 'utf8',
      cwd: appRoot
    });
    assert.notEqual(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stderr, /bad\.ts/);
    assert.match(result.stderr, /node:fs/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('lint CLI exits zero on the real domain tree', () => {
  const appRoot = fileURLToPath(new URL('../..', import.meta.url));
  const cli = join(appRoot, 'dist', 'scripts', 'lint-domain-imports.js');
  const result = spawnSync(process.execPath, [cli], {
    encoding: 'utf8',
    cwd: appRoot
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /no external imports/);
  assert.match(result.stdout, /no app.ts imports, no cycles/);
});

test('ui modules may not import app.ts', () => {
  const from = join('/tmp', 'app-ui', 'bills-view.ts');
  assert.equal(isUiAppImport(from, './app.js'), true);
  assert.equal(isUiAppImport(from, './ledger-state.js'), false);
  assert.equal(isUiAppImport(join('/tmp', 'app-ui', 'app.ts'), './api.js'), false);
});

test('findImportCycles reports a two-file loop', () => {
  const a = '/tmp/ui/a.ts';
  const b = '/tmp/ui/b.ts';
  const cycles = findImportCycles(
    new Map([
      [a, [b]],
      [b, [a]]
    ])
  );
  assert.equal(cycles.length, 1);
  assert.deepEqual(cycles[0], [a, b, a]);
});

test('current ui tree has no app.ts imports or cycles', () => {
  const issues = lintUiDir(uiRootFromThisFile());
  assert.deepEqual(issues, []);
});

test('a ui file that imports app.ts fails lint', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ui-lint-'));
  try {
    const dir = join(tmp, 'ui');
    mkdirSync(dir);
    writeFileSync(join(dir, 'app.ts'), 'export const n = 1;\n');
    writeFileSync(join(dir, 'picker.ts'), "import { n } from './app.js';\nexport { n };\n");
    const issues = lintUiDir(dir);
    assert.equal(issues.some((issue) => issue.kind === 'app-import' && issue.spec === './app.js'), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('a ui import cycle fails lint', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ui-cycle-'));
  try {
    const dir = join(tmp, 'ui');
    mkdirSync(dir);
    writeFileSync(join(dir, 'a.ts'), "import { b } from './b.js';\nexport const a = b;\n");
    writeFileSync(join(dir, 'b.ts'), "import { a } from './a.js';\nexport const b = a;\n");
    const issues = lintUiDir(dir);
    assert.equal(issues.some((issue) => issue.kind === 'cycle'), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
