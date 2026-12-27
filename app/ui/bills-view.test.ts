import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BillJson, BillsPayload, Category, FlagCardJson } from './api.js';
import type { Ledger, LedgerSnapshot } from './ledger-state.js';

type Handler = (event?: { preventDefault(): void; stopPropagation(): void; target?: MiniEl }) => void;

class MiniClassList {
  constructor(private readonly node: MiniEl) {}
  contains(name: string): boolean {
    return this.node.className.split(/\s+/).includes(name);
  }
  add(...names: string[]): void {
    const set = new Set(this.node.className.split(/\s+/).filter(Boolean));
    for (const name of names) set.add(name);
    this.node.className = [...set].join(' ');
  }
  remove(...names: string[]): void {
    const drop = new Set(names);
    this.node.className = this.node.className
      .split(/\s+/)
      .filter((name) => name && !drop.has(name))
      .join(' ');
  }
}

class MiniEl {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  open = false;
  parentNode: MiniEl | null = null;
  childNodes: Array<MiniEl | MiniText> = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, Handler[]>();
  type = '';
  value = '';
  placeholder = '';
  min = '';
  max = '';
  rows = 0;
  inputMode = '';
  disabled = false;
  style: CSSStyleDeclaration;
  classList: MiniClassList;
  private ownText = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new MiniClassList(this);
    const props = new Map<string, string>();
    this.style = {
      setProperty(name: string, value: string) {
        props.set(name, value);
      },
      removeProperty(name: string) {
        props.delete(name);
      },
      getPropertyValue(name: string) {
        return props.get(name) ?? '';
      }
    } as CSSStyleDeclaration;
  }

  get children(): MiniEl[] {
    return this.childNodes.filter((node): node is MiniEl => node instanceof MiniEl);
  }

  get textContent(): string {
    if (this.childNodes.length === 0) return this.ownText;
    return this.childNodes.map((node) => node.textContent).join('');
  }

  set textContent(value: string) {
    this.childNodes = [];
    this.ownText = value;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild<T extends MiniEl | MiniText>(node: T): T {
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }

  append(...nodes: Array<MiniEl | MiniText | string>): void {
    for (const node of nodes) this.appendChild(typeof node === 'string' ? new MiniText(node) : node);
  }

  replaceChildren(...nodes: Array<MiniEl | MiniText | string>): void {
    this.childNodes = [];
    this.ownText = '';
    this.append(...nodes);
  }

  addEventListener(type: string, handler: Handler): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  closest(selector: string): MiniEl | null {
    if (selector === 'button' && this.tagName === 'BUTTON') return this;
    return this.parentNode?.closest(selector) ?? null;
  }

  focus(): void {}

  showModal(): void {
    this.open = true;
  }

  close(): void {
    this.open = false;
  }

  querySelector(selector: string): MiniEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MiniEl[] {
    const match = compileSelector(selector);
    const out: MiniEl[] = [];
    const visit = (node: MiniEl): void => {
      if (match(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    for (const child of this.children) visit(child);
    return out;
  }
}

class MiniText {
  parentNode: MiniEl | null = null;
  constructor(public textContent: string) {}
}

function compileSelector(selector: string): (node: MiniEl) => boolean {
  if (selector.startsWith('#')) {
    const id = selector.slice(1);
    return (node) => node.id === id;
  }
  if (selector.startsWith('.')) {
    const className = selector.slice(1);
    return (node) => node.classList.contains(className);
  }
  return (node) => node.tagName === selector.toUpperCase();
}

function installDom(byId: Map<string, MiniEl>): void {
  const createElement = (tag: string): MiniEl => new MiniEl(tag);
  const g = globalThis as unknown as {
    HTMLElement: typeof MiniEl;
    HTMLButtonElement: typeof MiniEl;
    HTMLInputElement: typeof MiniEl;
    HTMLTextAreaElement: typeof MiniEl;
    HTMLDialogElement: typeof MiniEl;
    document: {
      createElement: (tag: string) => MiniEl;
      createElementNS: (ns: string, tag: string) => MiniEl;
      createTextNode: (text: string) => MiniText;
      getElementById: (id: string) => MiniEl | null;
    };
    window: {
      matchMedia: (query: string) => { matches: boolean };
      addEventListener: () => void;
    };
    getComputedStyle: () => { overflowY: string; getPropertyValue: (name: string) => string };
  };
  g.HTMLElement = MiniEl;
  g.HTMLButtonElement = MiniEl;
  g.HTMLInputElement = MiniEl;
  g.HTMLTextAreaElement = MiniEl;
  g.HTMLDialogElement = MiniEl;
  g.document = {
    createElement,
    createElementNS: (_ns: string, tag: string) => createElement(tag),
    createTextNode: (text: string) => new MiniText(text),
    getElementById: (id: string) => byId.get(id) ?? null
  };
  g.window = {
    matchMedia: () => ({ matches: true }),
    addEventListener: () => {}
  };
  g.getComputedStyle = () => ({
    overflowY: 'visible',
    getPropertyValue: () => ''
  });
}

const cats: Category[] = [
  { id: 'Home/Rent', group: 'Home', leaf: 'Rent', tier: 'need', active: true, sheet_column: null }
];

function bill(over: Partial<BillJson> & Pick<BillJson, 'bill_id' | 'label'>): BillJson {
  return {
    version: 1,
    effective_from: '2026-01',
    amount_cents: 1500,
    charge_cents: 1500,
    paid_back_cents: 0,
    net_cents: 1500,
    category: 'Home/Rent',
    period_months: 1,
    renewal_month: null,
    next_renewal: null,
    group: 'apps',
    merchant_patterns: [],
    cover_any_amount: false,
    share_of: null,
    shared: false,
    cancelled_on: null,
    ends_on: null,
    ended: false,
    status: { kind: 'active', label: 'Active', chip: 'Active' },
    ...over
  };
}

function payload(rows: BillJson[]): BillsPayload {
  const apps = rows.filter((row) => row.group === 'apps').reduce((sum, row) => sum + row.amount_cents, 0);
  return {
    as_of: '2026-09-01',
    totals: { bills_cents: 0, apps_cents: apps, commitments_cents: 0, total_cents: 90000 },
    bills: rows
  };
}

function emptySnapshot(over: Partial<LedgerSnapshot> = {}): LedgerSnapshot {
  return {
    month: '',
    months: [],
    categories: [],
    cards: [],
    ledgerLines: [],
    bills: null,
    undo: null,
    busy: false,
    ...over
  };
}

function fakeLedger(initial?: Partial<LedgerSnapshot>): Ledger & { set(next: Partial<LedgerSnapshot>): void } {
  let snapshot = emptySnapshot(initial);
  const listeners = new Set<(s: LedgerSnapshot) => void>();
  return {
    get: () => snapshot,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async load() {},
    async selectMonth() {},
    async refresh() {},
    async change() {},
    set(next) {
      snapshot = { ...snapshot, ...next };
      for (const fn of listeners) fn(snapshot);
    }
  };
}

function billDialog(): MiniEl {
  const dialog = new MiniEl('dialog');
  const title = new MiniEl('h2');
  title.id = 'bill-title';
  const body = new MiniEl('div');
  body.id = 'bill-body';
  const actions = new MiniEl('div');
  actions.id = 'bill-actions';
  dialog.append(title, body, actions);
  return dialog;
}

async function loadView() {
  const { mountBills } = await import('./bills-view.js');
  return mountBills;
}

test('show with no bills renders the empty state', async () => {
  const byId = new Map<string, MiniEl>();
  installDom(byId);
  const mountBills = await loadView();
  const root = new MiniEl('div');
  const dialog = billDialog();
  const add = new MiniEl('button');
  const page = mountBills({
    root: root as unknown as HTMLElement,
    dialog: dialog as unknown as HTMLDialogElement,
    addButton: add as unknown as HTMLButtonElement,
    ledger: fakeLedger(),
    picker: { open() {} },
    createBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    createBillVersion: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    cancelBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    undoCancelBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    endBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    updateBillFromMonth: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    showMessage() {},
    setBusy() {}
  });
  page.show();
  assert.match(root.textContent, /No bills yet/);
});

test('show renders totals and rows; ledger bills change re-renders', async () => {
  const byId = new Map<string, MiniEl>();
  installDom(byId);
  const mountBills = await loadView();
  const root = new MiniEl('div');
  const dialog = billDialog();
  const add = new MiniEl('button');
  const ledger = fakeLedger({
    categories: cats,
    bills: payload([bill({ bill_id: 'netflix', label: 'Example Streaming', group: 'apps' })])
  });
  const page = mountBills({
    root: root as unknown as HTMLElement,
    dialog: dialog as unknown as HTMLDialogElement,
    addButton: add as unknown as HTMLButtonElement,
    ledger,
    picker: { open() {} },
    createBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    createBillVersion: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    cancelBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    undoCancelBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    endBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    updateBillFromMonth: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    showMessage() {},
    setBusy() {}
  });
  page.show();
  assert.match(root.textContent, /Example Streaming/);
  assert.match(root.textContent, /Total/);
  assert.match(root.textContent, /Apps/);
  ledger.set({
    categories: cats,
    bills: payload([
      bill({ bill_id: 'netflix', label: 'Example Streaming', group: 'apps' }),
      bill({ bill_id: 'gym', label: 'Example Gym', group: 'apps' })
    ])
  });
  assert.match(root.textContent, /Example Gym/);
});

test('showError only writes into an open bill sheet', async () => {
  const byId = new Map<string, MiniEl>();
  installDom(byId);
  const mountBills = await loadView();
  const root = new MiniEl('div');
  const dialog = billDialog();
  const add = new MiniEl('button');
  const err = new MiniEl('div');
  err.id = 'bill-error';
  err.hidden = true;
  byId.set('bill-error', err);
  const page = mountBills({
    root: root as unknown as HTMLElement,
    dialog: dialog as unknown as HTMLDialogElement,
    addButton: add as unknown as HTMLButtonElement,
    ledger: fakeLedger(),
    picker: { open() {} },
    createBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    createBillVersion: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    cancelBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    undoCancelBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    endBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    updateBillFromMonth: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    showMessage() {},
    setBusy() {}
  });
  assert.equal(page.showError('nope'), false);
  dialog.open = true;
  assert.equal(page.showError('Label and category are required.'), true);
  assert.equal(err.hidden, false);
  assert.equal(err.textContent, 'Label and category are required.');
});

test('updateFromFlag posts the matched amount', async () => {
  const byId = new Map<string, MiniEl>();
  installDom(byId);
  const mountBills = await loadView();
  const calls: Array<{ id: string; month: string; cents: number }> = [];
  const page = mountBills({
    root: new MiniEl('div') as unknown as HTMLElement,
    dialog: billDialog() as unknown as HTMLDialogElement,
    addButton: new MiniEl('button') as unknown as HTMLButtonElement,
    ledger: fakeLedger(),
    picker: { open() {} },
    createBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    createBillVersion: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    cancelBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    undoCancelBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    endBill: async () => ({ bill: bill({ bill_id: 'x', label: 'x' }) }),
    updateBillFromMonth: async (id, body) => {
      calls.push({ id, month: body.month, cents: body.charge_cents });
      return { bill: bill({ bill_id: id, label: 'x' }) };
    },
    showMessage() {},
    setBusy() {}
  });
  const card: FlagCardJson = {
    kind: 'fixed_flag',
    month: '2026-09',
    bill_id: 'rent',
    flag_kind: 'fixed_changed',
    matched_amount_cents: 151000,
    ack: null
  };
  await page.updateFromFlag(card);
  assert.deepEqual(calls, [{ id: 'rent', month: '2026-09', cents: 151000 }]);
});
