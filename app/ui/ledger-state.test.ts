import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  BillsPayload,
  CardJson,
  Category,
  DecisionBody,
  DecisionJson,
  LedgerLineJson,
  MonthRow,
  PaybackLinkJson,
  TxCardJson,
  TxJson
} from './api.js';
import { createLedger, type LedgerApi } from './ledger-state.js';

function memoryStorage(initial: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    }
  };
}

function monthRow(ym: string, over: Partial<MonthRow> = {}): MonthRow {
  return { ym, state: 'open', kind: 'transactional', decided: 0, total: 1, needs_attention: 1, ...over };
}

function category(id: string, over: Partial<Category> = {}): Category {
  const [group, leaf] = id.includes('/') ? (id.split('/') as [string, string]) : ['Food', id];
  return { id, group, leaf, tier: 'want', active: true, sheet_column: null, ...over };
}

function txCard(id: string, bookedOn: string, merchant: string): TxCardJson {
  return {
    kind: 'tx',
    tx: {
      id,
      source: 'neon',
      account: 'neon-chf',
      booked_on: bookedOn,
      merchant_raw: merchant,
      merchant_key: merchant.toLowerCase(),
      description: null,
      original: { amount_cents: 100, currency: 'CHF' },
      chf: { amount_cents: 100, currency: 'CHF', fx: null, status: 'ok' },
      pending: false,
      entered_by: 'import'
    },
    suggestion: { verdict: { type: 'none' }, confidence: 0, reasons: [], flags: [] },
    decision: null,
    explanation: 'synthetic'
  };
}

function line(txId: string, month: string): LedgerLineJson {
  return {
    line_id: `${txId}:0`,
    month,
    date: `${month}-01`,
    source: 'neon',
    merchant: txId,
    category: 'coffee',
    amount_cents: 100,
    currency: 'CHF',
    tx_id: txId,
    reviewed: false,
    splitwise_adjustment: null
  };
}

function txJson(id: string, bookedOn: string): TxJson {
  return {
    id,
    source: 'cash',
    account: 'cash',
    booked_on: bookedOn,
    merchant_raw: 'Bakery',
    merchant_key: 'bakery',
    description: null,
    original: { amount_cents: 380, currency: 'CHF' },
    chf: { amount_cents: 380, currency: 'CHF', fx: null, status: 'ok' },
    pending: false,
    entered_by: 'manual'
  };
}

function txIds(cards: CardJson[]): string[] {
  return cards.filter((card): card is TxCardJson => card.kind === 'tx').map((card) => card.tx.id);
}

function emptyBills(asOf = '2024-10'): BillsPayload {
  return {
    as_of: asOf,
    totals: { bills_cents: 0, apps_cents: 0, commitments_cents: 0, total_cents: 0 },
    bills: []
  };
}

function decision(txId: string, rev: number): DecisionJson {
  return {
    tx_id: txId,
    verdict: { type: 'category', category: 'coffee' },
    note: null,
    remember_merchant: true,
    decided_at: '2024-10-20T08:00:00.000Z',
    decided_by: 'ui',
    rev
  };
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitUntil(fn: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (fn()) return;
    await Promise.resolve();
  }
  throw new Error('timeout waiting for condition');
}

