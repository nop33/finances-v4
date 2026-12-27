import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Category, MonthRow, ReportJson } from './api.js';
import type { Ledger, LedgerSnapshot } from './ledger-state.js';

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
  toggle(name: string, force?: boolean): boolean {
    const on = force ?? !this.contains(name);
    if (on) this.add(name);
    else this.remove(name);
    return on;
  }
}

type Handler = () => void;

class MiniEl {
  tagName: string;
  className = '';
  hidden = false;
  parentNode: MiniEl | null = null;
  childNodes: Array<MiniEl | MiniText> = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, Handler[]>();
  dataset: Record<string, string> = {};
  scrollLeft = 0;
  scrollWidth = 120;
  offsetLeft = 0;
  offsetWidth = 0;
  isConnected = true;
  type = '';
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

  get innerHTML(): string {
    return this.textContent;
  }

  set innerHTML(value: string) {
    this.textContent = value;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild<T extends MiniEl | MiniText>(node: T): T {
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }

  prepend(...nodes: Array<MiniEl | MiniText | string>): void {
    const ready = nodes.map((node) => asNode(node));
    for (const node of ready) node.parentNode = this;
    this.childNodes.unshift(...ready);
  }

  append(...nodes: Array<MiniEl | MiniText | string>): void {
    for (const node of nodes) this.appendChild(asNode(node));
  }

  replaceChildren(...nodes: Array<MiniEl | MiniText | string>): void {
    this.childNodes = [];
    this.ownText = '';
    this.append(...nodes);
  }

  replaceWith(node: MiniEl): void {
    const parent = this.parentNode;
    if (!parent) return;
    const index = parent.childNodes.indexOf(this);
    if (index < 0) return;
    node.parentNode = parent;
    parent.childNodes.splice(index, 1, node);
  }

  addEventListener(type: string, handler: Handler): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  click(): void {
    for (const handler of this.listeners.get('click') ?? []) handler();
  }

  querySelector(selector: string): MiniEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MiniEl[] {
    const match = compileSelector(selector);
    const out: MiniEl[] = [];
    const visit = (node: MiniEl, scope: boolean): void => {
      if (!scope && match(node)) out.push(node);
      for (const child of node.children) visit(child, false);
    };
    if (selector.startsWith(':scope > ')) {
      const childMatch = compileSelector(selector.slice(':scope > '.length));
      return this.children.filter(childMatch);
    }
    visit(this, true);
    return out;
  }
}

class MiniButton extends MiniEl {
  constructor() {
    super('button');
    this.type = 'button';
  }
}

class MiniText {
  parentNode: MiniEl | null = null;
  constructor(public textContent: string) {}
}

function asNode(node: MiniEl | MiniText | string): MiniEl | MiniText {
  return typeof node === 'string' ? new MiniText(node) : node;
}

function compileSelector(selector: string): (node: MiniEl) => boolean {
  const attr = selector.match(/^(\.[^.\[]+)\[([^=]+)="([^"]*)"\]$/);
  if (attr) {
    const className = attr[1].slice(1);
    const name = attr[2];
    const value = attr[3];
    return (node) => node.classList.contains(className) && node.getAttribute(name) === value;
  }
  if (selector.startsWith('.')) {
    const className = selector.slice(1);
    return (node) => node.classList.contains(className);
  }
  return () => false;
}

function installDom(): void {
  const storage = new Map<string, string>();
  const createElement = (tag: string): MiniEl => (tag === 'button' ? new MiniButton() : new MiniEl(tag));
  const g = globalThis as unknown as {
    HTMLElement: typeof MiniEl;
    HTMLButtonElement: typeof MiniButton;
    document: {
      createElement: (tag: string) => MiniEl;
      createElementNS: (ns: string, tag: string) => MiniEl;
      createTextNode: (text: string) => MiniText;
    };
    localStorage: Storage;
    requestAnimationFrame: (cb: FrameRequestCallback) => number;
    window: {
      matchMedia: (query: string) => { matches: boolean };
      addEventListener: () => void;
    };
  };
  g.HTMLElement = MiniEl;
  g.HTMLButtonElement = MiniButton;
  g.document = {
    createElement,
    createElementNS: (_ns: string, tag: string) => createElement(tag),
    createTextNode: (text: string) => new MiniText(text)
  };
  g.localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => storage.clear(),
    key: () => null,
    get length() {
      return storage.size;
    }
  } as Storage;
  g.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  };
  g.window = {
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {}
  };
}

