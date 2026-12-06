import {
  ApiError,
  ackFlag,
  addManualEntry,
  convertToGift,
  createCategory,
  deletePayback,
  getProgress,
  getQueue,
  isMonthClosedError,
  listCategories,
  listMonths,
  listPaybackCandidates,
  postDecision,
  postPayback,
  undoDecision,
  type CardJson,
  type Category,
  type DecisionBody,
  type FlagCardJson,
  type MonthRow,
  type PaybackCandidateJson,
  type TxCardJson,
  type VerdictJson
} from './api.js';
import { CATEGORY_ICONS, categoryIconSvg, groupIconSvg } from './category-icon.js';
import { applyCategoryPaint, categoryPaint } from './color.js';
import {
  changeCategoryBody,
  changeSplitPartVerdict,
  confirmBody,
  confirmVerdict,
  decisionBody,
  defaultSplitExtraCategory,
  initialSplitDraft,
  markAllTxBodies,
  unackedFlags
} from './decide.js';
import { createLucideIcon } from './lucide.js';
import {
  avatarTone,
  flagLabel,
  formatBookedOn,
  formatConfidence,
  formatConfidenceShort,
  formatDayHeading,
  formatRate,
  isWarnFlag,
  merchantInitials,
  sourceLabel
} from './format.js';
import {
  displaySign,
  formatAmountNumber,
  formatChf,
  formatSignedChf,
  formatSignedMoney,
  isReceived,
  parseChfToCents
} from './money.js';
import { refreshToNewestBuild } from './refresh.js';
import { dismissSheet, followKeyboard, openSheet, pullDownToClose } from './sheet.js';
import { activeVerdict, filterCards, groupByDay, summariseMonth, type ListFilter } from './summary.js';
import { bindRowReveal, closeOpenReveal } from './swipe.js';

type View = 'list' | 'summary' | 'manual';
type PickerTarget = 'change' | 'change-part' | 'split-a' | 'split-b' | 'split-part';

const monthEl = $<HTMLSelectElement>('month');
const progressEl = $('progress');
const progressFill = $('progress-fill');
const closedEl = $('closed');
const messageEl = $('message');
const undoEl = $<HTMLButtonElement>('undo');
const refreshEl = $<HTMLButtonElement>('refresh');
const titleEl = $('title');
const listEl = $('list');
const summaryEl = $('summary');
const markAllEl = $<HTMLButtonElement>('mark-all');
const pickerEl = $<HTMLDialogElement>('picker');
const pickerList = $('picker-list');
const pickerSearch = $<HTMLInputElement>('picker-search');
const splitEl = $<HTMLDialogElement>('split');
const splitRows = $('split-rows');
const splitStatus = $('split-status');
const splitAdd = $<HTMLButtonElement>('split-add');
const noteEl = $<HTMLDialogElement>('note');
const noteText = $<HTMLTextAreaElement>('note-text');
const detailEl = $<HTMLDialogElement>('detail');
const detailBody = $('detail-body');
const detailActions = $('detail-actions');
const confirmAllEl = $<HTMLDialogElement>('confirm-all');
const confirmAllCopy = $('confirm-all-copy');
const paybackEl = $<HTMLDialogElement>('payback');
const paybackList = $('payback-list');

const views: Record<View, HTMLElement> = {
  list: $('list-view'),
  summary: $('summary-view'),
  manual: $('manual-view')
};

const titles: Record<View, string> = {
  list: 'Review',
  summary: 'Month',
  manual: 'Twint'
};

let months: MonthRow[] = [];
let categories: Category[] = [];
let cards: CardJson[] = [];
let view: View = 'list';
let listFilter: ListFilter = 'all';
let lastUndo: { txId: string; expectedRev: number } | null = null;
let pickerTarget: PickerTarget = 'change';
let pickerCard: TxCardJson | null = null;
let pickerAddGroup: string | null = null;
let pickerAddError = '';
let sheetCard: CardJson | null = null;
let splitPartIndex = 0;
let splitMode: 'even' | 'custom' = 'even';
let evenCats: { a: string; b: string } = { a: '', b: '' };
let customParts: Array<{ category: string; amount_cents: number }> = [];
let busy = false;
let decided = 0;
let total = 0;

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

function ymNow(): string {
  return new Date().toISOString().slice(0, 7);
}

function selectedYm(): string {
  return monthEl.value;
}

function currentMonth(): MonthRow | undefined {
  return months.find((row) => row.ym === selectedYm());
}

function monthClosed(): boolean {
  return currentMonth()?.state === 'closed';
}

function remember(id = 'just-one'): boolean {
  const el = document.getElementById(id);
  return !(el instanceof HTMLInputElement && el.checked);
}

function sheetRemember(): boolean {
  return remember('sheet-just-one');
}

function categoryOf(id: string): Category | undefined {
  return categories.find((row) => row.id === id);
}

function categoryLabel(id: string): string {
  const cat = categoryOf(id);
  return cat ? `${cat.group} / ${cat.leaf}` : id;
}

function categoryLeaf(id: string): string {
  return categoryOf(id)?.leaf ?? id;
}

function paintForCategory(id: string) {
  return categoryPaint(id);
}

function verdictLabel(verdict: VerdictJson | null | undefined): string {
  if (!verdict || verdict.type === 'none') return 'Uncategorised';
  if (verdict.type === 'category') return categoryLeaf(verdict.category);
  if (verdict.type === 'exclude') return `Exclude · ${verdict.reason}`;
  return verdict.parts.map((part) => `${categoryLeaf(part.category)} ${formatSignedChf(part.amount_cents)}`).join(' + ');
}

function paintForVerdict(verdict: VerdictJson) {
  if (verdict.type === 'category') return paintForCategory(verdict.category);
  if (verdict.type === 'split' && verdict.parts[0]) return paintForCategory(verdict.parts[0].category);
  return null;
}

function shownCards(): CardJson[] {
  return filterCards(cards, listFilter);
}