function fakeApi(over: Partial<LedgerApi> = {}): LedgerApi & { calls: string[] } {
  const calls: string[] = [];
  const months = [monthRow('2024-01'), monthRow('2024-10')];
  const cats = [category('coffee'), category('snacks', { active: false }), category('rent', { group: 'Living' })];
  const byMonth: Record<string, { cards: CardJson[]; lines: LedgerLineJson[] }> = {
    '2024-01': { cards: [txCard('tx-jan', '2024-01-02', 'Jan Cafe')], lines: [line('tx-jan', '2024-01')] },
    '2024-10': { cards: [txCard('tx-cafe', '2024-10-12', 'Cafe Example')], lines: [line('tx-cafe', '2024-10')] }
  };
  const api: LedgerApi & { calls: string[] } = {
    calls,
    async listMonths() {
      calls.push('listMonths');
      return { months: months.map((row) => ({ ...row })) };
    },
    async listCategories() {
      calls.push('listCategories');
      return { categories: cats.map((row) => ({ ...row })) };
    },
    async getQueue(ym) {
      calls.push(`getQueue:${ym}`);
      const row = byMonth[ym] ?? { cards: [], lines: [] };
      return { cards: row.cards.map((card) => ({ ...card })) };
    },
    async getLedger(ym) {
      calls.push(`getLedger:${ym}`);
      const row = byMonth[ym] ?? { cards: [], lines: [] };
      return { lines: row.lines.map((item) => ({ ...item })) };
    },
    async listBills() {
      calls.push('listBills');
      return emptyBills();
    },
    async postDecision(body) {
      calls.push(`postDecision:${body.tx_id}`);
      return { decision: decision(body.tx_id, 1) };
    },
    async undoDecision(txId, expectedRev) {
      calls.push(`undoDecision:${txId}:${expectedRev}`);
      return { ok: true as const };
    },
    async addManualEntry(body) {
      calls.push(`addManualEntry:${body.booked_on}`);
      const ym = body.booked_on.slice(0, 7);
      if (!months.some((row) => row.ym === ym)) months.push(monthRow(ym));
      const id = `tx-manual-${body.booked_on}`;
      byMonth[ym] = {
        cards: [txCard(id, body.booked_on, body.item ?? 'Manual')],
        lines: [line(id, ym)]
      };
      return { transaction: txJson(id, body.booked_on) };
    },
    async postPayback(body) {
      calls.push(`postPayback:${body.repayment_tx_id}:${body.outflow_tx_id}`);
      return {
        link: {
          id: 'link-1',
          repayment_tx_id: body.repayment_tx_id,
          outflow_tx_id: body.outflow_tx_id,
          outflow_part: body.outflow_part ?? 0,
          amount_cents: body.amount_cents ?? 100
        } satisfies PaybackLinkJson
      };
    },
    async deletePayback(id) {
      calls.push(`deletePayback:${id}`);
      return { ok: true as const };
    },
    async convertToGift(body) {
      calls.push(`gift:${body.tx_id}`);
      return { decision: { ...decision(body.tx_id, body.expected_rev + 1), verdict: { type: 'category', category: 'Gifts/Donations/Gift' } } };
    },
    async unlinkSelfTransfer(txId) {
      calls.push(`unlinkSelfTransfer:${txId}`);
      return { ok: true as const };
    },
    async ackFlag(body) {
      calls.push(`ackFlag:${body.bill_id}`);
      return { ack: { month: body.month, bill_id: body.bill_id, kind: body.kind, decided_at: '2024-10-20T08:00:00.000Z' } };
    },
    async createCategory(body) {
      calls.push(`createCategory:${body.group}/${body.leaf}`);
      const created = category(`${body.group}/${body.leaf}`, { group: body.group, leaf: body.leaf, user_created: true });
      cats.push(created);
      return { category: created };
    },
    ...over
  };
  return api;
}

const decisionBody: DecisionBody = {
  tx_id: 'tx-cafe',
  expected_rev: 0,
  verdict: { type: 'category', category: 'coffee' },
  remember: true
};

test('load prefers URL month over saved and newest', async () => {
  const api = fakeApi();
  const storage = memoryStorage({ reviewMonth: '2024-01' });
  const ledger = createLedger({ api, storage, urlMonth: '2024-10', nowYm: () => '2026-12' });
  await ledger.load();
  assert.equal(ledger.get().month, '2024-10');
  assert.deepEqual(txIds(ledger.get().cards), ['tx-cafe']);
  assert.equal(storage.getItem('reviewMonth'), '2024-10');
  assert.deepEqual(
    ledger.get().categories.map((row) => row.id),
    ['coffee', 'rent']
  );
});

test('load prefers saved month when URL is missing', async () => {
  const api = fakeApi();
  const storage = memoryStorage({ reviewMonth: '2024-01' });
  const ledger = createLedger({ api, storage, urlMonth: null, nowYm: () => '2026-12' });
  await ledger.load();
  assert.equal(ledger.get().month, '2024-01');
  assert.deepEqual(txIds(ledger.get().cards), ['tx-jan']);
});

test('load uses newest month when URL and saved are missing', async () => {
  const api = fakeApi();
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  await ledger.load();
  assert.equal(ledger.get().month, '2024-10');
});

