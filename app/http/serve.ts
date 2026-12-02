import type { FxPort } from '../ingest/index.js';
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

const db = openStore(process.env.DB_PATH ?? './data/finances.sqlite');
const server = await startServer({ db, token, host: '127.0.0.1', port, fx });
const addr = server.address();
if (addr && typeof addr === 'object') {
  process.stdout.write(`listening on http://127.0.0.1:${addr.port}\n`);
}

const shutdown = () => {
  server.close();
  db.close();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
