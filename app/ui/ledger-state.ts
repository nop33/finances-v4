import type {
  BillsPayload,
  CardJson,
  Category,
  DecisionBody,
  DecisionJson,
  FlagCardJson,
  LedgerLineJson,
  MonthRow,
  PaybackLinkJson,
  QueueMode,
  TxJson
} from './api.js';

export type LedgerUndo = { txId: string; expectedRev: number };

export type LedgerSnapshot = {
  month: string;
  months: MonthRow[];
  categories: Category[];
  cards: CardJson[];
  ledgerLines: LedgerLineJson[];
  bills: BillsPayload | null;
  undo: LedgerUndo | null;
  busy: boolean;
};

export type LedgerApi = {
  listMonths: () => Promise<{ months: MonthRow[] }>;
  listCategories: () => Promise<{ categories: Category[] }>;
  getQueue: (ym: string, mode: QueueMode) => Promise<{ cards: CardJson[] }>;
  getLedger: (ym: string) => Promise<{ lines: LedgerLineJson[] }>;
  listBills: () => Promise<BillsPayload>;
  postDecision: (body: DecisionBody) => Promise<{ decision: DecisionJson }>;
  undoDecision: (txId: string, expectedRev: number) => Promise<{ ok: true }>;
  addManualEntry: (body: {
    booked_on: string;
    amount_cents: number;
    merchant_raw?: string;
    item?: string;
    source?: string;
    account?: string;
    description?: string;
    currency?: string;
    kind_hint?: string;
    category?: string;
    note?: string;
  }) => Promise<{ transaction: TxJson }>;
  postPayback: (body: {
    repayment_tx_id: string;
    outflow_tx_id: string;
    outflow_part?: number;
    amount_cents?: number;
  }) => Promise<{ link: PaybackLinkJson }>;
  deletePayback: (id: string) => Promise<{ ok: true }>;
  convertToGift: (body: {
    tx_id: string;
    expected_rev: number;
    part?: number;
  }) => Promise<{ decision: DecisionJson }>;
  unlinkSelfTransfer: (txId: string) => Promise<{ ok: true }>;
  ackFlag: (body: {
    month: string;
    bill_id: string;
    kind: 'missing' | 'fixed_changed';
  }) => Promise<{ ack: FlagCardJson['ack'] }>;
  createCategory: (body: { group: string; leaf: string }) => Promise<{ category: Category }>;
};

export type LedgerChange =
  | { type: 'decision'; body: DecisionBody }
  | { type: 'manualEntry'; body: Parameters<LedgerApi['addManualEntry']>[0] }
  | { type: 'undo' }
  | { type: 'linkPayback'; body: Parameters<LedgerApi['postPayback']>[0] }
  | { type: 'unlinkPayback'; ids: string[] }
  | { type: 'gift'; body: Parameters<LedgerApi['convertToGift']>[0] }
  | { type: 'unlinkTransfer'; txId: string }
  | { type: 'ackFlag'; body: Parameters<LedgerApi['ackFlag']>[0] }
  | { type: 'createCategory'; body: { group: string; leaf: string } };

export type Ledger = {
  get(): LedgerSnapshot;
  subscribe(fn: (s: LedgerSnapshot) => void): () => void;
  load(): Promise<void>;
  selectMonth(ym: string): Promise<void>;
  refresh(scope?: 'month' | 'bills'): Promise<void>;
  change(change: LedgerChange): Promise<void>;
};

function defaultNowYm(): string {
  return new Date().toISOString().slice(0, 7);
}

function resolveMonth(
  months: ReadonlyArray<{ ym: string }>,
  target: string,
  fallbackYm: string
): string {
  if (months.some((row) => row.ym === target)) return target;
  return months.at(-1)?.ym ?? fallbackYm;
}

function undoFromDecision(decision: DecisionJson): LedgerUndo {
  return { txId: decision.tx_id, expectedRev: decision.rev };
}

