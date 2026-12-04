import {
  ackFlag,
  addManualEntry,
  getProgress,
  getQueue,
  isMonthClosedError,
  listCategories,
  listMonths,
  postDecision,
  undoDecision,
  type CardJson,
  type Category,
  type DecisionBody,
  type FlagCardJson,
  type MonthRow,
  type QueueMode,
  type TxCardJson,
  type VerdictJson
} from './api.js';
import {
  avatarTone,
  formatBookedOn,
  formatConfidence,
  formatDayHeading,
  formatRate,
  merchantInitials,
  sourceLabel
} from './format.js';
import { formatAmountNumber, formatChf, formatMoney, parseChfToCents } from './money.js';
import { bindSwipe, flyOff } from './motion.js';
import { filterCards, groupByDay, summariseMonth, type ListFilter } from './summary.js';

type View = 'review' | 'list' | 'summary' | 'manual';
type PickerTarget = 'change' | 'split-a' | 'split-b' | 'split-part';

const monthEl = $<HTMLSelectElement>('month');
const modeEl = $<HTMLSelectElement>('mode');
const modeField = $('mode-field');
const progressEl = $('progress');
const progressFill = $('progress-fill');
const closedEl = $('closed');
const messageEl = $('message');
const undoEl = $<HTMLButtonElement>('undo');
const titleEl = $('title');
const cardContainer = $('card-container');
const listEl = $('list');
const summaryEl = $('summary');
const searchEl = $<HTMLInputElement>('search');
const pickerEl = $('picker');
const pickerList = $('picker-list');
const pickerSearch = $<HTMLInputElement>('picker-search');
const splitEl = $('split');
const splitRows = $('split-rows');
const splitStatus = $('split-status');
const splitAdd = $<HTMLButtonElement>('split-add');
const noteEl = $('note');
const noteText = $<HTMLTextAreaElement>('note-text');

const views: Record<View, HTMLElement> = {
  review: $('review-view'),
  list: $('list-view'),
  summary: $('summary-view'),
  manual: $('manual-view')
};

const titles: Record<View, string> = {
  review: 'Review',
  list: 'All cards',
  summary: 'Month',
  manual: 'Twint'
};

let months: MonthRow[] = [];
let categories: Category[] = [];
let cards: CardJson[] = [];
let listCards: CardJson[] = [];
let index = 0;
let view: View = 'review';
let listFilter: ListFilter = 'all';
let lastUndo: { txId: string; expectedRev: number } | null = null;
let pickerTarget: PickerTarget = 'change';
let splitPartIndex = 0;
let splitMode: 'even' | 'custom' = 'even';
let evenCats: { a: string; b: string } = { a: '', b: '' };
let customParts: Array<{ category: string; amount_cents: number }> = [];
let currentCardEl: HTMLElement | null = null;
let unbindSwipe: (() => void) | null = null;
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

function selectedMode(): QueueMode {
  return modeEl.value === 'open' ? 'open' : 'full';
}

function currentMonth(): MonthRow | undefined {
  return months.find((row) => row.ym === selectedYm());
}

function monthClosed(): boolean {
  return currentMonth()?.state === 'closed';
}

function remember(): boolean {
  const el = document.getElementById('just-one');
  return !(el instanceof HTMLInputElement && el.checked);
}

function categoryLabel(id: string): string {
  const cat = categories.find((row) => row.id === id);
  return cat ? `${cat.group} / ${cat.leaf}` : id;
}

function verdictLabel(verdict: VerdictJson | null | undefined): string {
  if (!verdict || verdict.type === 'none') return 'Uncategorised';
  if (verdict.type === 'category') return categoryLabel(verdict.category);
  if (verdict.type === 'exclude') return `Exclude · ${verdict.reason}`;
  return verdict.parts.map((part) => `${categoryLabel(part.category)} ${formatChf(part.amount_cents)}`).join(' + ');
}