const cats: Category[] = [
  { id: 'Food/Groceries', group: 'Food', leaf: 'Groceries', tier: 'need', active: true, sheet_column: null },
  { id: 'Home/Rent', group: 'Home', leaf: 'Rent', tier: 'need', active: true, sheet_column: null }
];

function monthRow(
  ym: string,
  state: MonthRow['state'] = 'open',
  kind: MonthRow['kind'] = null
): MonthRow {
  return { ym, state, kind, decided: 1, total: 1, needs_attention: 0 };
}

function reportMonth(ym: string, categories: Record<string, number>, income = 0): ReportJson['months'][number] {
  const total = Object.values(categories).reduce((sum, value) => sum + value, 0);
  return { ym, origin: 'transactions', total_cents: total, categories, income_cents: income, income: {} };
}

const sampleReport: ReportJson = {
  from: '2026-08',
  to: '2026-09',
  months: [
    reportMonth('2026-08', { 'Food/Groceries': 40000, 'Home/Rent': 150000 }, 600000),
    reportMonth('2026-09', { 'Food/Groceries': 50000, 'Home/Rent': 150000 }, 600000)
  ]
};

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

function fakeLedger(initial?: Partial<LedgerSnapshot>): Pick<Ledger, 'get' | 'subscribe'> & {
  set(next: Partial<LedgerSnapshot>): void;
} {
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
    set(next) {
      snapshot = { ...snapshot, ...next };
      for (const fn of listeners) fn(snapshot);
    }
  };
}

async function loadView() {
  installDom();
  const { mountTrends } = await import('./trends-view.js');
  return mountTrends;
}

test('show with no months renders the empty state and does not fetch', async () => {
  const mountTrends = await loadView();
  const calls: string[] = [];
  const root = new MiniEl('div') as unknown as HTMLElement;
  const ledger = fakeLedger();
  const page = mountTrends(root, {
    ledger,
    getReport: async (from, to) => {
      calls.push(`${from}|${to}`);
      return sampleReport;
    }
  });
  page.show();
  assert.match(root.textContent ?? '', /No months yet/);
  assert.deepEqual(calls, []);
});

test('show fetches the report and renders averages; hide plus ledger change drops the cache', async () => {
  const mountTrends = await loadView();
  const calls: string[] = [];
  const root = new MiniEl('div') as unknown as HTMLElement;
  const ledger = fakeLedger({
    months: [monthRow('2026-08', 'closed'), monthRow('2026-09')],
    categories: cats
  });
  const page = mountTrends(root, {
    ledger,
    getReport: async (from, to) => {
      calls.push(`${from}|${to}`);
      return sampleReport;
    }
  });
  page.show();
  assert.match(root.textContent ?? '', /Loading trends/);
  await Promise.resolve();
  assert.match(root.textContent ?? '', /Average per month/);
  assert.doesNotMatch(root.textContent ?? '', /Latest month still open/);
  assert.match(root.textContent ?? '', /Total costs/);
  assert.deepEqual(calls, ['2026-08|2026-08']);

  ledger.set({ busy: true });
  assert.deepEqual(calls, ['2026-08|2026-08']);

  page.hide();
  ledger.set({
    months: [monthRow('2026-08', 'closed'), monthRow('2026-09')],
    categories: cats,
    cards: [],
    ledgerLines: []
  });
  assert.deepEqual(calls, ['2026-08|2026-08']);
  page.show();
  assert.match(root.textContent ?? '', /Loading trends/);
  await Promise.resolve();
  assert.deepEqual(calls, ['2026-08|2026-08', '2026-08|2026-08']);
  assert.match(root.textContent ?? '', /Average per month/);
});