export function createLedger(deps: {
  api: LedgerApi;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  urlMonth?: string | null;
  nowYm?: () => string;
}): Ledger {
  const { api, storage } = deps;
  const nowYm = deps.nowYm ?? defaultNowYm;

  let month = '';
  let months: MonthRow[] = [];
  let categories: Category[] = [];
  let cards: CardJson[] = [];
  let ledgerLines: LedgerLineJson[] = [];
  let bills: BillsPayload | null = null;
  let undo: LedgerUndo | null = null;
  let busy = false;
  let monthSeq = 0;
  let billsSeq = 0;
  const listeners = new Set<(s: LedgerSnapshot) => void>();

  function snapshot(): LedgerSnapshot {
    return { month, months, categories, cards, ledgerLines, bills, undo, busy };
  }

  function emit(): void {
    const s = snapshot();
    for (const fn of listeners) fn(s);
  }

  function persistMonth(ym: string): void {
    if (!ym) return;
    storage.setItem('reviewMonth', ym);
  }

  async function loadMonth(ym: string): Promise<void> {
    const seq = ++monthSeq;
    if (!ym) {
      if (seq !== monthSeq) return;
      cards = [];
      ledgerLines = [];
      emit();
      return;
    }
    persistMonth(ym);
    const [queue, ledger] = await Promise.all([api.getQueue(ym, 'full'), api.getLedger(ym)]);
    if (seq !== monthSeq) return;
    cards = queue.cards;
    ledgerLines = ledger.lines;
    emit();
  }

  async function loadBills(): Promise<void> {
    const seq = ++billsSeq;
    const payload = await api.listBills();
    if (seq !== billsSeq) return;
    bills = payload;
    emit();
  }

  function setMonth(ym: string, clearUndo: boolean): void {
    month = ym;
    if (clearUndo) undo = null;
    persistMonth(ym);
  }

  async function load(): Promise<void> {
    const [monthBody, catBody] = await Promise.all([api.listMonths(), api.listCategories()]);
    months = monthBody.months;
    categories = catBody.categories.filter((row) => row.active);
    const saved = storage.getItem('reviewMonth') ?? '';
    const fromUrl = deps.urlMonth ?? '';
    month = resolveMonth(months, fromUrl || saved, nowYm());
    emit();
    await loadMonth(month);
    void loadBills();
  }

  async function selectMonth(ym: string): Promise<void> {
    setMonth(ym, true);
    emit();
    await loadMonth(ym);
  }

  async function refresh(scope?: 'month' | 'bills'): Promise<void> {
    if (scope === 'bills') {
      await loadBills();
      return;
    }
    await loadMonth(month);
  }

  async function applyChange(change: LedgerChange): Promise<void> {
    switch (change.type) {
      case 'decision': {
        const result = await api.postDecision(change.body);
        undo = undoFromDecision(result.decision);
        await loadMonth(month);
        return;
      }
      case 'manualEntry': {
        await api.addManualEntry(change.body);
        const monthBody = await api.listMonths();
        months = monthBody.months;
        const next = resolveMonth(months, change.body.booked_on.slice(0, 7), nowYm());
        setMonth(next, false);
        emit();
        await loadMonth(next);
        return;
      }
      case 'undo': {
        if (!undo) return;
        await api.undoDecision(undo.txId, undo.expectedRev);
        undo = null;
        await loadMonth(month);
        return;
      }
      case 'linkPayback': {
        await api.postPayback(change.body);
        undo = null;
        await loadMonth(month);
        return;
      }
      case 'unlinkPayback': {
        for (const id of change.ids) await api.deletePayback(id);
        undo = null;
        await loadMonth(month);
        return;
      }
      case 'gift': {
        const result = await api.convertToGift(change.body);
        undo = undoFromDecision(result.decision);
        await loadMonth(month);
        return;
      }
      case 'unlinkTransfer': {
        await api.unlinkSelfTransfer(change.txId);
        await loadMonth(month);
        return;
      }
      case 'ackFlag': {
        await api.ackFlag(change.body);
        undo = null;
        await loadMonth(month);
        return;
      }
      case 'createCategory': {
        const result = await api.createCategory(change.body);
        if (!categories.some((row) => row.id === result.category.id)) {
          categories = [...categories, result.category];
        }
        emit();
        return;
      }
    }
  }

  async function change(next: LedgerChange): Promise<void> {
    busy = true;
    emit();
    try {
      await applyChange(next);
      busy = false;
      emit();
    } catch (err) {
      busy = false;
      emit();
      throw err;
    }
  }

  return {
    get: snapshot,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    load,
    selectMonth,
    refresh,
    change
  };
}
