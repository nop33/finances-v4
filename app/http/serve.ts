import { dirname, resolve } from 'node:path';
import type { FxPort } from '../ingest/index.js';
import { runNightlySnapshot, snapshotDir, startNightlyScheduler } from '../snapshot/nightly.js';
import { clearServePid, servePidPath, writeServePid } from '../snapshot/lock.js';
import { openStore } from '../store/index.js';
import { requireAgentToken, startServer } from './server.js';

const fx: FxPort = {
  async getRate(date, currency) {
    try {
      const url = `https://api.frankfurter.app/${date}?from=CHF&to=${encodeURIComponent(currency)}`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = (await res.json()) as { rates?: Record<string, number> };
      const rate = data.rates?.[currency];
      return typeof rate === 'number' && rate > 0 && Number.isFinite(rate) ? rate : null;
    } catch {
      return null;
    }
  }
};

const token = requireAgentToken(process.env.AGENT_TOKEN);
const port = Number(process.env.PORT ?? 4321);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error(`invalid PORT: ${process.env.PORT ?? ''}`);
}
const host = process.env.HOST ?? '127.0.0.1';
const dbPath = process.env.DB_PATH ?? './data/finances.sqlite';
const dataDir = dirname(resolve(dbPath));
const snaps = process.env.SNAPSHOT_DIR ?? snapshotDir(dataDir);
const pidPath = process.env.SERVE_PID ?? servePidPath(dataDir);

const db = openStore(dbPath);
const server = await startServer({ db, token, host, port, fx, snapshotDir: snaps });
writeServePid(pidPath);
const addr = server.address();
if (addr && typeof addr === 'object') {
  process.stdout.write(`listening on http://${host}:${addr.port}\n`);
}

const stopNightly = startNightlyScheduler({
  run: () =>
    runNightlySnapshot(db, { dir: snaps }).then(() => undefined).catch((err) => {
      process.stderr.write(`nightly snapshot failed: ${err instanceof Error ? err.message : err}\n`);
    })
});
void runNightlySnapshot(db, { dir: snaps }).catch((err) => {
  process.stderr.write(`nightly snapshot failed: ${err instanceof Error ? err.message : err}\n`);
});

const shutdown = () => {
  stopNightly();
  clearServePid(pidPath);
  server.close();
  db.close();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