test('load falls back to nowYm when there are no months', async () => {
  const api = fakeApi({
    async listMonths() {
      return { months: [] };
    },
    async getQueue(ym) {
      return { cards: [txCard('tx-now', `${ym}-01`, 'Now')] };
    },
    async getLedger(ym) {
      return { lines: [line('tx-now', ym)] };
    }
  });
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  await ledger.load();
  assert.equal(ledger.get().month, '2026-12');
  assert.equal(storage.getItem('reviewMonth'), '2026-12');
});

test('load ignores a URL or saved month that is not in the list', async () => {
  const api = fakeApi();
  const storage = memoryStorage({ reviewMonth: '2024-09' });
  const ledger = createLedger({ api, storage, urlMonth: '2023-12', nowYm: () => '2026-12' });
  await ledger.load();
  assert.equal(ledger.get().month, '2024-10');
});

test('manual entry into the same month reloads cards and ledger', async () => {
  const api = fakeApi();
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  await ledger.load();
  await ledger.change({
    type: 'manualEntry',
    body: { booked_on: '2024-10-22', amount_cents: 380, item: 'Bakery', source: 'cash' }
  });
  const s = ledger.get();
  assert.equal(s.month, '2024-10');
  assert.deepEqual(txIds(s.cards), ['tx-manual-2024-10-22']);
  assert.equal(s.ledgerLines[0]?.tx_id, 'tx-manual-2024-10-22');
  assert.equal(s.busy, false);
});

test('manual entry into a different new month updates the list and selects it', async () => {
  const api = fakeApi();
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  await ledger.load();
  assert.deepEqual(
    ledger.get().months.map((row) => row.ym),
    ['2024-01', '2024-10']
  );
  await ledger.change({
    type: 'manualEntry',
    body: { booked_on: '2024-11-03', amount_cents: 200, item: 'Kiosk', source: 'twint' }
  });
  const s = ledger.get();
  assert.deepEqual(
    s.months.map((row) => row.ym),
    ['2024-01', '2024-10', '2024-11']
  );
  assert.equal(s.month, '2024-11');
  assert.equal(storage.getItem('reviewMonth'), '2024-11');
  assert.deepEqual(txIds(s.cards), ['tx-manual-2024-11-03']);
  assert.equal(s.ledgerLines[0]?.month, '2024-11');
});

test('out-of-order month responses keep the later selection', async () => {
  const queue: Array<{ ym: string; pending: Deferred<{ cards: CardJson[] }> }> = [];
  const ledgers: Array<{ ym: string; pending: Deferred<{ lines: LedgerLineJson[] }> }> = [];
  const api = fakeApi({
    getQueue(ym) {
      const pending = deferred<{ cards: CardJson[] }>();
      queue.push({ ym, pending });
      return pending.promise;
    },
    getLedger(ym) {
      const pending = deferred<{ lines: LedgerLineJson[] }>();
      ledgers.push({ ym, pending });
      return pending.promise;
    }
  });
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  const loading = ledger.load();
  await waitUntil(() => queue.some((row) => row.ym === '2024-10') && ledgers.some((row) => row.ym === '2024-10'));
  queue.find((row) => row.ym === '2024-10')!.pending.resolve({
    cards: [txCard('tx-cafe', '2024-10-12', 'Cafe Example')]
  });
  ledgers.find((row) => row.ym === '2024-10')!.pending.resolve({ lines: [line('tx-cafe', '2024-10')] });
  await loading;

  const first = ledger.selectMonth('2024-01');
  await waitUntil(
    () =>
      queue.filter((row) => row.ym === '2024-01').length === 1 &&
      ledgers.filter((row) => row.ym === '2024-01').length === 1
  );
  const second = ledger.selectMonth('2024-10');
  await waitUntil(
    () =>
      queue.filter((row) => row.ym === '2024-10').length === 2 &&
      ledgers.filter((row) => row.ym === '2024-10').length === 2
  );

  const oct = queue.filter((row) => row.ym === '2024-10')[1]!;
  const octLines = ledgers.filter((row) => row.ym === '2024-10')[1]!;
  oct.pending.resolve({ cards: [txCard('tx-oct-late', '2024-10-15', 'Late Oct')] });
  octLines.pending.resolve({ lines: [line('tx-oct-late', '2024-10')] });
  await second;

  const jan = queue.find((row) => row.ym === '2024-01')!;
  const janLines = ledgers.find((row) => row.ym === '2024-01')!;
  jan.pending.resolve({ cards: [txCard('tx-jan-stale', '2024-01-02', 'Stale Jan')] });
  janLines.pending.resolve({ lines: [line('tx-jan-stale', '2024-01')] });
  await first;

  const s = ledger.get();
  assert.equal(s.month, '2024-10');
  assert.deepEqual(txIds(s.cards), ['tx-oct-late']);
  assert.equal(s.ledgerLines[0]?.tx_id, 'tx-oct-late');
});