function currentTx(): TxCardJson | undefined {
  const card = cards[index];
  return card?.kind === 'tx' ? card : undefined;
}

function currentFlag(): FlagCardJson | undefined {
  const card = cards[index];
  return card?.kind === 'fixed_flag' ? card : undefined;
}

function expectedRev(card: TxCardJson): number {
  return card.decision?.rev ?? 0;
}

function showMessage(text: string, kind: 'error' | 'ok' | '' = ''): void {
  messageEl.hidden = !text;
  messageEl.textContent = text;
  messageEl.className = `banner ${kind}`.trim();
}

function applyDisabled(): void {
  const closed = monthClosed();
  const writes = closed || busy;
  const tx = currentTx();
  const canConfirm = Boolean(tx && (tx.decision || tx.suggestion.verdict.type !== 'none'));
  const ids = [
    'btn-confirm',
    'btn-change',
    'btn-split',
    'btn-exclude',
    'btn-note',
    'btn-ack',
    'undo',
    'note-save',
    'split-save',
    'btn-chip-category'
  ];
  for (const id of ids) {
    const btn = document.getElementById(id);
    if (btn instanceof HTMLButtonElement) btn.disabled = writes;
  }
  const confirm = document.getElementById('btn-confirm');
  if (confirm instanceof HTMLButtonElement) confirm.disabled = writes || !canConfirm;
  const ack = document.getElementById('btn-ack');
  if (ack instanceof HTMLButtonElement) ack.disabled = writes || Boolean(currentFlag()?.ack);
  undoEl.disabled = writes || lastUndo === null;
  const submit = document.querySelector<HTMLButtonElement>('#manual-form button[type="submit"]');
  if (submit) submit.disabled = writes;
  const justOne = document.getElementById('just-one');
  if (justOne instanceof HTMLInputElement) justOne.disabled = writes;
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
  view = next;
  titleEl.textContent = titles[next];
  for (const [name, el] of Object.entries(views)) el.hidden = name !== next;
  document.querySelectorAll<HTMLButtonElement>('.tab-bar .tab').forEach((btn) => {
    const on = btn.dataset.view === next;
    btn.classList.toggle('active', on);
    if (on) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  modeField.hidden = next !== 'review';
}

function flagChips(card: TxCardJson): string[] {
  const flags = [...card.suggestion.flags];
  if (card.decision) flags.push('reviewed');
  if (card.tx.pending) flags.push('pending');
  return flags;
}

function avatarEl(name: string, key: string, large = false): HTMLElement {
  const node = document.createElement('div');
  node.className = `avatar avatar-${avatarTone(key)}${large ? ' avatar-lg' : ''}`;
  node.textContent = merchantInitials(name);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function appendFlags(parent: HTMLElement, flags: string[]): void {
  if (flags.length === 0) return;
  const wrap = document.createElement('div');
  wrap.className = 'flags';
  for (const flag of flags) {
    const chip = document.createElement('span');
    chip.className = flag === 'fx_missing' || flag === 'fixed_changed' ? 'flag warn' : 'flag';
    chip.textContent = flag.replaceAll('_', ' ');
    wrap.appendChild(chip);
  }
  parent.appendChild(wrap);
}

function fxLine(card: TxCardJson): string {
  const original = card.tx.original;
  if (original.currency === 'CHF') return '';
  const amount = formatMoney(original.amount_cents, original.currency);
  if (card.tx.chf.status === 'fx_missing' || !card.tx.chf.fx) return `${amount} · rate missing`;
  const rate = formatRate(card.tx.chf.fx.rate);
  return rate ? `${amount} at ${rate}` : amount;
}

function categoryIdOf(verdict: VerdictJson): string {
  if (verdict.type === 'category') return verdict.category;
  return '';
}

function renderTxCard(card: TxCardJson): HTMLElement {
  const node = document.createElement('article');
  node.className = 'card review-card card-enter';
  const face = document.createElement('div');
  face.className = 'card-face';
  const accept = document.createElement('div');
  accept.className = 'swipe-stamp accept';
  accept.textContent = 'Confirm';
  const skip = document.createElement('div');
  skip.className = 'swipe-stamp skip';
  skip.textContent = 'Skip';
  const head = document.createElement('div');
  head.className = 'card-head';
  const ident = document.createElement('div');
  ident.className = 'card-id';
  const merchant = document.createElement('div');
  merchant.className = 'card-merchant';
  merchant.textContent = card.tx.merchant_raw;
  const meta = document.createElement('div');
  meta.className = 'card-meta';
  meta.textContent = `${formatBookedOn(card.tx.booked_on)} · ${sourceLabel(card.tx.source)}`;
  ident.append(merchant, meta);
  head.append(avatarEl(card.tx.merchant_raw, card.tx.merchant_key, true), ident);

  const amount = document.createElement('div');
  amount.className = 'amount';
  const ccy = document.createElement('span');
  ccy.className = 'amount-ccy';
  ccy.textContent = 'CHF';
  const num = document.createElement('span');
  num.className = 'amount-num';
  num.textContent = formatAmountNumber(card.tx.chf.amount_cents);
  amount.append(ccy, num);

  face.append(accept, skip, head, amount);
  const fx = fxLine(card);
  if (fx) {
    const line = document.createElement('div');
    line.className = 'card-fx';
    line.textContent = fx;
    face.appendChild(line);
  }

  const verdict = card.decision?.verdict ?? card.suggestion.verdict;
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.id = 'btn-chip-category';
  chip.className = `chip-cat press${verdict.type === 'none' ? ' none' : ''}`;
  chip.textContent = verdict.type === 'none' ? 'Pick a category' : verdictLabel(verdict);
  chip.title = card.decision ? 'Saved on this card' : 'Suggested — tap to change';
  face.appendChild(chip);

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
  face.appendChild(why);
  appendFlags(face, flagChips(card));

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const rememberLabel = document.createElement('label');
  rememberLabel.className = 'remember';
  const justOne = document.createElement('input');
  justOne.type = 'checkbox';
  justOne.id = 'just-one';
  rememberLabel.append(justOne, document.createTextNode('Just this one'));
  actions.appendChild(rememberLabel);
  actions.append(
    actionButton('btn-confirm', 'Confirm', 'btn-primary'),
    actionButton('btn-change', 'Change', 'btn-secondary span-2'),
    actionButton('btn-split', 'Split', 'btn-ghost'),
    actionButton('btn-exclude', 'Exclude', 'btn-ghost'),
    actionButton('btn-note', 'Note', 'btn-ghost'),
    actionButton('btn-skip', 'Skip', 'btn-warn')
  );
  node.append(face, actions);
  return node;
}

function renderFlagCard(card: FlagCardJson, interactive: boolean): HTMLElement {
  if (!interactive) return renderFlagRow(card);
  const node = document.createElement('article');
  node.className = 'card review-card card-enter';
  const kind = card.flag_kind === 'missing' ? 'Missing fixed bill' : 'Fixed bill amount changed';
  const head = document.createElement('div');
  head.className = 'card-head';
  const ident = document.createElement('div');
  ident.className = 'card-id';
  const merchant = document.createElement('div');
  merchant.className = 'card-merchant';
  merchant.textContent = kind;
  const meta = document.createElement('div');
  meta.className = 'card-meta';
  meta.textContent = `${card.month} · ${card.bill_id}`;
  ident.append(merchant, meta);
  head.append(avatarEl(card.bill_id, card.bill_id, true), ident);
  const why = document.createElement('div');
  why.className = 'why';
  const whyText = document.createElement('span');
  whyText.className = 'why-text';
  whyText.textContent = card.ack
    ? `Acknowledged ${card.ack.decided_at ?? ''}`.trim()
    : 'Needs an ack before close.';
  why.appendChild(whyText);
  const actions = document.createElement('div');
  actions.className = 'card-actions';
  actions.append(actionButton('btn-ack', 'Ack', 'btn-primary'), actionButton('btn-flag-skip', 'Skip', 'btn-warn'));
  node.append(head, merchant, meta, why, actions);
  return node;
}

function actionButton(id: string, label: string, className: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = id;
  btn.className = `btn ${className} press`;
  btn.textContent = label;
  return btn;
}

function renderListTx(card: TxCardJson): HTMLElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'row press';
  const verdict = card.decision?.verdict ?? card.suggestion.verdict;
  const body = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'row-title';
  title.textContent = card.tx.merchant_raw;
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  sub.textContent = `${verdictLabel(verdict)} · ${sourceLabel(card.tx.source)}`;
  body.append(title, sub);
  const amt = document.createElement('div');
  amt.className = 'row-amt';
  amt.textContent = formatChf(card.tx.chf.amount_cents);
  node.append(avatarEl(card.tx.merchant_raw, card.tx.merchant_key), body, amt);
  return node;
}

function renderFlagRow(card: FlagCardJson): HTMLElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'row press';
  const kind = card.flag_kind === 'missing' ? 'Missing fixed bill' : 'Amount changed';
  const body = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'row-title';
  title.textContent = kind;
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  sub.textContent = `${card.bill_id} · ${card.ack ? 'Acknowledged' : 'Needs ack'}`;
  body.append(title, sub);
  node.append(avatarEl(card.bill_id, card.bill_id), body);
  return node;
}

function renderReview(): void {
  unbindSwipe?.();
  unbindSwipe = null;
  currentCardEl = null;
  cardContainer.replaceChildren();
  closedEl.hidden = !monthClosed();
  undoEl.hidden = lastUndo === null;
  const card = cards[index];
  if (!card) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = '<h2>All caught up</h2><p>No more cards in this queue.</p>';
    const toList = document.createElement('button');
    toList.type = 'button';
    toList.className = 'btn btn-secondary press';
    toList.textContent = 'See the full list';
    toList.addEventListener('click', () => {
      setView('list');
      renderList();
    });
    empty.appendChild(toList);
    cardContainer.appendChild(empty);
    applyDisabled();
    return;
  }
  if (card.kind === 'tx') {
    const node = renderTxCard(card);
    cardContainer.appendChild(node);
    currentCardEl = node;
    const face = node.querySelector<HTMLElement>('.card-face');
    if (face) {
      unbindSwipe = bindSwipe({
        card: node,
        handle: face,
        onAccept: () => void confirmCard(true),
        onSkip: () => void skipCard(true)
      });
    }
  } else {
    cardContainer.appendChild(renderFlagCard(card, true));
  }
  applyDisabled();
}

