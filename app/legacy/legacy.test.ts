import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { firstMatchingExcludeRule } from '../domain/index.js';
import { ingestFiles, type FxPort } from '../ingest/index.js';
import { resolveStoredMonth } from '../services/resolve.js';
import {
  listBillVersions,
  listExcludeRules,
  listRawTransactions,
  openStore,
  toExcludeRules
} from '../store/index.js';
import { parseLegacyArgs } from './cli.js';
import {
  bumpOldCafeAmount,
  buildSyntheticLegacy,
  SYNTHETIC_EXCLUDE_RULES,
  SYNTHETIC_FIXED_BILLS,
  SYNTHETIC_MERCHANTS,
  SYNTHETIC_OWN_ACCOUNTS,
  SYNTHETIC_PATTERNS,
  type SyntheticFixture
} from './fixture.js';
import { formatImportSummary, runLegacyImport } from './import.js';
import { formatParityReport, runParity } from './parity.js';

process.env.HISTORY_START = '2000-01';

const NO_FX: FxPort = { async getRate() { return null; } };
const CLI = fileURLToPath(new URL('./cli.js', import.meta.url));
const PASS_CENTS = 106184;

const FORBIDDEN = [
  ...SYNTHETIC_MERCHANTS,
  ...SYNTHETIC_PATTERNS,
  'Example Rent',
  'Example Insurance',
  'Example Phone',
  'manual coffee',
  'synthetic cafe rule',
  'Synthetic wallet transfer'
];

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'legacy-'));
}