test('visible ledger changes keep the chart on screen and refetch', async () => {
  const mountTrends = await loadView();
  const root = new MiniEl('div') as unknown as HTMLElement;
  const ledger = fakeLedger({
    months: [monthRow('2026-08', 'closed'), monthRow('2026-09')],
    categories: cats
  });
  const pending: Array<(report: ReportJson) => void> = [];
  const page = mountTrends(root, {
    ledger,
    getReport: () =>
      new Promise((resolve) => {
        pending.push(resolve);
      })
  });
  page.show();
  assert.equal(pending.length, 1);
  pending[0]!(sampleReport);
  await Promise.resolve();
  assert.match(root.textContent ?? '', /Total costs/);
  assert.doesNotMatch(root.textContent ?? '', /Loading trends/);

  ledger.set({
    months: [monthRow('2026-08', 'closed'), monthRow('2026-09')],
    categories: cats,
    cards: [],
    ledgerLines: []
  });
  assert.equal(pending.length, 2);
  assert.match(root.textContent ?? '', /Total costs/);
  assert.doesNotMatch(root.textContent ?? '', /Loading trends/);
  pending[1]!(sampleReport);
  await Promise.resolve();
  assert.match(root.textContent ?? '', /Total costs/);
});

test('monotonic request guard ignores a stale in-flight report', async () => {
  const mountTrends = await loadView();
  const root = new MiniEl('div') as unknown as HTMLElement;
  const ledger = fakeLedger({
    months: [monthRow('2026-08', 'closed'), monthRow('2026-09')],
    categories: cats
  });
  const pending: Array<(report: ReportJson) => void> = [];
  mountTrends(root, {
    ledger,
    getReport: () =>
      new Promise((resolve) => {
        pending.push(resolve);
      })
  }).show();
  assert.equal(pending.length, 1);
  ledger.set({
    months: [monthRow('2026-08', 'closed'), monthRow('2026-09')],
    categories: cats,
    cards: [],
    ledgerLines: []
  });
  assert.equal(pending.length, 2);
  const stale: ReportJson = {
    from: '2026-08',
    to: '2026-09',
    months: [reportMonth('2026-08', { 'Food/Groceries': 1 }), reportMonth('2026-09', { 'Food/Groceries': 1 })]
  };
  pending[0]!(stale);
  await Promise.resolve();
  assert.match(root.textContent ?? '', /Loading trends/);
  assert.doesNotMatch(root.textContent ?? '', /CHF 0\.01/);
  pending[1]!(sampleReport);
  await Promise.resolve();
  assert.match(root.textContent ?? '', /Total costs/);
  assert.doesNotMatch(root.textContent ?? '', /CHF 0\.01/);
});

test('closed months drop open months from the range; all-open history is the fallback', async () => {
  const mountTrends = await loadView();
  const mixedCalls: string[] = [];
  const mixedRoot = new MiniEl('div') as unknown as HTMLElement;
  mountTrends(mixedRoot, {
    ledger: fakeLedger({
      months: [monthRow('2026-07', 'closed'), monthRow('2026-08', 'closed'), monthRow('2026-09')],
      categories: cats
    }),
    getReport: async (from, to) => {
      mixedCalls.push(`${from}|${to}`);
      return sampleReport;
    }
  }).show();
  await Promise.resolve();
  assert.deepEqual(mixedCalls, ['2026-07|2026-08']);
  assert.doesNotMatch(mixedRoot.textContent ?? '', /Latest month still open/);

  const openCalls: string[] = [];
  const openRoot = new MiniEl('div') as unknown as HTMLElement;
  mountTrends(openRoot, {
    ledger: fakeLedger({
      months: [monthRow('2026-08'), monthRow('2026-09')],
      categories: cats
    }),
    getReport: async (from, to) => {
      openCalls.push(`${from}|${to}`);
      return sampleReport;
    }
  }).show();
  await Promise.resolve();
  assert.deepEqual(openCalls, ['2026-08|2026-09']);
  assert.match(openRoot.textContent ?? '', /Latest month still open/);

  const transactionalCalls: string[] = [];
  const transactionalRoot = new MiniEl('div') as unknown as HTMLElement;
  mountTrends(transactionalRoot, {
    ledger: fakeLedger({
      months: [monthRow('2026-08', 'open', 'transactional'), monthRow('2026-09', 'open', 'transactional')],
      categories: cats
    }),
    getReport: async (from, to) => {
      transactionalCalls.push(`${from}|${to}`);
      return sampleReport;
    }
  }).show();
  await Promise.resolve();
  assert.deepEqual(transactionalCalls, ['2026-08|2026-09']);
  assert.match(transactionalRoot.textContent ?? '', /Latest month still open/);
});

