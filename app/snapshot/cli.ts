import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePruneArgs, runPruneCli } from './prune.js';
import { restoreSnapshot } from './restore.js';

export { parsePruneArgs } from './prune.js';

export function parseRestoreArgs(argv: string[]): { from: string; to: string } {
  if (argv[0] !== 'restore') {
    throw new Error('usage: restore --from <snapshot.sqlite> [--to <dest.sqlite>]');
  }
  let from: string | undefined;
  let to: string | undefined;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--from') {
      from = argv[++i];
      continue;
    }
    if (arg === '--to') {
      to = argv[++i];
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (!from) throw new Error('restore requires --from <snapshot.sqlite>');
  return { from, to: to ?? process.env.DB_PATH ?? './data/finances.sqlite' };
}

const USAGE =
  'usage: restore --from <snapshot.sqlite> [--to <dest.sqlite>]\n' +
  '       prune --before YYYY-MM [--apply] [--include-decided]';

async function main(argv: string[]): Promise<number> {
  const cmd = argv[2];
  if (cmd === 'restore') {
    const args = parseRestoreArgs(argv.slice(2));
    const result = restoreSnapshot(args);
    process.stdout.write(`restored ${args.from} -> ${result.to}\n`);
    return 0;
  }
  if (cmd === 'prune') {
    return runPruneCli(parsePruneArgs(argv.slice(2)));
  }
  throw new Error(USAGE);
}

const invoked =
  Boolean(process.argv[1]) && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (invoked) {
  main(process.argv).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
      process.exitCode = 1;
    }
  );
}