async function ingestNeon(fx: SyntheticFixture): Promise<void> {
  const db = openStore(fx.newDb);
  try {
    const newline = await ingestFiles(
      db,
      [{ name: 'neon-synthetic.csv', bytes: readFileSync(fx.neonCsv) }],
      NO_FX
    );
    assert.equal(newline[0]?.status, 'accepted', JSON.stringify(newline[0]));
    const cafe = listRawTransactions(db).find((tx) => tx.merchantRaw === 'Cafe Example');
    assert.ok(cafe);
    assert.equal(cafe.merchantKey, 'Cafe Example');
    assert.equal(cafe.merchantRaw.includes('\n'), false);
    const flat = await ingestFiles(
      db,
      [{ name: 'neon-synthetic-flat.csv', bytes: readFileSync(fx.neonFlatCsv) }],
      NO_FX
    );
    assert.equal(flat[0]?.status, 'accepted');
    if (flat[0]?.status !== 'accepted') throw new Error('expected accepted');
    assert.equal(flat[0].new, 0);
    assert.equal(flat[0].unchanged, 6);
    assert.equal(listRawTransactions(db).find((tx) => tx.id === cafe.id)?.merchantRaw, 'Cafe Example');
    const splitwise = await ingestFiles(
      db,
      [{ name: 'splitwise-synthetic.csv', bytes: readFileSync(fx.splitwiseCsv), me: 'Alex Example' }],
      NO_FX
    );
    assert.equal(splitwise[0]?.status, 'accepted', JSON.stringify(splitwise[0]));
    const split = listRawTransactions(db).find((tx) => tx.source === 'splitwise');
    assert.ok(split);
    assert.equal(split.merchantRaw, 'Cafe Example');
    assert.equal(split.merchantKey, 'Cafe Example');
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

function withConfigs(fx: SyntheticFixture) {
  return {
    oldPath: fx.oldDb,
    newPath: fx.newDb,
    categoriesPath: fx.categories,
    excludeRulesPath: fx.excludeRules,
    ownAccountsPath: fx.ownAccounts,
    fixedBillsPath: fx.fixedBills
  };
}

async function prepared(): Promise<{ dir: string; fx: SyntheticFixture }> {
  const dir = tmp();
  const fx = buildSyntheticLegacy(dir);
  await ingestNeon(fx);
  return { dir, fx };
}

function assertConfigRoundTrip(fx: SyntheticFixture): void {
  const db = openStore(fx.newDb);
  try {
    const excludes = listExcludeRules(db);
    const wallet = excludes.find((row) => row.pattern === SYNTHETIC_EXCLUDE_RULES[0]!.pattern);
    assert.ok(wallet);
    assert.equal(wallet.label, SYNTHETIC_EXCLUDE_RULES[0]!.description);
    assert.equal(wallet.reason, 'transfer');
    assert.equal(wallet.match, 'contains');

    const space = excludes.find((row) => row.pattern === SYNTHETIC_OWN_ACCOUNTS[0]);
    assert.ok(space);
    assert.equal(space.label, 'own-account');
    assert.equal(space.reason, 'transfer');
    assert.equal(space.match, 'exact');

    const domainRules = toExcludeRules(excludes);
    assert.ok(firstMatchingExcludeRule({ merchantRaw: 'Example Wallet' }, domainRules));
    assert.ok(firstMatchingExcludeRule({ merchantRaw: 'Example Space' }, domainRules));

    const cafe = listRawTransactions(db).find((tx) => tx.merchantRaw === 'Cafe Example');
    assert.ok(cafe);
    assert.equal(cafe.merchantKey, 'Cafe Example');

    const rent = listBillVersions(db, 'example-rent');
    assert.equal(rent.length, 1);
    assert.equal(rent[0]?.effectiveFrom, '2024-10');
    assert.equal(rent[0]?.amount, 100000);
    assert.equal(rent[0]?.periodMonths, 1);
    assert.equal(rent[0]?.renewalMonth, undefined);
    assert.equal(rent[0]?.shareOf, false);
    assert.equal(rent[0]?.ended, false);
    assert.deepEqual(rent[0]?.merchantPatterns, ['Example Landlord']);

    const insurance = listBillVersions(db, 'example-insurance');
    assert.equal(insurance.length, 2);
    assert.equal(insurance[0]?.effectiveFrom, '2024-10');
    assert.equal(insurance[0]?.amount, 800);
    assert.equal(insurance[0]?.periodMonths, 12);
    assert.equal(insurance[0]?.renewalMonth, 3);
    assert.equal(insurance[0]?.category, 'Protection/Coverage');
    assert.equal(insurance[0]?.ended, false);
    assert.deepEqual(insurance[0]?.merchantPatterns, ['Example Insurer']);
    assert.equal(insurance[1]?.effectiveFrom, '2024-11');
    assert.equal(insurance[1]?.amount, 1000);
    assert.equal(insurance[1]?.periodMonths, 12);
    assert.equal(insurance[1]?.ended, false);

    const phone = listBillVersions(db, 'example-phone');
    assert.equal(phone.length, 2);
    assert.equal(phone[0]?.effectiveFrom, '2023-01');
    assert.equal(phone[0]?.ended, false);
    assert.equal(phone[0]?.amount, 2000);
    assert.equal(phone[0]?.category, 'Devices/Mobile');
    assert.deepEqual(phone[0]?.merchantPatterns, ['Example Carrier']);
    assert.equal(phone[1]?.effectiveFrom, '2024-06');
    assert.equal(phone[1]?.ended, true);
    assert.equal(phone[1]?.amount, 2000);

    const family = listBillVersions(db, 'example-family');
    assert.equal(family.length, 1);
    assert.equal(family[0]?.shareOf, true);
    assert.equal(family[0]?.amount, 1500);
    assert.equal(family[0]?.category, 'Fun/Events');
    assert.deepEqual(family[0]?.merchantPatterns, ['Example Family Plan']);
    assert.equal(family[0]?.ended, false);

    const view = resolveStoredMonth(db, fx.month);
    const merchants = view.lines.map((line) => line.merchant);
    assert.equal(merchants.includes('Example Wallet'), false);
    assert.equal(merchants.includes('Example Space'), false);
    assert.equal(merchants.includes('Example Phone'), false);
    assert.equal(merchants.includes('Example Carrier'), false);
    assert.ok(merchants.includes('Example Rent'));
    assert.ok(merchants.includes('Example Insurance'));
    assert.ok(merchants.includes('Example Family Plan'));
    const familyLines = view.lines.filter((line) => line.merchant === 'Example Family Plan');
    assert.equal(familyLines.length, 1);
    assert.equal(familyLines[0]?.amount, 1500);
    assert.equal(familyLines[0]?.source, 'fixed');
    const insuranceOct = view.lines.filter((line) => line.merchant === 'Example Insurance');
    assert.equal(insuranceOct.length, 1);
    assert.equal(insuranceOct[0]?.amount, 800);

    const later = resolveStoredMonth(db, fx.laterMonth);
    const insuranceNov = later.lines.filter((line) => line.merchant === 'Example Insurance');
    assert.equal(insuranceNov.length, 1);
    assert.equal(insuranceNov[0]?.amount, 1000);
  } finally {
    db.close();
  }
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
    'legacy-import',
    '--old',
    'o.sqlite',
    '--new',
    'n.sqlite',
    '--categories',
    'c.json',
    '--exclude-rules',
    'e.json',
    '--own-accounts',
    'a.json',
    '--fixed-bills',
    'b.json'
  ]), {
    cmd: 'legacy-import',
    args: {
      old: 'o.sqlite',
      new: 'n.sqlite',
      categories: 'c.json',
      excludeRules: 'e.json',
      ownAccounts: 'a.json',
      fixedBills: 'b.json'
    }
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

test('round trip: ingest, legacy-import with configs, parity PASS at zero cents', async () => {
  const { dir, fx } = await prepared();
  try {
    const imported = await runLegacyImport(withConfigs(fx));
    assert.equal(imported.counts.categories.imported, 6);
    assert.equal(imported.counts.rules.imported, 1);
    assert.equal(imported.counts.exclude_rules.imported, 1);
    assert.equal(imported.counts.own_accounts.imported, 1);
    assert.equal(imported.counts.bills.imported, SYNTHETIC_FIXED_BILLS.bills.length);
    assert.equal(imported.counts.twint.imported, 1);
    assert.equal(imported.counts.splits.imported, 1);
    assert.equal(imported.counts.decisions.imported, 7);
    assert.equal(imported.counts.decisions.unmatched, 1);
    assert.deepEqual(imported.unmatchedIds, ['neo-orphan01']);
    assert.equal(imported.counts.merchant_memory.imported, 1);

    assertConfigRoundTrip(fx);

    const parity = runParity({ oldPath: fx.oldDb, newPath: fx.newDb, months: [fx.month] });
    assert.equal(parity.pass, true);
    assert.equal(parity.months[0]?.oldCents, PASS_CENTS);
    assert.equal(parity.months[0]?.newCents, PASS_CENTS);
    assert.deepEqual(parity.months[0]?.diffs, []);
    const printed = formatParityReport(parity);
    assert.match(printed, /^2024-10 PASS\nold_cents 106184\nnew_cents 106184\n$/);
    assertPrivate(printed);
    assertPrivate(formatImportSummary(imported));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy-import is idempotent: second run imports nothing', async () => {
  const { dir, fx } = await prepared();
  try {
    await runLegacyImport(withConfigs(fx));
    const second = await runLegacyImport(withConfigs(fx));
    for (const kind of Object.values(second.counts)) {
      assert.equal(kind.imported, 0, JSON.stringify(second.counts));
    }
    assert.equal(second.counts.categories.skipped, 6);
    assert.equal(second.counts.rules.skipped, 1);
    assert.equal(second.counts.exclude_rules.skipped, 1);
    assert.equal(second.counts.own_accounts.skipped, 1);
    assert.equal(second.counts.bills.skipped, SYNTHETIC_FIXED_BILLS.bills.length);
    assert.equal(second.counts.twint.skipped, 1);
    assert.equal(second.counts.splits.skipped, 1);
    assert.equal(second.counts.decisions.skipped, 7);
    assert.equal(second.counts.merchant_memory.skipped, 1);
    assert.equal(second.counts.decisions.unmatched, 1);
    const parity = runParity({ oldPath: fx.oldDb, newPath: fx.newDb, months: [fx.month] });
    assert.equal(parity.pass, true);
    assert.equal(parity.months[0]?.oldCents, PASS_CENTS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--exclude-rules is idempotent', async () => {
  const { dir, fx } = await prepared();
  try {
    const opts = {
      oldPath: fx.oldDb,
      newPath: fx.newDb,
      categoriesPath: fx.categories,
      excludeRulesPath: fx.excludeRules
    };
    const first = await runLegacyImport(opts);
    assert.equal(first.counts.exclude_rules.imported, 1);
    assert.equal(first.counts.own_accounts.imported, 0);
    const second = await runLegacyImport(opts);
    assert.equal(second.counts.exclude_rules.imported, 0);
    assert.equal(second.counts.exclude_rules.skipped, 1);
    assertPrivate(formatImportSummary(first));
    assertPrivate(formatImportSummary(second));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--own-accounts is idempotent', async () => {
  const { dir, fx } = await prepared();
  try {
    const opts = {
      oldPath: fx.oldDb,
      newPath: fx.newDb,
      categoriesPath: fx.categories,
      ownAccountsPath: fx.ownAccounts
    };
    const first = await runLegacyImport(opts);
    assert.equal(first.counts.own_accounts.imported, 1);
    assert.equal(first.counts.exclude_rules.imported, 0);
    const second = await runLegacyImport(opts);
    assert.equal(second.counts.own_accounts.imported, 0);
    assert.equal(second.counts.own_accounts.skipped, 1);
    assertPrivate(formatImportSummary(first));
    assertPrivate(formatImportSummary(second));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--fixed-bills is idempotent', async () => {
  const { dir, fx } = await prepared();
  try {
    const opts = {
      oldPath: fx.oldDb,
      newPath: fx.newDb,
      categoriesPath: fx.categories,
      fixedBillsPath: fx.fixedBills
    };
    const first = await runLegacyImport(opts);
    assert.equal(first.counts.bills.imported, SYNTHETIC_FIXED_BILLS.bills.length);
    const second = await runLegacyImport(opts);
    assert.equal(second.counts.bills.imported, 0);
    assert.equal(second.counts.bills.skipped, SYNTHETIC_FIXED_BILLS.bills.length);
    assertPrivate(formatImportSummary(first));
    assertPrivate(formatImportSummary(second));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('without --fixed-bills, reconstruction is the fallback and drops period fields', async () => {
  const { dir, fx } = await prepared();
  try {
    const imported = await runLegacyImport({
      oldPath: fx.oldDb,
      newPath: fx.newDb,
      categoriesPath: fx.categories
    });
    assert.equal(imported.counts.bills.imported, 3);
    assert.equal(imported.counts.exclude_rules.imported, 0);
    assert.equal(imported.counts.own_accounts.imported, 0);
    const db = openStore(fx.newDb);
    try {
      assert.equal(listBillVersions(db, 'example-phone').length, 0);
      const insurance = listBillVersions(db, 'example-insurance');
      assert.equal(insurance.length, 1);
      assert.equal(insurance[0]?.periodMonths, 1);
      assert.equal(insurance[0]?.renewalMonth, undefined);
      const family = listBillVersions(db, 'example-family');
      assert.equal(family.length, 1);
      assert.equal(family[0]?.shareOf, false);
      assert.equal(family[0]?.coverAnyAmount, true);
    } finally {
      db.close();
    }
    const parity = runParity({ oldPath: fx.oldDb, newPath: fx.newDb, months: [fx.month] });
    assert.equal(parity.pass, true);
    assert.equal(parity.months[0]?.oldCents, PASS_CENTS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parity FAILs with category id and signed cents only', async () => {
  const { dir, fx } = await prepared();
  try {
    await runLegacyImport(withConfigs(fx));
    bumpOldCafeAmount(fx.oldDb, 13.34);
    const parity = runParity({ oldPath: fx.oldDb, newPath: fx.newDb, months: [fx.month] });
    assert.equal(parity.pass, false);
    assert.equal(parity.months[0]?.oldCents, PASS_CENTS + 100);
    assert.equal(parity.months[0]?.newCents, PASS_CENTS);
    assert.deepEqual(parity.months[0]?.diffs, [{ category: 'Meals/Snacks', cents: -100 }]);
    const printed = formatParityReport(parity);
    assert.equal(
      printed,
      '2024-10 FAIL\nold_cents 106284\nnew_cents 106184\nMeals/Snacks -100\n'
    );
    assertPrivate(printed);
    assert.match(printed, /Meals\/Snacks -100/);
    assert.doesNotMatch(printed, /neo-aabbcc01/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI stdout/stderr of import and parity never include fixture merchants or rule patterns', async () => {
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
      fx.categories,
      '--exclude-rules',
      fx.excludeRules,
      '--own-accounts',
      fx.ownAccounts,
      '--fixed-bills',
      fx.fixedBills
    ], { encoding: 'utf8' });
    assert.equal(imported.status, 0, imported.stderr);
    assertPrivate(imported.stdout);
    assertPrivate(imported.stderr);
    assert.match(imported.stdout, /unmatched\nneo-orphan01/);
    assert.match(imported.stdout, /exclude_rules imported=1 skipped=0 unmatched=0/);
    assert.match(imported.stdout, /own_accounts imported=1 skipped=0 unmatched=0/);
    assert.match(imported.stdout, /bills imported=4 skipped=0 unmatched=0/);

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
    assert.match(pass.stdout, /old_cents 106184/);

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
