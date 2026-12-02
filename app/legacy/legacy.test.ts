import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ingestFiles, type FxPort } from '../ingest/index.js';
import { openStore } from '../store/index.js';
import { parseLegacyArgs } from './cli.js';
import { bumpOldCafeAmount, buildSyntheticLegacy, SYNTHETIC_MERCHANTS, type SyntheticFixture } from './fixture.js';
import { formatImportSummary, runLegacyImport } from './import.js';
import { formatParityReport, runParity } from './parity.js';

const NO_FX: FxPort = { async getRate() { return null; } };
const CLI = fileURLToPath(new URL('./cli.js', import.meta.url));

const FORBIDDEN = [
  ...SYNTHETIC_MERCHANTS,
  'Example Rent',
  'manual coffee',
  'synthetic cafe rule'
];

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'legacy-'));
}

async function ingestNeon(fx: SyntheticFixture): Promise<void> {
  const db = openStore(fx.newDb);
  try {
    const result = await ingestFiles(
      db,
      [{ name: 'neon-synthetic.csv', bytes: readFileSync(fx.neonCsv) }],
      NO_FX
    );
    assert.equal(result[0]?.status, 'accepted');
  } finally {
    db.close();
  }
}

function assertPrivate(text: string): void {
  const lower = text.toLowerCase();
  for (const name of FORBIDDEN) {
    assert.equal(lower.includes(name.toLowerCase()), false, `leaked ${name}`);
  }
}

async function prepared(): Promise<{ dir: string; fx: SyntheticFixture }> {
  const dir = tmp();
  const fx = buildSyntheticLegacy(dir);
  await ingestNeon(fx);
  return { dir, fx };
}

test('parseLegacyArgs reads import and parity flags', () => {
  assert.deepEqual(parseLegacyArgs([
    'legacy-import',
    '--old',
    'o.sqlite',
    '--new',
    'n.sqlite',
    '--categories',
    'c.json'
  ]), {
    cmd: 'legacy-import',
    args: { old: 'o.sqlite', new: 'n.sqlite', categories: 'c.json' }
  });
  assert.deepEqual(parseLegacyArgs([
    'parity',
    '--old',
    'o.sqlite',
    '--new',
    'n.sqlite',
    '--month',
    '2024-10',
    '--month',
    '2024-11'
  ]), {
    cmd: 'parity',
    args: { old: 'o.sqlite', new: 'n.sqlite', months: ['2024-10', '2024-11'] }
  });
  assert.throws(() => parseLegacyArgs(['nope']), /usage:/);
});

