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
import { formatChf, parseChfToCents } from './money.js';

type View = 'review' | 'list' | 'manual';
type PickerTarget = 'change' | 'split-a' | 'split-b' | 'split-part';

const monthEl = $<HTMLSelectElement>('month');
const modeEl = $<HTMLSelectElement>('mode');
const progressEl = $('progress');
const closedEl = $('closed');
const messageEl = $('message');
const undoEl = $<HTMLButtonElement>('undo');
const titleEl = $('title');
const cardContainer = $('card-container');
const txActions = $('tx-actions');
const flagActions = $('flag-actions');
const listEl = $('list');
const searchEl = $<HTMLInputElement>('search');
const justOneEl = $<HTMLInputElement>('just-one');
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
  manual: $('manual-view')
};

let months: MonthRow[] = [];
let categories: Category[] = [];
let cards: CardJson[] = [];
let listCards: CardJson[] = [];
let index = 0;
let view: View = 'review';
let lastUndo: { txId: string; expectedRev: number } | null = null;
let pickerTarget: PickerTarget = 'change';
let splitPartIndex = 0;
let splitMode: 'even' | 'custom' = 'even';
let evenCats: { a: string; b: string } = { a: '', b: '' };
let customParts: Array<{ category: string; amount_cents: number }> = [];
let touchStartX = 0;
let touchStartY = 0;
let currentCardEl: HTMLElement | null = null;
let busy = false;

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
  return !justOneEl.checked;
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
    'split-save'
  ];
  for (const id of ids) {
    const btn = document.getElementById(id);
    if (btn instanceof HTMLButtonElement) btn.disabled = writes;
  }
  const confirm = $<HTMLButtonElement>('btn-confirm');
  confirm.disabled = writes || !canConfirm;
  $<HTMLButtonElement>('btn-ack').disabled = writes || Boolean(currentFlag()?.ack);
  undoEl.disabled = writes || lastUndo === null;
  const submit = document.querySelector<HTMLButtonElement>('#manual-form button[type="submit"]');
  if (submit) submit.disabled = writes;
  justOneEl.disabled = writes;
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
  titleEl.textContent = next === 'review' ? 'Review' : next === 'list' ? 'All cards' : 'Twint';
  for (const [name, el] of Object.entries(views)) el.hidden = name !== next;
  document.querySelectorAll<HTMLButtonElement>('.nav button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === next);
  });
  document.body.style.paddingBottom =
    next === 'review' ? 'calc(200px + env(safe-area-inset-bottom))' : 'calc(24px + env(safe-area-inset-bottom))';
}

function flagChips(card: TxCardJson): string[] {
  const flags = [...card.suggestion.flags];
  if (card.decision) flags.push('reviewed');
  if (card.tx.pending) flags.push('pending');
  return flags;
}

function renderTxCard(card: TxCardJson, interactive: boolean): HTMLElement {
  const node = document.createElement('div');
  node.className = interactive ? 'card' : 'card list-card';
  const current = card.decision ? verdictLabel(card.decision.verdict) : verdictLabel(card.suggestion.verdict);
  const role = card.decision ? 'Current' : 'Suggested';
  const fx =
    card.tx.original.currency !== 'CHF'
      ? `${formatChf(card.tx.original.amount_cents).replace('CHF', card.tx.original.currency)}`
      : '';
  appendText(node, 'div', 'card-date', card.tx.booked_on);
  appendText(node, 'div', 'card-merchant', card.tx.merchant_raw);
  appendText(node, 'div', 'card-source', card.tx.source);
  appendText(node, 'div', 'card-amount', formatChf(card.tx.chf.amount_cents));
  if (fx) appendText(node, 'div', 'card-fx', fx);
  appendText(node, 'div', 'card-category', `${role}: ${current}`);
  appendText(node, 'div', 'card-explain', card.explanation);
  const flags = flagChips(card);
  if (flags.length) {
    const wrap = document.createElement('div');
    wrap.className = 'flags';
    for (const flag of flags) {
      const chip = document.createElement('span');
      chip.className = flag === 'reviewed' ? 'flag quiet' : 'flag';
      chip.textContent = flag.replaceAll('_', ' ');
      wrap.appendChild(chip);
    }
    node.appendChild(wrap);
  }
  return node;
}

function renderFlagCard(card: FlagCardJson): HTMLElement {
  const node = document.createElement('div');
  node.className = 'card';
  const kind = card.flag_kind === 'missing' ? 'Missing fixed bill' : 'Fixed bill amount changed';
  appendText(node, 'div', 'card-date', card.month);
  appendText(node, 'div', 'card-merchant', kind);
  appendText(node, 'div', 'card-category', card.bill_id);
  appendText(
    node,
    'div',
    'card-explain',
    card.ack ? `Acknowledged ${card.ack.decided_at ?? ''}`.trim() : 'Needs an ack before close.'
  );
  return node;
}

function appendText(parent: HTMLElement, tag: string, className: string, text: string): void {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.appendChild(node);
}

function bindSwipe(card: HTMLElement): void {
  currentCardEl = card;
  card.addEventListener('touchstart', (e) => {
    touchStartX = e.touches[0]?.clientX ?? 0;
    touchStartY = e.touches[0]?.clientY ?? 0;
  }, { passive: true });
  card.addEventListener('touchmove', (e) => {
    if (!touchStartX) return;
    const x = e.touches[0]?.clientX ?? 0;
    const y = e.touches[0]?.clientY ?? 0;
    const dx = x - touchStartX;
    const dy = y - touchStartY;
    if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
      e.preventDefault();
      card.classList.add('swiping');
      card.style.transform = `translateX(${dx}px) rotate(${dx / 20}deg)`;
      card.style.opacity = String(1 - Math.abs(dx) / 400);
    }
  }, { passive: false });
  card.addEventListener('touchend', (e) => {
    if (!touchStartX) return;
    const dx = (e.changedTouches[0]?.clientX ?? 0) - touchStartX;
    card.classList.remove('swiping');
    if (dx > 100) {
      void confirmCard(true);
    } else if (dx < -100) {
      skipCard();
    } else {
      card.style.transform = '';
      card.style.opacity = '';
    }
    touchStartX = 0;
    touchStartY = 0;
  }, { passive: true });
}