test('failed write leaves snapshot data unchanged and resets busy', async () => {
  const api = fakeApi({
    async postDecision() {
      throw new Error('conflict');
    }
  });
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  await ledger.load();
  const before = structuredClone(ledger.get());
  await assert.rejects(() => ledger.change({ type: 'decision', body: decisionBody }), /conflict/);
  const after = ledger.get();
  assert.equal(after.busy, false);
  assert.equal(after.month, before.month);
  assert.deepEqual(after.cards, before.cards);
  assert.deepEqual(after.ledgerLines, before.ledgerLines);
  assert.deepEqual(after.undo, before.undo);
  assert.deepEqual(after.categories, before.categories);
});

test('decision sets undo and undo reverts it', async () => {
  const api = fakeApi();
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  await ledger.load();
  await ledger.change({ type: 'decision', body: decisionBody });
  assert.deepEqual(ledger.get().undo, { txId: 'tx-cafe', expectedRev: 1 });
  assert.equal(ledger.get().busy, false);
  await ledger.change({ type: 'undo' });
  assert.equal(ledger.get().undo, null);
  assert.ok(api.calls.includes('undoDecision:tx-cafe:1'));
});

test('unlink-transfer preserves existing undo', async () => {
  const api = fakeApi();
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  await ledger.load();
  await ledger.change({ type: 'decision', body: decisionBody });
  const undo = ledger.get().undo;
  assert.ok(undo);
  await ledger.change({ type: 'unlinkTransfer', txId: 'tx-cafe' });
  assert.deepEqual(ledger.get().undo, undo);
  assert.ok(api.calls.includes('unlinkSelfTransfer:tx-cafe'));
});

test('link payback and ack flag clear undo', async () => {
  const api = fakeApi();
  const storage = memoryStorage();
  const ledger = createLedger({ api, storage, nowYm: () => '2026-12' });
  await ledger.load();
  await ledger.change({ type: 'decision', body: decisionBody });
  await ledger.change({
    type: 'linkPayback',
    body: { repayment_tx_id: 'tx-in', outflow_tx_id: 'tx-cafe' }
  });
  assert.equal(ledger.get().undo, null);
  await ledger.change({ type: 'decision', body: decisionBody });
  await ledger.change({
    type: 'ackFlag',
    body: { month: '2024-10', bill_id: 'example-rent', kind: 'missing' }
  });
  assert.equal(ledger.get().undo, null);
});

test('subscribe notifies on load and unsubscribing stops further calls', async () => {
  const api = fakeApi();
  const ledger = createLedger({ api, storage: memoryStorage(), nowYm: () => '2026-12' });
  const seen: string[] = [];
  const stop = ledger.subscribe((s) => seen.push(s.month));
  await ledger.load();
  assert.ok(seen.includes('2024-10'));
  const n = seen.length;
  stop();
  await ledger.selectMonth('2024-01');
  assert.equal(seen.length, n);
});

test('stale bills responses are discarded', async () => {
  const pending: Deferred<BillsPayload>[] = [];
  const api = fakeApi({
    listBills() {
      const next = deferred<BillsPayload>();
      pending.push(next);
      return next.promise;
    }
  });
  const ledger = createLedger({ api, storage: memoryStorage(), nowYm: () => '2026-12' });
  await ledger.load();
  await waitUntil(() => pending.length === 1);
  const refreshA = ledger.refresh('bills');
  const refreshB = ledger.refresh('bills');
  await waitUntil(() => pending.length === 3);
  pending[2]!.resolve(emptyBills('new'));
  await refreshB;
  pending[1]!.resolve(emptyBills('stale'));
  await refreshA;
  pending[0]!.resolve(emptyBills('oldest'));
  await Promise.resolve();
  assert.equal(ledger.get().bills?.as_of, 'new');
});
