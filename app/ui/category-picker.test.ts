import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Category } from './api.js';
import type { Ledger, LedgerChange, LedgerSnapshot } from './ledger-state.js';

type Handler = (event?: { preventDefault(): void; stopPropagation(): void; key?: string }) => void;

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

class MiniEl {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  open = false;
  parentNode: MiniEl | null = null;
  childNodes: Array<MiniEl | MiniText> = [];
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  listeners = new Map<string, Handler[]>();
  type = '';
  value = '';
  checked = false;
  autocomplete = '';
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

  get parentElement(): MiniEl | null {
    return this.parentNode;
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

  toggleAttribute(name: string, force?: boolean): boolean {
    const on = force ?? !this.attributes.has(name);
    if (on) this.attributes.set(name, '');
    else this.attributes.delete(name);
    if (name === 'hidden') this.hidden = on;
    return on;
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

  contains(node: MiniEl | null): boolean {
    if (!node) return false;
    if (node === this) return true;
    return this.childNodes.some((child) => child instanceof MiniEl && child.contains(node));
  }

  addEventListener(type: string, handler: Handler): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  dispatch(type: string, extra: { key?: string } = {}): void {
    const event = {
      preventDefault() {},
      stopPropagation() {},
      key: extra.key
    };
    for (const handler of this.listeners.get(type) ?? []) handler(event);
  }

  click(): void {
    this.dispatch('click');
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

function installDom(): void {
  const createElement = (tag: string): MiniEl => new MiniEl(tag);
  const g = globalThis as unknown as {
    HTMLElement: typeof MiniEl;
    HTMLButtonElement: typeof MiniEl;
    HTMLInputElement: typeof MiniEl;
    HTMLDialogElement: typeof MiniEl;
    document: {
      createElement: (tag: string) => MiniEl;
      createElementNS: (ns: string, tag: string) => MiniEl;
      createTextNode: (text: string) => MiniText;
      activeElement: MiniEl | null;
    };
    requestAnimationFrame: (cb: FrameRequestCallback) => number;
    window: {
      matchMedia: (query: string) => { matches: boolean };
      addEventListener: () => void;
    };
    getComputedStyle: (el: MiniEl) => { overflowY: string; getPropertyValue: (name: string) => string };
  };
  g.HTMLElement = MiniEl;
  g.HTMLButtonElement = MiniEl;
  g.HTMLInputElement = MiniEl;
  g.HTMLDialogElement = MiniEl;
  g.document = {
    createElement,
    createElementNS: (_ns: string, tag: string) => createElement(tag),
    createTextNode: (text: string) => new MiniText(text),
    activeElement: null
  };
  g.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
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
  { id: 'Food/Groceries', group: 'Food', leaf: 'Groceries', tier: 'need', active: true, sheet_column: null },
  { id: 'Home/Rent', group: 'Home', leaf: 'Rent', tier: 'need', active: true, sheet_column: null }
];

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

function fakeLedger(initial?: Partial<LedgerSnapshot>): Pick<Ledger, 'get' | 'change'> & {
  changes: LedgerChange[];
  set(next: Partial<LedgerSnapshot>): void;
} {
  let snapshot = emptySnapshot(initial);
  const changes: LedgerChange[] = [];
  return {
    get: () => snapshot,
    async change(next) {
      changes.push(next);
      if (next.type === 'createCategory') {
        const id = `${next.body.group}/${next.body.leaf}`;
        snapshot = {
          ...snapshot,
          categories: [...snapshot.categories, { id, group: next.body.group, leaf: next.body.leaf, tier: 'want', active: true, sheet_column: null }]
        };
      }
    },
    changes,
    set(next) {
      snapshot = { ...snapshot, ...next };
    }
  };
}

function pickerDialog(): MiniEl {
  const dialog = new MiniEl('dialog');
  const title = new MiniEl('h2');
  title.id = 'picker-title';
  title.textContent = 'Category';
  const search = new MiniEl('input');
  search.id = 'picker-search';
  search.type = 'search';
  const remember = new MiniEl('label');
  const justOne = new MiniEl('input');
  justOne.id = 'just-one';
  justOne.type = 'checkbox';
  remember.appendChild(justOne);
  const list = new MiniEl('div');
  list.id = 'picker-list';
  dialog.append(title, search, remember, list);
  return dialog;
}

async function loadPicker() {
  installDom();
  const { mountCategoryPicker } = await import('./category-picker.js');
  return mountCategoryPicker;
}

test('open choose lists categories and remember; pick calls onPick', async () => {
  const mountCategoryPicker = await loadPicker();
  const dialog = pickerDialog();
  const ledger = fakeLedger({ categories: cats });
  const picker = mountCategoryPicker(dialog as unknown as HTMLDialogElement, { ledger });
  const picks: Array<{ id: string; remember: boolean }> = [];
  picker.open({
    purpose: 'choose',
    rememberOption: true,
    onPick(id, remember) {
      picks.push({ id, remember });
    }
  });
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector('#picker-title')?.textContent, 'Choose category');
  assert.equal(dialog.querySelector('#just-one')?.parentElement?.hidden, false);
  assert.match(dialog.querySelector('#picker-list')?.textContent ?? '', /Groceries/);
  assert.match(dialog.querySelector('#picker-list')?.textContent ?? '', /Rent/);
  const item = dialog.querySelectorAll('.category-item')[0];
  assert.ok(item);
  item!.click();
  assert.deepEqual(picks, [{ id: 'Food/Groceries', remember: true }]);
});

test('allowNone shows Uncategorised; search filters; split title hides remember', async () => {
  const mountCategoryPicker = await loadPicker();
  const dialog = pickerDialog();
  const ledger = fakeLedger({ categories: cats });
  const picker = mountCategoryPicker(dialog as unknown as HTMLDialogElement, { ledger });
  const picks: string[] = [];
  picker.open({
    purpose: 'split',
    allowNone: true,
    onPick(id) {
      picks.push(id);
    }
  });
  assert.equal(dialog.querySelector('#picker-title')?.textContent, 'Split category');
  assert.equal(dialog.querySelector('#just-one')?.parentElement?.attributes.has('hidden'), true);
  assert.match(dialog.querySelector('#picker-list')?.textContent ?? '', /Uncategorised/);
  dialog.querySelector('.category-item')!.click();
  assert.deepEqual(picks, ['']);
  picker.open({
    purpose: 'choose',
    allowNone: true,
    onPick(id) {
      picks.push(id);
    }
  });
  const search = dialog.querySelector('#picker-search')!;
  search.value = 'rent';
  search.dispatch('input');
  assert.doesNotMatch(dialog.querySelector('#picker-list')?.textContent ?? '', /Uncategorised/);
  assert.match(dialog.querySelector('#picker-list')?.textContent ?? '', /Rent/);
  assert.doesNotMatch(dialog.querySelector('#picker-list')?.textContent ?? '', /Groceries/);
});

test('inline add creates a category then picks it', async () => {
  const mountCategoryPicker = await loadPicker();
  const dialog = pickerDialog();
  const ledger = fakeLedger({ categories: cats });
  const picker = mountCategoryPicker(dialog as unknown as HTMLDialogElement, { ledger });
  const picks: string[] = [];
  picker.open({
    purpose: 'choose',
    async onPick(id) {
      picks.push(id);
    }
  });
  const add = dialog.querySelector('.category-add');
  assert.ok(add);
  add!.click();
  const form = dialog.querySelector('.category-add-form');
  assert.ok(form);
  const input = form!.children.find((node) => node.tagName === 'INPUT');
  assert.ok(input);
  input!.value = 'Coffee';
  form!.dispatch('submit');
  await Promise.resolve();
  assert.equal(ledger.changes.length, 1);
  assert.deepEqual(picks, ['Food/Coffee']);
});