function renderReview(): void {
  cardContainer.replaceChildren();
  const card = cards[index];
  closedEl.hidden = !monthClosed();
  undoEl.hidden = lastUndo === null;
  if (!card) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = '<h2>All done</h2><p>No more cards in this queue.</p>';
    cardContainer.appendChild(empty);
    txActions.hidden = true;
    flagActions.hidden = true;
    return;
  }
  if (card.kind === 'tx') {
    const node = renderTxCard(card, true);
    cardContainer.appendChild(node);
    bindSwipe(node);
    txActions.hidden = false;
    flagActions.hidden = true;
  } else {
    cardContainer.appendChild(renderFlagCard(card));
    txActions.hidden = true;
    flagActions.hidden = false;
  }
  applyDisabled();
}

function renderList(): void {
  const q = searchEl.value.trim().toLowerCase();
  const matches = listCards.filter((card) => cardMatches(card, q));
  listEl.replaceChildren();
  if (matches.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No cards match.';
    listEl.appendChild(empty);
    return;
  }
  for (const card of matches) {
    const node = card.kind === 'tx' ? renderTxCard(card, false) : renderFlagCard(card);
    node.addEventListener('click', () => {
      const at = cards.findIndex((row) => sameCard(row, card));
      if (at >= 0) {
        index = at;
        setView('review');
        renderReview();
      }
    });
    listEl.appendChild(node);
  }
}

function sameCard(a: CardJson, b: CardJson): boolean {
  if (a.kind === 'tx' && b.kind === 'tx') return a.tx.id === b.tx.id;
  if (a.kind === 'fixed_flag' && b.kind === 'fixed_flag') {
    return a.bill_id === b.bill_id && a.flag_kind === b.flag_kind;
  }
  return false;
}

function cardMatches(card: CardJson, q: string): boolean {
  if (!q) return true;
  if (card.kind === 'fixed_flag') {
    return `${card.bill_id} ${card.flag_kind} ${card.month}`.toLowerCase().includes(q);
  }
  return `${card.tx.booked_on} ${card.tx.merchant_raw} ${card.tx.source} ${card.explanation} ${verdictLabel(card.decision?.verdict ?? card.suggestion.verdict)}`
    .toLowerCase()
    .includes(q);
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

async function reload(): Promise<void> {
  const ym = selectedYm();
  if (!ym) {
    cards = [];
    listCards = [];
    progressEl.textContent = 'No months yet';
    renderReview();
    renderList();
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
  if (index > cards.length) index = cards.length;
  progressEl.textContent = `${prog.decided} of ${prog.total} decided`;
  renderReview();
  renderList();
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
    }
    openPicker('change');
    return;
  }
  if (fromSwipe && currentCardEl) {
    currentCardEl.style.transform = 'translateX(500px) rotate(30deg)';
    currentCardEl.style.opacity = '0';
  }
  await postFor(card, verdict);
}

function skipCard(): void {
  if (currentCardEl) {
    currentCardEl.style.transform = 'translateX(-500px) rotate(-30deg)';
    currentCardEl.style.opacity = '0';
  }
  index += 1;
  renderReview();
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
    appendText(wrap, 'div', 'category-group-name', group);
    for (const cat of cats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'category-item';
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
  const suggested = card.decision?.verdict.type === 'category' ? card.decision.verdict.category
    : card.suggestion.verdict.type === 'category' ? card.suggestion.verdict.category : '';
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
    a.className = 'split-cat';
    a.textContent = evenCats.a ? categoryLabel(evenCats.a) : 'First category';
    a.addEventListener('click', () => openPicker('split-a'));
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'split-cat';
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
    cat.className = 'split-cat';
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
      const total = customParts.reduce((n, row) => n + row.amount_cents, 0);
      splitStatus.textContent = `${formatChf(total)} of ${formatChf(card.tx.chf.amount_cents)}`;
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

document.querySelectorAll<HTMLButtonElement>('.nav button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.view;
    if (next === 'review' || next === 'list' || next === 'manual') {
      setView(next);
      if (next === 'list') renderList();
    }
  });
});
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
$('btn-confirm').addEventListener('click', () => void confirmCard());
$('btn-change').addEventListener('click', () => openPicker('change'));
$('btn-split').addEventListener('click', () => openSplit());
$('btn-exclude').addEventListener('click', () => void excludeCard());
$('btn-note').addEventListener('click', () => openNote());
$('btn-skip').addEventListener('click', () => skipCard());
$('btn-ack').addEventListener('click', () => void ackCurrent());
$('btn-flag-skip').addEventListener('click', () => skipCard());
undoEl.addEventListener('click', () => void undoLast());
$('picker-close').addEventListener('click', () => {
  pickerEl.hidden = true;
});
pickerSearch.addEventListener('input', () => renderPicker(pickerSearch.value));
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
$('note-close').addEventListener('click', () => {
  noteEl.hidden = true;
});
$('note-save').addEventListener('click', () => void saveNote());
$('manual-form').addEventListener('submit', (e) => void submitManual(e));
$<HTMLInputElement>('manual-date').value = new Date().toISOString().slice(0, 10);

void load().catch((err) => {
  showMessage(err instanceof Error ? err.message : 'Failed to load', 'error');
});