test('imported aggregate months stay in Trends even when still marked open', async () => {
  const mountTrends = await loadView();
  const mixedCalls: string[] = [];
  const mixedRoot = new MiniEl('div') as unknown as HTMLElement;
  mountTrends(mixedRoot, {
    ledger: fakeLedger({
      months: [
        monthRow('2026-03', 'open', 'aggregate'),
        monthRow('2026-04', 'open', 'aggregate'),
        monthRow('2026-07', 'closed', 'transactional'),
        monthRow('2026-08', 'closed', 'transactional'),
        monthRow('2026-09', 'open', null)
      ],
      categories: cats
    }),
    getReport: async (from, to) => {
      mixedCalls.push(`${from}|${to}`);
      return sampleReport;
    }
  }).show();
  await Promise.resolve();
  assert.deepEqual(mixedCalls, ['2026-03|2026-08']);
  assert.doesNotMatch(mixedRoot.textContent ?? '', /Latest month still open/);

  const aggregateCalls: string[] = [];
  const aggregateRoot = new MiniEl('div') as unknown as HTMLElement;
  mountTrends(aggregateRoot, {
    ledger: fakeLedger({
      months: [monthRow('2026-07', 'open', 'aggregate'), monthRow('2026-08', 'open', 'aggregate')],
      categories: cats
    }),
    getReport: async (from, to) => {
      aggregateCalls.push(`${from}|${to}`);
      return sampleReport;
    }
  }).show();
  await Promise.resolve();
  assert.deepEqual(aggregateCalls, ['2026-07|2026-08']);
  assert.doesNotMatch(aggregateRoot.textContent ?? '', /Latest month still open/);
});

test('categories title names the monthly or yearly average', async () => {
  const mountTrends = await loadView();
  const monthRoot = new MiniEl('div') as unknown as HTMLElement;
  mountTrends(monthRoot, {
    ledger: fakeLedger({
      months: [monthRow('2026-08', 'closed'), monthRow('2026-09', 'closed')],
      categories: cats
    }),
    getReport: async () => sampleReport
  }).show();
  await Promise.resolve();
  const monthTitles = (monthRoot as unknown as MiniEl).querySelectorAll('.trend-card-title').map((node) => node.textContent);
  assert.ok(monthTitles.includes('Categories · monthly avg'));
  assert.ok(!monthTitles.includes('Categories · yearly avg'));
  assert.ok(!monthTitles.includes('Categories'));

  localStorage.setItem('trendGranularity', 'year');
  const yearRoot = new MiniEl('div') as unknown as HTMLElement;
  mountTrends(yearRoot, {
    ledger: fakeLedger({
      months: [monthRow('2026-08', 'closed'), monthRow('2026-09', 'closed')],
      categories: cats
    }),
    getReport: async () => sampleReport
  }).show();
  await Promise.resolve();
  const yearTitles = (yearRoot as unknown as MiniEl).querySelectorAll('.trend-card-title').map((node) => node.textContent);
  assert.ok(yearTitles.includes('Categories · yearly avg'));
  assert.ok(!yearTitles.includes('Categories · monthly avg'));
});

test('expanded category chart keeps the header average and omits trend-cat-avg', async () => {
  const mountTrends = await loadView();
  const root = new MiniEl('div') as unknown as HTMLElement;
  mountTrends(root, {
    ledger: fakeLedger({
      months: [monthRow('2026-08', 'closed'), monthRow('2026-09', 'closed')],
      categories: cats
    }),
    getReport: async () => sampleReport
  }).show();
  await Promise.resolve();
  const mini = root as unknown as MiniEl;
  const row = mini.querySelector('.trend-row');
  assert.ok(row);
  assert.match(row.textContent, /CHF /);
  row.click();
  const detail = mini.querySelector('.trend-group-detail');
  assert.ok(detail);
  assert.equal(detail.querySelectorAll('.trend-cat-avg').length, 0);
  assert.equal(mini.querySelectorAll('.trend-cat-avg').length, 0);
  assert.ok(detail.querySelector('.trend-avg-line'));
  assert.ok(detail.querySelector('.trend-group-chart'));
});