function renderList(): void {
  const matches = filterCards(listCards, searchEl.value, listFilter);
  listEl.replaceChildren();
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
      const node = card.kind === 'tx' ? renderListTx(card) : renderFlagRow(card);
      node.addEventListener('click', () => void openCard(card));
      wrap.appendChild(node);
    }
    listEl.appendChild(wrap);
  }
}

function renderSummary(): void {
  const summary = summariseMonth(listCards, categories);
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
    bar.appendChild(fill);
    item.append(name, amt, bar);
    list.appendChild(item);
  }
  summaryEl.appendChild(list);
}

async function openCard(card: CardJson): Promise<void> {
  const jump = (): void => {
    const at = cards.findIndex((row) => sameCard(row, card));
    if (at >= 0) index = at;
    setView('review');
    renderReview();
  };
  if (cards.some((row) => sameCard(row, card))) {
    jump();
    return;
  }
  if (selectedMode() === 'open') {
    modeEl.value = 'full';
    await reload();
  }
  jump();
}

function sameCard(a: CardJson, b: CardJson): boolean {
  if (a.kind === 'tx' && b.kind === 'tx') return a.tx.id === b.tx.id;
  if (a.kind === 'fixed_flag' && b.kind === 'fixed_flag') {
    return a.bill_id === b.bill_id && a.flag_kind === b.flag_kind;
  }
  return false;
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
  const left = Math.max(0, cards.length - index);
  progressEl.textContent =
    total === 0 ? 'No cards yet' : `${decided} of ${total} decided · ${left} in queue`;
  progressFill.style.width = `${total === 0 ? 0 : Math.round((decided / total) * 100)}%`;
}

