import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatImportSummary, runLegacyImport } from './import.js';
import { formatParityReport, runParity } from './parity.js';

export type LegacyImportArgs = {
  old: string;
  new: string;
  categories: string;
  excludeRules?: string;
  ownAccounts?: string;
  fixedBills?: string;
};
export type ParityArgs = { old: string; new: string; months: string[] };

const IMPORT_USAGE =
  'usage: legacy-import --old <old.sqlite> --new <new.sqlite> --categories <config.json> [--exclude-rules <file>] [--own-accounts <file>] [--fixed-bills <file>]';
const PARITY_USAGE =
  'usage: parity --old <old.sqlite> --new <new.sqlite> --month YYYY-MM [--month ...]';

function takeValue(argv: string[], i: number, flag: string): { value: string; next: number } {
  const value = argv[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a path`);
  return { value, next: i + 1 };
}

export function parseLegacyArgs(
  argv: string[]
): { cmd: 'legacy-import'; args: LegacyImportArgs } | { cmd: 'parity'; args: ParityArgs } {
  const cmd = argv[0];
  if (cmd === 'legacy-import') {
    let oldPath: string | undefined;
    let newPath: string | undefined;
    let categories: string | undefined;
    let excludeRules: string | undefined;
    let ownAccounts: string | undefined;
    let fixedBills: string | undefined;
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--old') {
        ({ value: oldPath, next: i } = takeValue(argv, i, arg));
        continue;
      }
      if (arg === '--new') {
        ({ value: newPath, next: i } = takeValue(argv, i, arg));
        continue;
      }
      if (arg === '--categories') {
        ({ value: categories, next: i } = takeValue(argv, i, arg));
        continue;
      }
      if (arg === '--exclude-rules') {
        ({ value: excludeRules, next: i } = takeValue(argv, i, arg));
        continue;
      }
      if (arg === '--own-accounts') {
        ({ value: ownAccounts, next: i } = takeValue(argv, i, arg));
        continue;
      }
      if (arg === '--fixed-bills') {
        ({ value: fixedBills, next: i } = takeValue(argv, i, arg));
        continue;
      }
      throw new Error(`unknown argument: ${arg}`);
    }
    if (!oldPath || !newPath || !categories) throw new Error(IMPORT_USAGE);
    const args: LegacyImportArgs = { old: oldPath, new: newPath, categories };
    if (excludeRules) args.excludeRules = excludeRules;
    if (ownAccounts) args.ownAccounts = ownAccounts;
    if (fixedBills) args.fixedBills = fixedBills;
    return { cmd, args };
  }
  if (cmd === 'parity') {
    let oldPath: string | undefined;
    let newPath: string | undefined;
    const months: string[] = [];
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--old') {
        ({ value: oldPath, next: i } = takeValue(argv, i, arg));
        continue;
      }
      if (arg === '--new') {
        ({ value: newPath, next: i } = takeValue(argv, i, arg));
        continue;
      }
      if (arg === '--month') {
        const month = argv[++i];
        if (!month || !/^\d{4}-\d{2}$/.test(month)) throw new Error('parity requires --month YYYY-MM');
        months.push(month);
        continue;
      }
      throw new Error(`unknown argument: ${arg}`);
    }
    if (!oldPath || !newPath || months.length === 0) throw new Error(PARITY_USAGE);
    return { cmd, args: { old: oldPath, new: newPath, months } };
  }
  throw new Error(
    `usage: node dist/legacy/cli.js ${IMPORT_USAGE.replace('usage: ', '')}\n` +
      `       node dist/legacy/cli.js ${PARITY_USAGE.replace('usage: ', '')}`
  );
}

export async function runCli(argv: string[]): Promise<number> {
  const parsed = parseLegacyArgs(argv);
  if (parsed.cmd === 'legacy-import') {
    const result = await runLegacyImport({
      oldPath: parsed.args.old,
      newPath: parsed.args.new,
      categoriesPath: parsed.args.categories,
      excludeRulesPath: parsed.args.excludeRules,
      ownAccountsPath: parsed.args.ownAccounts,
      fixedBillsPath: parsed.args.fixedBills
    });
    process.stdout.write(formatImportSummary(result));
    return 0;
  }
  const result = runParity({
    oldPath: parsed.args.old,
    newPath: parsed.args.new,
    months: parsed.args.months
  });
  process.stdout.write(formatParityReport(result));
  return result.pass ? 0 : 1;
}

const invoked =
  Boolean(process.argv[1]) && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (invoked) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
      process.exitCode = 1;
    }
  );
}
