import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatImportSummary, runLegacyImport } from './import.js';
import { formatParityReport, runParity } from './parity.js';

export type LegacyImportArgs = { old: string; new: string; categories: string };
export type ParityArgs = { old: string; new: string; months: string[] };

export function parseLegacyArgs(
  argv: string[]
): { cmd: 'legacy-import'; args: LegacyImportArgs } | { cmd: 'parity'; args: ParityArgs } {
  const cmd = argv[0];
  if (cmd === 'legacy-import') {
    let oldPath: string | undefined;
    let newPath: string | undefined;
    let categories: string | undefined;
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--old') {
        oldPath = argv[++i];
        continue;
      }
      if (arg === '--new') {
        newPath = argv[++i];
        continue;
      }
      if (arg === '--categories') {
        categories = argv[++i];
        continue;
      }
      throw new Error(`unknown argument: ${arg}`);
    }
    if (!oldPath || !newPath || !categories) {
      throw new Error('usage: legacy-import --old <old.sqlite> --new <new.sqlite> --categories <config.json>');
    }
    return { cmd, args: { old: oldPath, new: newPath, categories } };
  }
  if (cmd === 'parity') {
    let oldPath: string | undefined;
    let newPath: string | undefined;
    const months: string[] = [];
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--old') {
        oldPath = argv[++i];
        continue;
      }
      if (arg === '--new') {
        newPath = argv[++i];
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
    if (!oldPath || !newPath || months.length === 0) {
      throw new Error('usage: parity --old <old.sqlite> --new <new.sqlite> --month YYYY-MM [--month ...]');
    }
    return { cmd, args: { old: oldPath, new: newPath, months } };
  }
  throw new Error(
    'usage: node dist/legacy/cli.js legacy-import --old <old.sqlite> --new <new.sqlite> --categories <config.json>\n' +
      '       node dist/legacy/cli.js parity --old <old.sqlite> --new <new.sqlite> --month YYYY-MM [--month ...]'
  );
}

export async function runCli(argv: string[]): Promise<number> {
  const parsed = parseLegacyArgs(argv);
  if (parsed.cmd === 'legacy-import') {
    const result = await runLegacyImport({
      oldPath: parsed.args.old,
      newPath: parsed.args.new,
      categoriesPath: parsed.args.categories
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