async function reload(): Promise<void> {
  const ym = selectedYm();
  if (!ym) {
    cards = [];
    listCards = [];
    decided = 0;
    total = 0;
    paintProgress();
    renderReview();
    renderList();
    renderSummary();
    return;
  }
  localStorage.setItem('reviewMonth', ym);
  localStorage.setItem('reviewMode', selectedMode());
  const [queue, full, prog] = await Promise.all([
    getQueue(ym, selectedMode()),
    getQueue(ym, 'full'),
    getProgress(ym)
  ]);
  cards = queue.cards;
  listCards = full.cards;
  decided = prog.decided;
  total = prog.total;
  if (index > cards.length) index = cards.length;
  paintProgress();
  renderReview();
  renderList();
  renderSummary();
}

async function load(): Promise<void> {
  const [monthBody, catBody] = await Promise.all([listMonths(), listCategories()]);
  months = monthBody.months;
  categories = catBody.categories.filter((row) => row.active);
  const saved = localStorage.getItem('reviewMonth');
  const fromUrl = new URLSearchParams(location.search).get('month');
  monthEl.value = fromUrl || saved || months.at(-1)?.ym || ymNow();
  const savedMode = localStorage.getItem('reviewMode');
  modeEl.value = savedMode === 'open' ? 'open' : 'full';
  fillMonths();
  if (fromUrl || saved) monthEl.value = fromUrl || saved || monthEl.value;
  await reload();
}