test('round trip: ingest, legacy-import, parity PASS at zero cents', async () => {
  const { dir, fx } = await prepared();
  try {
    const imported = await runLegacyImport({
      oldPath: fx.oldDb,
      newPath: fx.newDb,
      categoriesPath: fx.categories
    });
    assert.equal(imported.counts.categories.imported, 3);
    assert.equal(imported.counts.rules.imported, 1);
    assert.equal(imported.counts.bills.imported, 1);
    assert.equal(imported.counts.twint.imported, 1);
    assert.equal(imported.counts.splits.imported, 1);
    assert.equal(imported.counts.decisions.imported, 5);
    assert.equal(imported.counts.decisions.unmatched, 1);
    assert.deepEqual(imported.unmatchedIds, ['neo-orphan01']);
    assert.equal(imported.counts.merchant_memory.imported, 1);

    const parity = runParity({ oldPath: fx.oldDb, newPath: fx.newDb, months: [fx.month] });
    assert.equal(parity.pass, true);
    assert.equal(parity.months[0]?.oldCents, 103884);
    assert.equal(parity.months[0]?.newCents, 103884);
    assert.deepEqual(parity.months[0]?.diffs, []);
    const printed = formatParityReport(parity);
    assert.match(printed, /^2024-10 PASS\nold_cents 103884\nnew_cents 103884\n$/);
    assertPrivate(printed);
    assertPrivate(formatImportSummary(imported));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy-import is idempotent: second run imports nothing', async () => {
  const { dir, fx } = await prepared();
  try {
    await runLegacyImport({ oldPath: fx.oldDb, newPath: fx.newDb, categoriesPath: fx.categories });
    const second = await runLegacyImport({
      oldPath: fx.oldDb,
      newPath: fx.newDb,
      categoriesPath: fx.categories
    });
    for (const kind of Object.values(second.counts)) {
      assert.equal(kind.imported, 0, JSON.stringify(second.counts));
    }
    assert.equal(second.counts.categories.skipped, 3);
    assert.equal(second.counts.rules.skipped, 1);
    assert.equal(second.counts.bills.skipped, 1);
    assert.equal(second.counts.twint.skipped, 1);
    assert.equal(second.counts.splits.skipped, 1);
    assert.equal(second.counts.decisions.skipped, 5);
    assert.equal(second.counts.merchant_memory.skipped, 1);
    assert.equal(second.counts.decisions.unmatched, 1);
    const parity = runParity({ oldPath: fx.oldDb, newPath: fx.newDb, months: [fx.month] });
    assert.equal(parity.pass, true);
    assert.equal(parity.months[0]?.oldCents, 103884);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parity FAILs with category id and signed cents only', async () => {
  const { dir, fx } = await prepared();
  try {
    await runLegacyImport({ oldPath: fx.oldDb, newPath: fx.newDb, categoriesPath: fx.categories });
    bumpOldCafeAmount(fx.oldDb, 13.34);
    const parity = runParity({ oldPath: fx.oldDb, newPath: fx.newDb, months: [fx.month] });
    assert.equal(parity.pass, false);
    assert.equal(parity.months[0]?.oldCents, 103984);
    assert.equal(parity.months[0]?.newCents, 103884);
    assert.deepEqual(parity.months[0]?.diffs, [{ category: 'Meals/Snacks', cents: -100 }]);
    const printed = formatParityReport(parity);
    assert.equal(
      printed,
      '2024-10 FAIL\nold_cents 103984\nnew_cents 103884\nMeals/Snacks -100\n'
    );
    assertPrivate(printed);
    assert.match(printed, /Meals\/Snacks -100/);
    assert.doesNotMatch(printed, /neo-aabbcc01/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI stdout/stderr of import and parity never include fixture merchants', async () => {
  const { dir, fx } = await prepared();
  try {
    const imported = spawnSync(process.execPath, [
      CLI,
      'legacy-import',
      '--old',
      fx.oldDb,
      '--new',
      fx.newDb,
      '--categories',
      fx.categories
    ], { encoding: 'utf8' });
    assert.equal(imported.status, 0, imported.stderr);
    assertPrivate(imported.stdout);
    assertPrivate(imported.stderr);
    assert.match(imported.stdout, /unmatched\nneo-orphan01/);

    const pass = spawnSync(process.execPath, [
      CLI,
      'parity',
      '--old',
      fx.oldDb,
      '--new',
      fx.newDb,
      '--month',
      fx.month
    ], { encoding: 'utf8' });
    assert.equal(pass.status, 0, pass.stderr);
    assertPrivate(pass.stdout);
    assertPrivate(pass.stderr);
    assert.match(pass.stdout, /2024-10 PASS/);

    bumpOldCafeAmount(fx.oldDb, 13.34);
    const fail = spawnSync(process.execPath, [
      CLI,
      'parity',
      '--old',
      fx.oldDb,
      '--new',
      fx.newDb,
      '--month',
      fx.month
    ], { encoding: 'utf8' });
    assert.equal(fail.status, 1);
    assertPrivate(fail.stdout);
    assertPrivate(fail.stderr);
    assert.match(fail.stdout, /2024-10 FAIL/);
    assert.match(fail.stdout, /Meals\/Snacks -100/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
