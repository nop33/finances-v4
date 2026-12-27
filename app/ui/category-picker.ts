import { ApiError, type Category } from './api.js';
import { categoryIconSvg, groupIconSvg } from './category-icon.js';
import { applyCategoryPaint, categoryPaint } from './color.js';
import type { Ledger } from './ledger-state.js';
import { createLucideIcon } from './lucide.js';
import { dismissSheet, openSheet } from './sheet.js';

export type CategoryPickerOpenOpts = {
  purpose: 'choose' | 'split';
  allowNone?: boolean;
  rememberOption?: boolean;
  onPick(categoryId: string, remember: boolean): void | Promise<void>;
};

export type CategoryPicker = {
  open(opts: CategoryPickerOpenOpts): void;
};

export type CategoryPickerDeps = {
  ledger: Pick<Ledger, 'get' | 'change'>;
};

function must<T extends Element>(root: ParentNode, selector: string): T {
  const node = root.querySelector(selector);
  if (!node) throw new Error(`missing ${selector}`);
  return node as T;
}

function remember(justOne: HTMLInputElement): boolean {
  return !justOne.checked;
}

function addLeafMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return 'Already exists in this group';
  if (err instanceof Error && /invalid category name/i.test(err.message)) return 'Enter a name';
  return err instanceof Error ? err.message : 'Could not add category';
}

export function mountCategoryPicker(
  dialog: HTMLDialogElement,
  deps: CategoryPickerDeps
): CategoryPicker {
  const list = must<HTMLElement>(dialog, '#picker-list');
  const search = must<HTMLInputElement>(dialog, '#picker-search');
  const title = must<HTMLElement>(dialog, '#picker-title');
  const justOne = must<HTMLInputElement>(dialog, '#just-one');

  let session: CategoryPickerOpenOpts | null = null;
  let addGroup: string | null = null;
  let addError = '';

  function categories(): Category[] {
    return deps.ledger.get().categories;
  }

  function cancelAdd(): void {
    if (addGroup === null) return;
    addGroup = null;
    addError = '';
    render(search.value);
  }

  function openAdd(group: string): void {
    addGroup = group;
    addError = '';
    render(search.value);
  }

  async function submitAdd(group: string, leaf: string): Promise<void> {
    const name = leaf.trim();
    if (!name) {
      addError = 'Enter a name';
      render(search.value);
      return;
    }
    try {
      const before = new Set(categories().map((row) => row.id));
      await deps.ledger.change({ type: 'createCategory', body: { group, leaf: name } });
      addGroup = null;
      addError = '';
      const created = categories().find((row) => !before.has(row.id));
      await pick(created?.id ?? '');
    } catch (err) {
      addError = addLeafMessage(err);
      render(search.value);
    }
  }

  function renderAddForm(group: string): HTMLElement {
    const form = document.createElement('form');
    form.className = 'category-add-form';
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void submitAdd(group, input.value);
    });
    const input = document.createElement('input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.placeholder = 'New subcategory';
    input.setAttribute('aria-label', `New ${group} subcategory`);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancelAdd();
    });
    input.addEventListener('blur', () => {
      requestAnimationFrame(() => {
        if (addGroup !== group) return;
        if (form.contains(document.activeElement)) return;
        cancelAdd();
      });
    });
    const confirm = document.createElement('button');
    confirm.type = 'submit';
    confirm.className = 'category-add-confirm press';
    confirm.textContent = 'Add';
    confirm.addEventListener('mousedown', (e) => e.preventDefault());
    form.append(input, confirm);
    if (addError) {
      const err = document.createElement('div');
      err.className = 'category-add-error';
      err.textContent = addError;
      form.appendChild(err);
    }
    queueMicrotask(() => input.focus());
    return form;
  }

  function render(query: string): void {
    list.replaceChildren();
    const q = query.toLowerCase();
    if (session?.allowNone && !q) {
      const none = document.createElement('button');
      none.type = 'button';
      none.className = 'category-item press';
      none.textContent = 'Uncategorised';
      none.addEventListener('click', () => void pick(''));
      list.appendChild(none);
    }
    const groups = new Map<string, Category[]>();
    for (const cat of categories()) {
      if (q && !`${cat.group} ${cat.leaf} ${cat.id}`.toLowerCase().includes(q)) continue;
      const rows = groups.get(cat.group) ?? [];
      rows.push(cat);
      groups.set(cat.group, rows);
    }
    for (const [group, cats] of groups) {
      const wrap = document.createElement('div');
      wrap.className = 'category-group';
      const name = document.createElement('div');
      name.className = 'category-group-name';
      const label = document.createElement('span');
      label.className = 'category-group-label';
      label.append(groupIconSvg(group), group);
      name.appendChild(label);
      if (addGroup !== group) {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'category-add press';
        add.append(createLucideIcon('plus'), 'Add');
        add.addEventListener('click', (e) => {
          e.stopPropagation();
          openAdd(group);
        });
        name.appendChild(add);
      }
      wrap.appendChild(name);
      if (addGroup === group) wrap.appendChild(renderAddForm(group));
      for (const cat of cats) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'category-item press';
        btn.append(categoryIconSvg(cat.id), cat.leaf);
        applyCategoryPaint(btn, categoryPaint(cat.id));
        btn.addEventListener('click', () => void pick(cat.id));
        wrap.appendChild(btn);
      }
      list.appendChild(wrap);
    }
  }

  async function pick(id: string): Promise<void> {
    const opts = session;
    dismissSheet(dialog);
    if (!opts) return;
    await opts.onPick(id, remember(justOne));
  }

  search.addEventListener('input', () => render(search.value));

  return {
    open(opts) {
      session = opts;
      search.value = '';
      addGroup = null;
      addError = '';
      title.textContent = opts.purpose === 'choose' ? 'Choose category' : 'Split category';
      justOne.checked = false;
      justOne.parentElement?.toggleAttribute('hidden', !opts.rememberOption);
      render('');
      openSheet(dialog);
    }
  };
}