function decisionVerdict(card: TxCardJson): DecisionBody['verdict'] | null {
  const source = card.decision?.verdict ?? card.suggestion.verdict;
  if (source.type === 'none') return null;
  if (source.type === 'category') return { type: 'category', category: source.category };
  if (source.type === 'exclude') {
    const reason = source.reason;
    if (reason === 'transfer' || reason === 'card-payment' || reason === 'top-up' || reason === 'other') {
      return { type: 'exclude', reason };
    }
    return { type: 'exclude', reason: 'other' };
  }
  return {
    type: 'split',
    parts: source.parts.map((part) => ({ category: part.category, amount_cents: part.amount_cents }))
  };
}

async function postFor(card: TxCardJson, verdict: DecisionBody['verdict'], note?: string): Promise<void> {
  if (monthClosed()) {
    showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    const body: DecisionBody = {
      tx_id: card.tx.id,
      expected_rev: expectedRev(card),
      verdict,
      remember: remember()
    };
    if (note !== undefined) body.note = note;
    const result = await postDecision(body);
    lastUndo = { txId: result.decision.tx_id, expectedRev: result.decision.rev };
    showMessage('');
    if (selectedMode() === 'full') index += 1;
    await reload();
  } catch (err) {
    if (currentCardEl) {
      currentCardEl.style.transform = '';
      currentCardEl.style.opacity = '';
      currentCardEl.classList.remove('hint-right', 'hint-left', 'swiping');
    }
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function confirmCard(fromSwipe = false): Promise<void> {
  const card = currentTx();
  if (!card) return;
  const verdict = decisionVerdict(card);
  if (!verdict) {
    if (fromSwipe && currentCardEl) {
      currentCardEl.style.transform = '';
      currentCardEl.style.opacity = '';
      currentCardEl.classList.remove('hint-right', 'hint-left', 'swiping');
    }
    openPicker('change');
    return;
  }
  if (fromSwipe && currentCardEl) currentCardEl.style.opacity = '0';
  await postFor(card, verdict);
}

async function skipCard(fromSwipe = false): Promise<void> {
  if (!fromSwipe && currentCardEl) await flyOff(currentCardEl, -1);
  index += 1;
  renderReview();
  paintProgress();
}

function openPicker(target: PickerTarget): void {
  pickerTarget = target;
  pickerSearch.value = '';
  $('picker-title').textContent = target === 'change' ? 'Choose category' : 'Split category';
  renderPicker('');
  pickerEl.hidden = false;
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
    name.textContent = group;
    wrap.appendChild(name);
    for (const cat of cats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'category-item press';
      btn.textContent = cat.leaf;
      btn.addEventListener('click', () => void selectCategory(cat.id));
      wrap.appendChild(btn);
    }
    pickerList.appendChild(wrap);
  }
}

async function selectCategory(id: string): Promise<void> {
  pickerEl.hidden = true;
  if (pickerTarget === 'change') {
    const card = currentTx();
    if (!card) return;
    await postFor(card, { type: 'category', category: id });
    return;
  }
  if (pickerTarget === 'split-a') evenCats.a = id;
  else if (pickerTarget === 'split-b') evenCats.b = id;
  else customParts[splitPartIndex] && (customParts[splitPartIndex]!.category = id);
  renderSplitRows();
}

function openSplit(): void {
  const card = currentTx();
  if (!card) return;
  splitMode = 'even';
  const suggested = categoryIdOf(card.decision?.verdict ?? card.suggestion.verdict);
  evenCats = { a: suggested, b: '' };
  customParts = [
    { category: suggested, amount_cents: Math.trunc(card.tx.chf.amount_cents / 2) },
    { category: '', amount_cents: card.tx.chf.amount_cents - Math.trunc(card.tx.chf.amount_cents / 2) }
  ];
  splitAdd.hidden = true;
  renderSplitRows();
  splitEl.hidden = false;
}

function renderSplitRows(): void {
  const card = currentTx();
  splitRows.replaceChildren();
  if (!card) return;
  if (splitMode === 'even') {
    splitStatus.textContent = 'Pick two categories for an even split.';
    const a = document.createElement('button');
    a.type = 'button';
    a.className = 'split-cat press';
    a.textContent = evenCats.a ? categoryLabel(evenCats.a) : 'First category';
    a.addEventListener('click', () => openPicker('split-a'));
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'split-cat press';
    b.textContent = evenCats.b ? categoryLabel(evenCats.b) : 'Second category';
    b.addEventListener('click', () => openPicker('split-b'));
    splitRows.append(a, b);
    return;
  }
  const sum = customParts.reduce((n, part) => n + part.amount_cents, 0);
  splitStatus.textContent = `${formatChf(sum)} of ${formatChf(card.tx.chf.amount_cents)}`;
  customParts.forEach((part, i) => {
    const row = document.createElement('div');
    row.className = 'split-row';
    const cat = document.createElement('button');
    cat.type = 'button';
    cat.className = 'split-cat press';
    cat.textContent = part.category ? categoryLabel(part.category) : 'Category';
    cat.addEventListener('click', () => {
      splitPartIndex = i;
      openPicker('split-part');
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
      splitStatus.textContent = `${formatChf(totalAmt)} of ${formatChf(card.tx.chf.amount_cents)}`;
    });
    row.append(cat, amt);
    splitRows.appendChild(row);
  });
}

async function saveSplit(): Promise<void> {
  const card = currentTx();
  if (!card) return;
  if (splitMode === 'even') {
    if (!evenCats.a || !evenCats.b) {
      splitStatus.textContent = 'Pick both categories.';
      return;
    }
    splitEl.hidden = true;
    await postFor(card, { type: 'split', even: { a: evenCats.a, b: evenCats.b } });
    return;
  }
  if (customParts.some((part) => !part.category)) {
    splitStatus.textContent = 'Every part needs a category.';
    return;
  }
  const sum = customParts.reduce((n, part) => n + part.amount_cents, 0);
  if (sum !== card.tx.chf.amount_cents) {
    splitStatus.textContent = `${formatChf(sum)} of ${formatChf(card.tx.chf.amount_cents)} — must match.`;
    return;
  }
  splitEl.hidden = true;
  await postFor(card, {
    type: 'split',
    parts: customParts.map((part) => ({ category: part.category, amount_cents: part.amount_cents }))
  });
}

async function excludeCard(): Promise<void> {
  const card = currentTx();
  if (!card) return;
  await postFor(card, { type: 'exclude', reason: 'transfer' });
}

function openNote(): void {
  const card = currentTx();
  if (!card) return;
  noteText.value = card.decision?.note ?? '';
  noteEl.hidden = false;
}

async function saveNote(): Promise<void> {
  const card = currentTx();
  if (!card) return;
  let verdict = decisionVerdict(card);
  if (!verdict) {
    noteEl.hidden = true;
    openPicker('change');
    return;
  }
  noteEl.hidden = true;
  await postFor(card, verdict, noteText.value);
}

async function ackCurrent(): Promise<void> {
  const card = currentFlag();
  if (!card || monthClosed()) {
    if (monthClosed()) showMessage('This month is closed.', 'error');
    return;
  }
  setBusy(true);
  try {
    await ackFlag({ month: card.month, bill_id: card.bill_id, kind: card.flag_kind });
    lastUndo = null;
    if (selectedMode() === 'full') index += 1;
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

function onCardClick(e: Event): void {
  const target = (e.target as HTMLElement).closest('button');
  if (!target) return;
  switch (target.id) {
    case 'btn-confirm':
      void confirmCard();
      break;
    case 'btn-change':
    case 'btn-chip-category':
      openPicker('change');
      break;
    case 'btn-split':
      openSplit();
      break;
    case 'btn-exclude':
      void excludeCard();
      break;
    case 'btn-note':
      openNote();
      break;
    case 'btn-skip':
    case 'btn-flag-skip':
      void skipCard();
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
    if (next === 'review' || next === 'list' || next === 'summary' || next === 'manual') {
      setView(next);
      if (next === 'list') renderList();
      if (next === 'summary') renderSummary();
    }
  });
});
document.querySelectorAll<HTMLButtonElement>('.chips .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.filter;
    if (next === 'all' || next === 'open' || next === 'reviewed' || next === 'flags') {
      listFilter = next;
      document.querySelectorAll('.chips .chip').forEach((chip) => {
        chip.classList.toggle('active', chip === btn);
      });
      renderList();
    }
  });
});
cardContainer.addEventListener('click', onCardClick);
monthEl.addEventListener('change', () => {
  index = 0;
  lastUndo = null;
  void reload();
});
modeEl.addEventListener('change', () => {
  index = 0;
  void reload();
});
searchEl.addEventListener('input', () => renderList());
undoEl.addEventListener('click', () => void undoLast());
pickerEl.addEventListener('click', (e) => {
  if (e.target === pickerEl) pickerEl.hidden = true;
});
$('picker-close').addEventListener('click', () => {
  pickerEl.hidden = true;
});
pickerSearch.addEventListener('input', () => renderPicker(pickerSearch.value));
splitEl.addEventListener('click', (e) => {
  if (e.target === splitEl) splitEl.hidden = true;
});
$('split-close').addEventListener('click', () => {
  splitEl.hidden = true;
});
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
  customParts.push({ category: '', amount_cents: 0 });
  renderSplitRows();
});
$('split-save').addEventListener('click', () => void saveSplit());
noteEl.addEventListener('click', (e) => {
  if (e.target === noteEl) noteEl.hidden = true;
});
$('note-close').addEventListener('click', () => {
  noteEl.hidden = true;
});
$('note-save').addEventListener('click', () => void saveNote());
$('manual-form').addEventListener('submit', (e) => void submitManual(e));
$<HTMLInputElement>('manual-date').value = new Date().toISOString().slice(0, 10);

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