function paintFilterChips(): void {
  document.querySelectorAll<HTMLButtonElement>('.chips .chip').forEach((chip) => {
    const on = chip.dataset.filter === listFilter;
    chip.classList.toggle('active', on);
    chip.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function showMessage(text: string, kind: 'error' | 'ok' | '' = ''): void {
  messageEl.hidden = !text;
  messageEl.textContent = text;
  messageEl.className = `banner ${kind}`.trim();
}

function applyDisabled(): void {
  const writes = monthClosed() || busy;
  undoEl.disabled = writes || lastUndo === null;
  markAllEl.disabled = writes;
  const submit = document.querySelector<HTMLButtonElement>('#manual-form button[type="submit"]');
  if (submit) submit.disabled = writes;
  for (const id of ['just-one', 'sheet-just-one']) {
    const justOne = document.getElementById(id);
    if (justOne instanceof HTMLInputElement) justOne.disabled = writes;
  }
  for (const btn of detailActions.querySelectorAll('button')) btn.disabled = writes;
  const ack = document.getElementById('btn-ack');
  if (ack instanceof HTMLButtonElement) {
    const flag = sheetCard?.kind === 'fixed_flag' ? sheetCard : undefined;
    ack.disabled = writes || Boolean(flag?.ack);
  }
  const splitSave = document.getElementById('split-save');
  if (splitSave instanceof HTMLButtonElement) splitSave.disabled = writes;
  const noteSave = document.getElementById('note-save');
  if (noteSave instanceof HTMLButtonElement) noteSave.disabled = writes;
  for (const btn of listEl.querySelectorAll<HTMLButtonElement>(
    'button.part-chip, button.row-action-split, button.row-check, button.row-avatar, button.row-cat'
  )) {
    btn.disabled = writes;
  }
}

function setBusy(next: boolean): void {
  busy = next;
  applyDisabled();
}

function handleWriteError(err: unknown): void {
  if (isMonthClosedError(err)) {
    showMessage('This month is closed.', 'error');
    closedEl.hidden = false;
    return;
  }
  showMessage(err instanceof Error ? err.message : 'Request failed', 'error');
}

function setView(next: View): void {
  if (next !== 'list') closeOpenReveal();
  view = next;
  titleEl.textContent = titles[next];
  for (const [name, el] of Object.entries(views)) el.hidden = name !== next;
  document.querySelectorAll<HTMLButtonElement>('.tab-bar .tab').forEach((btn) => {
    const on = btn.dataset.view === next;
    btn.classList.toggle('active', on);
    if (on) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
}

function anomalyFlags(card: TxCardJson): string[] {
  const flags = [...card.suggestion.flags];
  if (card.tx.pending) flags.push('pending');
  return flags;
}

function paybackSubTags(card: TxCardJson): string[] {
  if (!card.payback) return [];
  if (card.payback.status === 'paid_back') return ['paid_back'];
  if (card.payback.role === 'outflow' && card.payback.status === 'waiting') {
    return ['waiting_for_payback'];
  }
  return [];
}

function verdictCategoryId(verdict: VerdictJson): string | null {
  if (verdict.type === 'category') return verdict.category;
  if (verdict.type === 'split') return verdict.parts[0]?.category ?? null;
  return null;
}

function initialsAvatar(name: string, key: string, large = false): HTMLElement {
  const node = document.createElement('div');
  node.className = `avatar avatar-${avatarTone(key)}${large ? ' avatar-lg' : ''}`;
  node.textContent = merchantInitials(name);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function categoryAvatar(categoryId: string | null | undefined, large = false): HTMLElement {
  const node = document.createElement('div');
  const paint = paintForCategory(categoryId && categoryId !== 'uncategorised' ? categoryId : 'uncategorised');
  node.className = `avatar avatar-cat${large ? ' avatar-lg' : ''}`;
  node.setAttribute('aria-hidden', 'true');
  if (!categoryId || categoryId === 'uncategorised') node.textContent = '?';
  else node.appendChild(groupIconSvg(categoryId));
  applyCategoryPaint(node, paint);
  return node;
}

function listCategoryAvatar(
  categoryId: string | null | undefined,
  opts: { merchant: string; picker: boolean; split?: boolean }
): HTMLElement {
  const node = document.createElement(opts.picker ? 'button' : 'div');
  if (opts.picker && node instanceof HTMLButtonElement) {
    node.type = 'button';
    node.dataset.openPicker = '';
    node.title = 'Change category';
    node.setAttribute('aria-label', `Change category for ${opts.merchant}`);
  }
  node.className = opts.picker ? 'row-avatar press' : 'row-avatar';
  applyCategoryPaint(
    node,
    paintForCategory(categoryId && categoryId !== 'uncategorised' ? categoryId : 'uncategorised')
  );
  node.appendChild(opts.split ? splitAvatar(categoryId ?? null) : categoryAvatar(categoryId));
  return node;
}

function rowCategoryName(verdict: VerdictJson, card: TxCardJson): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = `row-cat press${verdict.type === 'none' ? ' none' : ''}${verdict.type === 'exclude' ? ' exclude' : ''}`;
  const label = document.createElement('span');
  label.textContent = verdict.type === 'none' ? 'Pick category' : verdictLabel(verdict);
  if (verdict.type === 'category') node.append(categoryIconSvg(verdict.category), label);
  else node.append(label);
  node.title = card.decision ? 'Saved — tap to change' : 'Suggested — tap to change';
  node.setAttribute('aria-label', `Change category for ${card.tx.merchant_raw}`);
  applyCategoryPaint(node, paintForVerdict(verdict));
  return node;
}

function createSubTag(flag: string): HTMLSpanElement {
  const node = document.createElement('span');
  const warn = isWarnFlag(flag);
  node.className = warn ? 'sub-tag warn' : 'sub-tag info';
  if (warn) node.appendChild(createLucideIcon('alert-triangle'));
  node.append(flagLabel(flag));
  return node;
}

function fillSubline(sub: HTMLElement, bits: string[], flags: string[]): void {
  const prefix = bits.join(' · ');
  if (flags.length === 0) {
    sub.textContent = prefix;
    return;
  }
  sub.classList.add('has-tags');
  const bitsAndFlags: Array<{ flag?: string; text?: string }> = [];
  if (prefix) bitsAndFlags.push({ text: prefix });
  for (const flag of flags) bitsAndFlags.push({ flag });
  bitsAndFlags.forEach((part, i) => {
    const bit = document.createElement('span');
    bit.className = 'sub-tag-bit';
    if (part.flag) bit.appendChild(createSubTag(part.flag));
    else bit.append(part.text ?? '');
    if (i < bitsAndFlags.length - 1) bit.append(' ·');
    sub.appendChild(bit);
  });
}

function appendDetailTags(parent: HTMLElement, flags: string[]): void {
  if (flags.length === 0) return;
  const line = document.createElement('div');
  line.className = 'sub-tags';
  for (let i = 0; i < flags.length; i++) {
    if (i > 0) line.append(' · ');
    line.appendChild(createSubTag(flags[i]!));
  }
  parent.appendChild(line);
}

function fxLine(card: TxCardJson): string {
  const original = card.tx.original;
  if (original.currency === 'CHF') return '';
  const amount = formatSignedMoney(original.amount_cents, original.currency);
  if (card.tx.chf.status === 'fx_missing' || !card.tx.chf.fx) return `${amount} · rate missing`;
  const rate = formatRate(card.tx.chf.fx.rate);
  return rate ? `${amount} at ${rate}` : amount;
}

function extraSplitCategory(chosen?: string): string {
  return defaultSplitExtraCategory(CATEGORY_ICONS, categories, chosen);
}

function categoryChip(verdict: VerdictJson, opts: { button?: boolean; id?: string } = {}): HTMLElement {
  const node = document.createElement(opts.button ? 'button' : 'span');
  if (opts.button && node instanceof HTMLButtonElement) node.type = 'button';
  if (opts.id) node.id = opts.id;
  node.className = `chip-cat${opts.button ? ' press' : ''}${verdict.type === 'none' ? ' none' : ''}${verdict.type === 'exclude' ? ' exclude' : ''}`;
  if (verdict.type === 'category') {
    node.append(categoryIconSvg(verdict.category), verdictLabel(verdict));
  } else {
    node.textContent = verdict.type === 'none' ? 'Pick category' : verdictLabel(verdict);
  }
  applyCategoryPaint(node, paintForVerdict(verdict));
  return node;
}

function splitAvatar(categoryId: string | null): HTMLElement {
  const node = categoryAvatar(categoryId);
  const badge = document.createElement('span');
  badge.className = 'avatar-split-badge';
  badge.setAttribute('aria-hidden', 'true');
  badge.appendChild(createLucideIcon('scissors'));
  node.appendChild(badge);
  return node;
}

function splitPartChip(part: { category: string; amount_cents: number }, disabled: boolean): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'part-chip press';
  node.disabled = disabled;
  node.title = 'Change this part';
  const name = document.createElement('span');
  name.className = 'part-leaf';
  name.textContent = categoryLeaf(part.category);
  const amt = document.createElement('span');
  amt.className = 'part-amt';
  amt.textContent = formatChf(Math.abs(part.amount_cents));
  node.append(categoryIconSvg(part.category), name, amt);
  applyCategoryPaint(node, paintForCategory(part.category));
  return node;
}

function prefersReducedMotion(): boolean {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function waitCheckMotion(btn: HTMLElement): Promise<void> {
  if (prefersReducedMotion()) {
    btn.classList.remove('pop');
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      btn.removeEventListener('animationend', onEnd);
      btn.classList.remove('pop');
      resolve();
    };
    const onEnd = (ev: AnimationEvent): void => {
      if (ev.target === btn) finish();
    };
    btn.addEventListener('animationend', onEnd);
    window.setTimeout(finish, 280);
  });
}

function playCheckPop(btn: HTMLElement): Promise<void> {
  btn.classList.remove('pop');
  void btn.offsetWidth;
  if (prefersReducedMotion()) return Promise.resolve();
  btn.classList.add('pop');
  return waitCheckMotion(btn);
}

function paintRowCheck(btn: HTMLButtonElement, done: boolean, merchant: string): void {
  btn.classList.toggle('done', done);
  btn.setAttribute('aria-pressed', done ? 'true' : 'false');
  btn.title = done ? 'Mark unreviewed' : 'Confirm as correct';
  btn.setAttribute('aria-label', done ? `Unreview ${merchant}` : `Confirm ${merchant}`);
}

function appendRowCheck(parent: HTMLElement, card: TxCardJson): void {
  const check = document.createElement('button');
  check.type = 'button';
  check.className = 'row-check';
  check.textContent = '✓';
  paintRowCheck(check, Boolean(card.decision), card.tx.merchant_raw);
  check.disabled = monthClosed() || busy;
  check.addEventListener('click', (e) => {
    e.stopPropagation();
    void toggleRowReviewed(card, check);
  });
  parent.appendChild(check);
}

function bindOpenPicker(el: HTMLElement, card: TxCardJson, partIndex?: number): void {
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    openPicker(partIndex === undefined ? 'change' : 'change-part', card, partIndex);
  });
}

function actionButton(id: string, label: string, className: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = id;
  btn.className = `btn ${className} press`;
  btn.textContent = label;
  return btn;
}

function findCard(card: CardJson): CardJson | undefined {
  return cards.find((row) => sameCard(row, card));
}

function sameCard(a: CardJson, b: CardJson): boolean {
  if (a.kind === 'tx' && b.kind === 'tx') return a.tx.id === b.tx.id;
  if (a.kind === 'fixed_flag' && b.kind === 'fixed_flag') {
    return a.bill_id === b.bill_id && a.flag_kind === b.flag_kind;
  }
  return false;
}

function renderListTx(card: TxCardJson): HTMLElement {
  const node = document.createElement('div');
  node.className = `row${card.decision ? ' reviewed' : ' open'}`;
  const verdict = activeVerdict(card);
  const split = verdict.type === 'split';
  const catId = verdictCategoryId(verdict);
  const main = document.createElement('div');
  main.className = 'row-main';
  const avatar = listCategoryAvatar(catId, {
    merchant: card.tx.merchant_raw,
    picker: !split,
    split
  });
  if (!split) bindOpenPicker(avatar, card);
  const ident = document.createElement('div');
  ident.className = 'row-id';
  const title = document.createElement('div');
  title.className = 'row-title';
  title.textContent = card.tx.merchant_raw;
  ident.appendChild(title);
  if (!split) {
    const cat = rowCategoryName(verdict, card);
    cat.disabled = monthClosed() || busy;
    bindOpenPicker(cat, card);
    ident.appendChild(cat);
  }
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  const conf = formatConfidenceShort(card.suggestion.confidence);
  const bits = [sourceLabel(card.tx.source)];
  if (conf) bits.push(conf);
  fillSubline(sub, bits, [...anomalyFlags(card), ...paybackSubTags(card)]);
  ident.appendChild(sub);
  const end = document.createElement('div');
  end.className = 'row-end';
  const amt = document.createElement('div');
  const cents = card.tx.chf.amount_cents;
  amt.className = `row-amt${isReceived(cents) ? ' accept' : ''}`;
  amt.textContent = formatSignedChf(cents);
  end.appendChild(amt);
  if (!split) appendRowCheck(end, card);
  if (avatar instanceof HTMLButtonElement) avatar.disabled = monthClosed() || busy;
  main.append(avatar, ident, end);
  node.appendChild(main);
  if (split) {
    const parts = document.createElement('div');
    parts.className = 'row-parts';
    const stack = document.createElement('div');
    stack.className = 'part-stack';
    const writes = monthClosed() || busy;
    verdict.parts.forEach((part, i) => {
      const chip = splitPartChip(part, writes);
      bindOpenPicker(chip, card, i);
      stack.appendChild(chip);
    });
    parts.appendChild(stack);
    appendRowCheck(parts, card);
    node.appendChild(parts);
  }

  const host = document.createElement('article');
  host.className = 'row-swipe';
  const actions = document.createElement('div');
  actions.className = 'row-actions';
  actions.setAttribute('aria-hidden', 'true');
  const splitBtn = document.createElement('button');
  splitBtn.type = 'button';
  splitBtn.className = 'row-action row-action-split press';
  splitBtn.setAttribute('aria-label', `Split ${card.tx.merchant_raw}`);
  splitBtn.disabled = monthClosed() || busy;
  const icon = document.createElement('span');
  icon.className = 'row-action-icon';
  icon.appendChild(createLucideIcon('scissors'));
  const label = document.createElement('span');
  label.className = 'row-action-label';
  label.textContent = 'Split';
  splitBtn.append(icon, label);
  actions.appendChild(splitBtn);
  host.append(actions, node);
  bindRowReveal(host, {
    onTap: () => openDetail(card),
    onSplit: () => {
      sheetCard = card;
      openSplit();
    }
  });
  return host;
}

function renderFlagRow(card: FlagCardJson): HTMLElement {
  const node = document.createElement('article');
  node.className = `row${card.ack ? ' reviewed' : ' open'}`;
  const kind = card.flag_kind === 'missing' ? 'Missing fixed bill' : 'Amount changed';
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'row-main press';
  const ident = document.createElement('div');
  ident.className = 'row-id';
  const title = document.createElement('div');
  title.className = 'row-title';
  title.textContent = kind;
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  sub.textContent = `${card.bill_id} · ${card.ack ? 'Acknowledged' : 'Needs ack'}`;
  ident.append(title, sub);
  main.append(
    card.category ? categoryAvatar(card.category) : initialsAvatar(card.bill_id, card.bill_id),
    ident
  );
  main.addEventListener('click', () => openDetail(card));
  node.appendChild(main);
  return node;
}

function renderList(): void {
  closeOpenReveal();
  const matches = shownCards();
  listEl.replaceChildren();
  const canMark = !monthClosed() && (markAllTxBodies(matches, true).length > 0 || unackedFlags(matches).length > 0);
  markAllEl.hidden = matches.length === 0;
  markAllEl.disabled = monthClosed() || busy || !canMark;
  if (matches.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No cards match.';
    listEl.appendChild(empty);
    return;
  }
  for (const group of groupByDay(matches, formatDayHeading)) {
    const wrap = document.createElement('section');
    wrap.className = 'day-group';
    const heading = document.createElement('h2');
    heading.className = 'day-heading';
    heading.textContent = group.heading;
    wrap.appendChild(heading);
    for (const card of group.cards) {
      wrap.appendChild(card.kind === 'tx' ? renderListTx(card) : renderFlagRow(card));
    }
    listEl.appendChild(wrap);
  }
}

function renderSummary(): void {
  const summary = summariseMonth(cards, categories);
  summaryEl.replaceChildren();
  const hero = document.createElement('section');
  hero.className = 'summary-hero';
  const amount = document.createElement('div');
  amount.className = 'amount';
  const ccy = document.createElement('span');
  ccy.className = 'amount-ccy';
  ccy.textContent = 'CHF';
  const num = document.createElement('span');
  num.className = 'amount-num';
  num.textContent = formatAmountNumber(summary.spendCents);
  amount.append(ccy, num);
  const stats = document.createElement('div');
  stats.className = 'summary-stats';
  stats.innerHTML = `<div>${summary.decidedCount} reviewed</div><div>${summary.openCount} open</div><div>${formatChf(summary.excludedCents)} excluded</div><div>${summary.flagCount} flag${summary.flagCount === 1 ? '' : 's'}</div>`;
  hero.append(amount, stats);
  summaryEl.appendChild(hero);
  if (summary.rows.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nothing to summarise in this month.';
    summaryEl.appendChild(empty);
    return;
  }
  const list = document.createElement('div');
  list.className = 'breakdown';
  const max = Math.max(...summary.rows.map((row) => Math.abs(row.cents)), 1);
  for (const row of summary.rows) {
    const item = document.createElement('div');
    item.className = 'breakdown-row';
    const name = document.createElement('div');
    const leaf = document.createElement('div');
    leaf.className = 'breakdown-name';
    leaf.textContent = row.leaf;
    const group = document.createElement('div');
    group.className = 'breakdown-group';
    group.textContent = row.group;
    name.append(leaf, group);
    const amt = document.createElement('div');
    amt.className = 'breakdown-amt';
    amt.textContent = formatChf(row.cents);
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('span');
    fill.style.width = `${Math.round((Math.abs(row.cents) / max) * 100)}%`;
    const paint = row.id === 'uncategorised' ? null : paintForCategory(row.id);
    applyCategoryPaint(fill, paint);
    bar.appendChild(fill);
    item.append(name, amt, bar);
    list.appendChild(item);
  }
  summaryEl.appendChild(list);
}

function openDetail(card: CardJson): void {
  closeOpenReveal();
  sheetCard = findCard(card) ?? card;
  renderDetail();
  openSheet(detailEl);
}

function renderDetail(): void {
  const card = sheetCard;
  detailBody.replaceChildren();
  detailActions.replaceChildren();
  if (!card) return;
  if (card.kind === 'fixed_flag') {
    $('detail-title').textContent = card.flag_kind === 'missing' ? 'Missing fixed bill' : 'Amount changed';
    const meta = document.createElement('p');
    meta.className = 'sheet-copy';
    meta.textContent = `${card.bill_id} · ${card.month}`;
    const why = document.createElement('p');
    why.className = 'why-text';
    why.textContent = card.ack ? `Acknowledged ${card.ack.decided_at ?? ''}`.trim() : 'Needs an ack before close.';
    if (card.category) {
      const head = document.createElement('div');
      head.className = 'card-head';
      head.append(categoryAvatar(card.category, true));
      detailBody.append(head, meta, why);
    } else {
      detailBody.append(meta, why);
    }
    detailActions.append(actionButton('btn-ack', card.ack ? 'Acknowledged' : 'Ack', 'btn-primary'));
    applyDisabled();
    return;
  }

  $('detail-title').textContent = card.tx.merchant_raw;
  const head = document.createElement('div');
  head.className = 'card-head';
  const ident = document.createElement('div');
  ident.className = 'card-id';
  const merchant = document.createElement('div');
  merchant.className = 'card-merchant';
  merchant.textContent = card.tx.merchant_raw;
  const meta = document.createElement('div');
  meta.className = 'card-meta';
  meta.textContent = `${formatBookedOn(card.tx.booked_on)} · ${sourceLabel(card.tx.source)} · ${card.tx.account}`;
  ident.append(merchant, meta);
  head.append(categoryAvatar(verdictCategoryId(activeVerdict(card)), true), ident);

  const cents = card.tx.chf.amount_cents;
  const amount = document.createElement('div');
  amount.className = `amount${isReceived(cents) ? ' accept' : ''}`;
  const ccy = document.createElement('span');
  ccy.className = 'amount-ccy';
  ccy.textContent = `${displaySign(cents)}CHF`;
  const num = document.createElement('span');
  num.className = 'amount-num';
  num.textContent = formatAmountNumber(Math.abs(cents));
  amount.append(ccy, num);

  detailBody.append(head, amount);
  const fx = fxLine(card);
  if (fx) {
    const line = document.createElement('div');
    line.className = 'card-fx';
    line.textContent = fx;
    detailBody.appendChild(line);
  }
  if (card.tx.description) {
    const desc = document.createElement('p');
    desc.className = 'sheet-copy';
    desc.textContent = card.tx.description;
    detailBody.appendChild(desc);
  }

  const verdict = activeVerdict(card);
  const chip = categoryChip(verdict, { button: true, id: 'btn-chip-category' });
  detailBody.appendChild(chip);

  const why = document.createElement('div');
  why.className = 'why';
  const whyText = document.createElement('span');
  whyText.className = 'why-text';
  whyText.textContent = card.explanation;
  const whyConf = document.createElement('span');
  whyConf.className = 'why-conf';
  whyConf.textContent = card.decision
    ? `Saved · ${formatConfidence(card.suggestion.confidence)}`
    : formatConfidence(card.suggestion.confidence);
  why.append(whyText, whyConf);
  detailBody.appendChild(why);
  appendDetailTags(detailBody, [...anomalyFlags(card), ...paybackSubTags(card)]);
  if (card.decision?.note) {
    const note = document.createElement('p');
    note.className = 'sheet-copy';
    note.textContent = card.decision.note;
    detailBody.appendChild(note);
  }

  const rememberLabel = document.createElement('label');
  rememberLabel.className = 'remember';
  const justOne = document.createElement('input');
  justOne.type = 'checkbox';
  justOne.id = 'sheet-just-one';
  rememberLabel.append(justOne, document.createTextNode('Just this one'));
  detailBody.appendChild(rememberLabel);

  if (card.decision) {
    detailActions.append(
      actionButton('btn-unreview', 'Mark unreviewed', 'btn-secondary span-2'),
      actionButton('btn-change', 'Change', 'btn-ghost'),
      actionButton('btn-split', 'Split', 'btn-ghost'),
      actionButton('btn-exclude', 'Exclude', 'btn-ghost'),
      actionButton('btn-note', 'Note', 'btn-ghost span-2')
    );
  } else {
    const confirmable = confirmVerdict(card);
    if (confirmable) detailActions.append(actionButton('btn-confirm', 'Confirm', 'btn-primary'));
    detailActions.append(
      actionButton(
        'btn-change',
        confirmable ? 'Change' : 'Pick category',
        confirmable ? 'btn-secondary span-2' : 'btn-primary span-2'
      ),
      actionButton('btn-split', 'Split', 'btn-ghost'),
      actionButton('btn-exclude', 'Exclude', 'btn-ghost'),
      actionButton('btn-note', 'Note', 'btn-ghost span-2')
    );
  }
  appendPaybackActions(card);
  applyDisabled();
}

function appendPaybackActions(card: TxCardJson): void {
  if (card.payback?.role === 'outflow') {
    if (card.payback.status !== 'paid_back') {
      detailActions.append(actionButton('btn-link-payback', 'Link payback', 'btn-ghost'));
    }
    if (card.payback.status === 'waiting' || card.payback.overdue) {
      detailActions.append(actionButton('btn-gift', 'Turn into gift', 'btn-ghost'));
    }
  }
  if (isReceived(card.tx.chf.amount_cents)) {
    detailActions.append(actionButton('btn-this-payback', 'This is a payback', 'btn-ghost'));
  }
  if (card.payback?.links.length) {
    detailActions.append(actionButton('btn-unlink-payback', 'Unlink payback', 'btn-ghost'));
  }
}

function fillMonths(): void {
  monthEl.replaceChildren();
  for (const row of months) {
    const opt = document.createElement('option');
    opt.value = row.ym;
    opt.textContent = `${row.ym}${row.state === 'closed' ? ' (closed)' : ''}`;
    monthEl.appendChild(opt);
  }
  if (!months.some((row) => row.ym === monthEl.value)) {
    monthEl.value = months.at(-1)?.ym ?? ymNow();
  }
}

function paintProgress(): void {
  progressEl.textContent = total === 0 ? 'No cards yet' : `${decided} of ${total} reviewed`;
  progressFill.style.width = `${total === 0 ? 0 : Math.round((decided / total) * 100)}%`;
}

function refreshOpenSheets(): void {
  if (sheetCard) {
    const next = findCard(sheetCard);
    if (next) {
      sheetCard = next;
      if (detailEl.open) renderDetail();
    } else if (detailEl.open) {
      dismissSheet(detailEl);
      sheetCard = null;
    }
  }
  if (pickerCard) {
    const next = findCard(pickerCard);
    pickerCard = next?.kind === 'tx' ? next : null;
  }
}

async function reload(): Promise<void> {
  const ym = selectedYm();
  if (!ym) {
    cards = [];
    decided = 0;
    total = 0;
    paintProgress();
    renderList();
    renderSummary();
    return;
  }
  localStorage.setItem('reviewMonth', ym);
  const [queue, prog] = await Promise.all([getQueue(ym, 'full'), getProgress(ym)]);
  cards = queue.cards;
  decided = prog.decided;
  total = prog.total;
  paintProgress();
  closedEl.hidden = !monthClosed();
  undoEl.hidden = lastUndo === null;
  renderList();
  renderSummary();
  refreshOpenSheets();
  applyDisabled();
}

async function load(): Promise<void> {
  const [monthBody, catBody] = await Promise.all([listMonths(), listCategories()]);
  months = monthBody.months;
  categories = catBody.categories.filter((row) => row.active);
  const saved = localStorage.getItem('reviewMonth');
  const fromUrl = new URLSearchParams(location.search).get('month');
  monthEl.value = fromUrl || saved || months.at(-1)?.ym || ymNow();
  fillMonths();
  if (fromUrl || saved) monthEl.value = fromUrl || saved || monthEl.value;
  await reload();
}

async function postFor(card: TxCardJson, verdict: DecisionBody['verdict'], note?: string, rememberMerchant = remember()): Promise<void> {
  if (monthClosed()) {
    showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    const result = await postDecision(decisionBody(card, verdict, rememberMerchant, note));
    lastUndo = { txId: result.decision.tx_id, expectedRev: result.decision.rev };
    showMessage('');
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function confirmCard(card: TxCardJson): Promise<void> {
  const verdict = confirmVerdict(card);
  if (!verdict) {
    openPicker('change', card);
    return;
  }
  await postFor(card, verdict, undefined, sheetRemember());
}

async function toggleRowReviewed(card: TxCardJson, btn: HTMLButtonElement): Promise<void> {
  const live = findCard(card);
  if (!live || live.kind !== 'tx' || monthClosed() || busy) {
    if (monthClosed()) showMessage('This month is closed.', 'error');
    return;
  }
  if (live.decision) {
    await unreviewFromList(live, btn);
    return;
  }
  const verdict = confirmVerdict(live);
  if (!verdict) {
    openPicker('change', live);
    return;
  }
  setBusy(true);
  paintRowCheck(btn, true, live.tx.merchant_raw);
  const motion = playCheckPop(btn);
  try {
    const result = await postDecision(decisionBody(live, verdict, true));
    lastUndo = { txId: result.decision.tx_id, expectedRev: result.decision.rev };
    showMessage('');
    await motion;
    await reload();
  } catch (err) {
    paintRowCheck(btn, false, live.tx.merchant_raw);
    btn.classList.remove('pop');
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function unreviewFromList(card: TxCardJson, btn: HTMLButtonElement): Promise<void> {
  if (!card.decision || monthClosed()) {
    if (monthClosed()) showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  paintRowCheck(btn, false, card.tx.merchant_raw);
  const motion = playCheckPop(btn);
  try {
    await undoDecision(card.tx.id, card.decision.rev);
    lastUndo = null;
    showMessage('');
    await motion;
    await reload();
  } catch (err) {
    paintRowCheck(btn, true, card.tx.merchant_raw);
    btn.classList.remove('pop');
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

function openPicker(target: PickerTarget, card?: TxCardJson, partIndex?: number): void {
  closeOpenReveal();
  pickerTarget = target;
  if (partIndex !== undefined) splitPartIndex = partIndex;
  pickerCard = card ?? (sheetCard?.kind === 'tx' ? sheetCard : null);
  pickerSearch.value = '';
  pickerAddGroup = null;
  pickerAddError = '';
  $('picker-title').textContent = target === 'change' || target === 'change-part' ? 'Choose category' : 'Split category';
  const justOne = $<HTMLInputElement>('just-one');
  justOne.checked = false;
  justOne.parentElement?.toggleAttribute('hidden', target !== 'change' && target !== 'change-part');
  renderPicker('');
  openSheet(pickerEl);
}

function cancelPickerAdd(): void {
  if (pickerAddGroup === null) return;
  pickerAddGroup = null;
  pickerAddError = '';
  renderPicker(pickerSearch.value);
}

function openPickerAdd(group: string): void {
  pickerAddGroup = group;
  pickerAddError = '';
  renderPicker(pickerSearch.value);
}

function addLeafMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return 'Already exists in this group';
  if (err instanceof Error && /invalid category name/i.test(err.message)) return 'Enter a name';
  return err instanceof Error ? err.message : 'Could not add category';
}

async function submitPickerAdd(group: string, leaf: string): Promise<void> {
  const name = leaf.trim();
  if (!name) {
    pickerAddError = 'Enter a name';
    renderPicker(pickerSearch.value);
    return;
  }
  if (monthClosed()) {
    pickerAddError = 'This month is closed.';
    renderPicker(pickerSearch.value);
    return;
  }
  setBusy(true);
  try {
    const result = await createCategory({ group, leaf: name });
    if (!categories.some((row) => row.id === result.category.id)) {
      categories = [...categories, result.category];
    }
    pickerAddGroup = null;
    pickerAddError = '';
    await selectCategory(result.category.id);
  } catch (err) {
    pickerAddError = addLeafMessage(err);
    renderPicker(pickerSearch.value);
  } finally {
    setBusy(false);
  }
}

function renderPickerAddForm(group: string): HTMLElement {
  const form = document.createElement('form');
  form.className = 'category-add-form';
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void submitPickerAdd(group, input.value);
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
    cancelPickerAdd();
  });
  input.addEventListener('blur', () => {
    requestAnimationFrame(() => {
      if (pickerAddGroup !== group) return;
      if (form.contains(document.activeElement)) return;
      cancelPickerAdd();
    });
  });
  const confirm = document.createElement('button');
  confirm.type = 'submit';
  confirm.className = 'category-add-confirm press';
  confirm.textContent = 'Add';
  confirm.addEventListener('mousedown', (e) => e.preventDefault());
  form.append(input, confirm);
  if (pickerAddError) {
    const err = document.createElement('div');
    err.className = 'category-add-error';
    err.textContent = pickerAddError;
    form.appendChild(err);
  }
  queueMicrotask(() => input.focus());
  return form;
}

function renderPicker(search: string): void {
  pickerList.replaceChildren();
  const q = search.toLowerCase();
  const groups = new Map<string, Category[]>();
  for (const cat of categories) {
    if (q && !`${cat.group} ${cat.leaf} ${cat.id}`.toLowerCase().includes(q)) continue;
    const list = groups.get(cat.group) ?? [];
    list.push(cat);
    groups.set(cat.group, list);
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
    if (pickerAddGroup !== group) {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'category-add press';
      add.append(createLucideIcon('plus'), 'Add');
      add.addEventListener('click', (e) => {
        e.stopPropagation();
        openPickerAdd(group);
      });
      name.appendChild(add);
    }
    wrap.appendChild(name);
    if (pickerAddGroup === group) wrap.appendChild(renderPickerAddForm(group));
    for (const cat of cats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'category-item press';
      btn.append(categoryIconSvg(cat.id), cat.leaf);
      applyCategoryPaint(btn, categoryPaint(cat.id));
      btn.addEventListener('click', () => void selectCategory(cat.id));
      wrap.appendChild(btn);
    }
    pickerList.appendChild(wrap);
  }
}

async function selectCategory(id: string): Promise<void> {
  dismissSheet(pickerEl);
  if (pickerTarget === 'change') {
    const card = pickerCard;
    if (!card) return;
    await postDecisionAndReload(changeCategoryBody(card, id, remember()));
    return;
  }
  if (pickerTarget === 'change-part') {
    const card = pickerCard;
    if (!card) return;
    const verdict = changeSplitPartVerdict(card, splitPartIndex, id);
    if (!verdict) return;
    await postFor(card, verdict, undefined, remember());
    return;
  }
  if (pickerTarget === 'split-a') evenCats.a = id;
  else if (pickerTarget === 'split-b') evenCats.b = id;
  else customParts[splitPartIndex] && (customParts[splitPartIndex]!.category = id);
  renderSplitRows();
}

async function postDecisionAndReload(body: DecisionBody): Promise<void> {
  if (monthClosed()) {
    showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    const result = await postDecision(body);
    lastUndo = { txId: result.decision.tx_id, expectedRev: result.decision.rev };
    showMessage('');
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

function splitCard(): TxCardJson | undefined {
  if (sheetCard?.kind === 'tx') return sheetCard;
  return pickerCard ?? undefined;
}

function openSplit(): void {
  closeOpenReveal();
  const card = splitCard();
  if (!card) return;
  splitMode = 'even';
  const suggested = verdictCategoryId(activeVerdict(card)) ?? '';
  const extra = extraSplitCategory();
  const draft = initialSplitDraft(suggested, extra, card.tx.chf.amount_cents);
  evenCats = draft.even;
  customParts = draft.parts;
  splitAdd.hidden = true;
  renderSplitRows();
  openSheet(splitEl);
}

function renderSplitRows(): void {
  const card = splitCard();
  splitRows.replaceChildren();
  if (!card) return;
  if (splitMode === 'even') {
    splitStatus.textContent = 'Pick two categories for an even split.';
    const a = document.createElement('button');
    a.type = 'button';
    a.className = 'split-cat press';
    a.textContent = evenCats.a ? categoryLabel(evenCats.a) : 'First category';
    applyCategoryPaint(a, evenCats.a ? paintForCategory(evenCats.a) : null);
    a.addEventListener('click', () => openPicker('split-a', card));
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'split-cat press';
    b.textContent = evenCats.b ? categoryLabel(evenCats.b) : 'Second category';
    applyCategoryPaint(b, evenCats.b ? paintForCategory(evenCats.b) : null);
    b.addEventListener('click', () => openPicker('split-b', card));
    splitRows.append(a, b);
    return;
  }
  const sum = customParts.reduce((n, part) => n + part.amount_cents, 0);
  splitStatus.textContent = `${formatSignedChf(sum)} of ${formatSignedChf(card.tx.chf.amount_cents)}`;
  customParts.forEach((part, i) => {
    const row = document.createElement('div');
    row.className = 'split-row';
    const cat = document.createElement('button');
    cat.type = 'button';
    cat.className = 'split-cat press';
    cat.textContent = part.category ? categoryLabel(part.category) : 'Category';
    applyCategoryPaint(cat, part.category ? paintForCategory(part.category) : null);
    cat.addEventListener('click', () => {
      openPicker('split-part', card, i);
    });
    const amt = document.createElement('input');
    amt.inputMode = 'decimal';
    amt.value = (part.amount_cents / 100).toFixed(2);
    amt.addEventListener('input', () => {
      try {
        customParts[i]!.amount_cents = parseChfToCents(amt.value || '0');
      } catch {
        customParts[i]!.amount_cents = 0;
      }
      const totalAmt = customParts.reduce((n, row) => n + row.amount_cents, 0);
      splitStatus.textContent = `${formatSignedChf(totalAmt)} of ${formatSignedChf(card.tx.chf.amount_cents)}`;
    });
    row.append(cat, amt);
    splitRows.appendChild(row);
  });
}

async function saveSplit(): Promise<void> {
  const card = splitCard();
  if (!card) return;
  if (splitMode === 'even') {
    if (!evenCats.a || !evenCats.b) {
      splitStatus.textContent = 'Pick both categories.';
      return;
    }
    dismissSheet(splitEl);
    await postFor(card, { type: 'split', even: { a: evenCats.a, b: evenCats.b } }, undefined, sheetRemember());
    return;
  }
  if (customParts.some((part) => !part.category)) {
    splitStatus.textContent = 'Every part needs a category.';
    return;
  }
  const sum = customParts.reduce((n, part) => n + part.amount_cents, 0);
  if (sum !== card.tx.chf.amount_cents) {
    splitStatus.textContent = `${formatSignedChf(sum)} of ${formatSignedChf(card.tx.chf.amount_cents)} — must match.`;
    return;
  }
  dismissSheet(splitEl);
  await postFor(card, {
    type: 'split',
    parts: customParts.map((part) => ({ category: part.category, amount_cents: part.amount_cents }))
  }, undefined, sheetRemember());
}

async function excludeCard(): Promise<void> {
  const card = splitCard();
  if (!card) return;
  await postFor(card, { type: 'exclude', reason: 'transfer' }, undefined, sheetRemember());
}

async function openPaybackPicker(): Promise<void> {
  const card = splitCard();
  if (!card) return;
  if (monthClosed()) {
    showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    const result = await listPaybackCandidates(card.tx.id);
    $('payback-title').textContent = result.role === 'outflow' ? 'Link payback' : 'This is a payback';
    renderPaybackList(card, result.role, result.candidates);
    openSheet(paybackEl);
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

function renderPaybackList(
  card: TxCardJson,
  role: 'outflow' | 'repayment',
  candidates: PaybackCandidateJson[]
): void {
  paybackList.replaceChildren();
  if (candidates.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'sheet-copy';
    empty.textContent = 'No matching transactions in the last 60 days.';
    paybackList.appendChild(empty);
    return;
  }
  for (const row of candidates) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'payback-item press';
    const title = document.createElement('div');
    title.className = 'payback-item-title';
    title.textContent = row.tx.merchant_raw;
    const sub = document.createElement('div');
    sub.className = 'payback-item-sub';
    sub.textContent = `${formatBookedOn(row.tx.booked_on)} · ${formatSignedChf(row.tx.chf.amount_cents)}`;
    btn.append(title, sub);
    btn.addEventListener('click', () => void pickPayback(card, role, row));
    paybackList.appendChild(btn);
  }
}

async function pickPayback(
  card: TxCardJson,
  role: 'outflow' | 'repayment',
  row: PaybackCandidateJson
): Promise<void> {
  dismissSheet(paybackEl);
  if (monthClosed()) {
    showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    const body =
      role === 'outflow'
        ? { repayment_tx_id: row.tx.id, outflow_tx_id: card.tx.id }
        : {
            repayment_tx_id: card.tx.id,
            outflow_tx_id: row.tx.id,
            ...(row.outflow_part !== undefined ? { outflow_part: row.outflow_part } : {})
          };
    await postPayback(body);
    lastUndo = null;
    showMessage('');
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function unlinkCurrentPayback(): Promise<void> {
  const card = splitCard();
  if (!card?.payback?.links.length || monthClosed()) {
    if (monthClosed()) showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    for (const link of card.payback.links) {
      await deletePayback(link.id);
    }
    lastUndo = null;
    showMessage('');
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function giftCurrent(): Promise<void> {
  const card = splitCard();
  if (!card?.decision || monthClosed()) {
    if (monthClosed()) showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    const result = await convertToGift({
      tx_id: card.tx.id,
      expected_rev: card.decision.rev
    });
    lastUndo = { txId: result.decision.tx_id, expectedRev: result.decision.rev };
    showMessage('');
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

function openNote(): void {
  const card = splitCard();
  if (!card) return;
  noteText.value = card.decision?.note ?? '';
  openSheet(noteEl);
}

async function saveNote(): Promise<void> {
  const card = splitCard();
  if (!card) return;
  const verdict = confirmVerdict(card);
  if (!verdict) {
    dismissSheet(noteEl);
    openPicker('change', card);
    return;
  }
  dismissSheet(noteEl);
  await postFor(card, verdict, noteText.value, sheetRemember());
}

async function unreviewCard(): Promise<void> {
  const card = splitCard();
  if (!card?.decision || monthClosed()) {
    if (monthClosed()) showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    await undoDecision(card.tx.id, card.decision.rev);
    lastUndo = null;
    showMessage('');
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function ackCurrent(): Promise<void> {
  const card = sheetCard?.kind === 'fixed_flag' ? sheetCard : undefined;
  if (!card || monthClosed()) {
    if (monthClosed()) showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    await ackFlag({ month: card.month, bill_id: card.bill_id, kind: card.flag_kind });
    lastUndo = null;
    await reload();
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function undoLast(): Promise<void> {
  if (!lastUndo || monthClosed()) {
    if (monthClosed()) showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    await undoDecision(lastUndo.txId, lastUndo.expectedRev);
    lastUndo = null;
    showMessage('');
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

function openMarkAll(): void {
  const matches = shownCards();
  const bodies = markAllTxBodies(matches, true);
  const flags = unackedFlags(matches);
  if (bodies.length === 0 && flags.length === 0) {
    showMessage('Nothing shown can be marked reviewed yet.', 'error');
    return;
  }
  const bits: string[] = [];
  if (bodies.length) bits.push(`${bodies.length} transaction${bodies.length === 1 ? '' : 's'} with a category`);
  if (flags.length) bits.push(`${flags.length} fixed-bill flag${flags.length === 1 ? '' : 's'}`);
  const skipped = matches.filter((card) => card.kind === 'tx' && !card.decision && !confirmBody(card, true)).length;
  confirmAllCopy.textContent =
    `Mark ${bits.join(' and ')} as reviewed.` +
    (skipped ? ` ${skipped} still need a category.` : '');
  openSheet(confirmAllEl);
}

async function markAllShown(): Promise<void> {
  const matches = shownCards();
  const bodies = markAllTxBodies(matches, true);
  const flags = unackedFlags(matches);
  dismissSheet(confirmAllEl);
  if (monthClosed()) {
    showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    let last: { txId: string; expectedRev: number } | null = null;
    for (const body of bodies) {
      const result = await postDecision(body);
      last = { txId: result.decision.tx_id, expectedRev: result.decision.rev };
    }
    for (const flag of flags) {
      await ackFlag({ month: flag.month, bill_id: flag.bill_id, kind: flag.flag_kind });
    }
    lastUndo = last;
    showMessage('Marked reviewed.', 'ok');
    await reload();
  } catch (err) {
    handleWriteError(err);
    await reload();
  } finally {
    setBusy(false);
  }
}

async function submitManual(e: Event): Promise<void> {
  e.preventDefault();
  if (monthClosed()) {
    showMessage('This month is closed.', 'error');
    return;
  }
  let amount_cents: number;
  try {
    amount_cents = parseChfToCents($<HTMLInputElement>('manual-amount').value);
  } catch (err) {
    showMessage(err instanceof Error ? err.message : 'Invalid amount', 'error');
    return;
  }
  setBusy(true);
  try {
    const note = $<HTMLInputElement>('manual-note').value.trim();
    await addManualEntry({
      booked_on: $<HTMLInputElement>('manual-date').value,
      merchant_raw: $<HTMLInputElement>('manual-merchant').value,
      amount_cents,
      source: 'twint',
      ...(note ? { description: note } : {})
    });
    showMessage('Saved.', 'ok');
    $<HTMLInputElement>('manual-merchant').value = '';
    $<HTMLInputElement>('manual-amount').value = '';
    $<HTMLInputElement>('manual-note').value = '';
    const monthBody = await listMonths();
    months = monthBody.months;
    fillMonths();
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

function onDetailClick(e: Event): void {
  const target = (e.target as HTMLElement).closest('button');
  if (!target) return;
  const card = sheetCard?.kind === 'tx' ? sheetCard : undefined;
  switch (target.id) {
    case 'btn-confirm':
      if (card) void confirmCard(card);
      break;
    case 'btn-change':
    case 'btn-chip-category':
      if (card) openPicker('change', card);
      break;
    case 'btn-split':
      openSplit();
      break;
    case 'btn-exclude':
      void excludeCard();
      break;
    case 'btn-link-payback':
    case 'btn-this-payback':
      void openPaybackPicker();
      break;
    case 'btn-unlink-payback':
      void unlinkCurrentPayback();
      break;
    case 'btn-gift':
      void giftCurrent();
      break;
    case 'btn-note':
      openNote();
      break;
    case 'btn-unreview':
      void unreviewCard();
      break;
    case 'btn-ack':
      void ackCurrent();
      break;
    default:
      break;
  }
}

document.querySelectorAll<HTMLButtonElement>('.tab-bar .tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.view;
    if (next === 'list' || next === 'summary' || next === 'manual') {
      setView(next);
      if (next === 'list') renderList();
      if (next === 'summary') renderSummary();
    }
  });
});
document.querySelectorAll<HTMLButtonElement>('.chips .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.filter;
    if (next !== 'open' && next !== 'flags') return;
    listFilter = listFilter === next ? 'all' : next;
    paintFilterChips();
    renderList();
  });
});
monthEl.addEventListener('change', () => {
  lastUndo = null;
  void reload();
});
markAllEl.addEventListener('click', () => openMarkAll());
undoEl.addEventListener('click', () => void undoLast());
refreshEl.append(createLucideIcon('refresh-cw'));
refreshEl.addEventListener('click', () => void runRefresh());
detailActions.addEventListener('click', onDetailClick);
detailBody.addEventListener('click', onDetailClick);
pickerSearch.addEventListener('input', () => renderPicker(pickerSearch.value));
$('split-even').addEventListener('click', () => {
  splitMode = 'even';
  splitAdd.hidden = true;
  renderSplitRows();
});
$('split-custom').addEventListener('click', () => {
  splitMode = 'custom';
  splitAdd.hidden = false;
  renderSplitRows();
});
splitAdd.addEventListener('click', () => {
  customParts.push({ category: extraSplitCategory(), amount_cents: 0 });
  renderSplitRows();
});
$('split-save').addEventListener('click', () => void saveSplit());
$('note-save').addEventListener('click', () => void saveNote());
$('confirm-all-cancel').addEventListener('click', () => dismissSheet(confirmAllEl));
$('confirm-all-ok').addEventListener('click', () => void markAllShown());
$('manual-form').addEventListener('submit', (e) => void submitManual(e));
$<HTMLInputElement>('manual-date').value = new Date().toISOString().slice(0, 10);

for (const id of ['detail', 'picker', 'split', 'note', 'confirm-all', 'payback']) {
  pullDownToClose($<HTMLDialogElement>(id));
}
followKeyboard();

detailEl.addEventListener('close', () => {
  if (!pickerEl.open && !splitEl.open && !noteEl.open) sheetCard = null;
});

async function runRefresh(): Promise<void> {
  if (refreshEl.classList.contains('is-spinning')) return;
  refreshEl.classList.add('is-spinning');
  try {
    await refreshToNewestBuild({
      getRegistration: async () => {
        if (!('serviceWorker' in navigator)) return undefined;
        return navigator.serviceWorker.getRegistration();
      },
      onControllerChange: (handler) => {
        navigator.serviceWorker.addEventListener('controllerchange', handler, { once: true });
      },
      reload: () => {
        location.reload();
      }
    });
  } catch {
    location.reload();
  }
}

function registerServiceWorker(): void {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  const toast = $<HTMLButtonElement>('sw-update');
  let pending: ServiceWorker | null = null;
  const offerReload = (worker: ServiceWorker): void => {
    if (!navigator.serviceWorker.controller) return;
    pending = worker;
    toast.hidden = false;
  };
  toast.addEventListener('click', () => {
    toast.hidden = true;
    pending?.postMessage('skipWaiting');
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (pending) location.reload();
  });
  void navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((reg) => {
      if (reg.waiting) offerReload(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed') offerReload(worker);
        });
      });
    })
    .catch(() => {});
}

void load().catch((err) => {
  showMessage(err instanceof Error ? err.message : 'Failed to load', 'error');
});
registerServiceWorker();
