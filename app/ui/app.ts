import {
  ackFlag,
  addManualEntry,
  cancelBill,
  convertToGift,
  createBill,
  createBillVersion,
  createCategory,
  deletePayback,
  endBill,
  getLedger,
  getQueue,
  getReport,
  getVersion,
  listBills,
  listCategories,
  listMonths,
  listPaybackCandidates,
  postDecision,
  postPayback,
  undoCancelBill,
  undoDecision,
  unlinkSelfTransfer,
  updateBillFromMonth,
  type CardJson,
  type Category,
  type DecisionBody,
  type FlagCardJson,
  type LedgerLineJson,
  type MonthRow,
  type PaybackCandidateJson,
  type TxCardJson,
  type VerdictJson
} from './api.js';
import { billShareRowText, billShareSheetText } from './bills.js';
import { mountBills } from './bills-view.js';
import { IGNORE_ID, asIncomeCents, isIgnore, isIncome } from './buckets.js';
import { categoryAvatar } from './category-avatar.js';
import { mountCategoryPicker } from './category-picker.js';
import { CATEGORY_ICONS, categoryIconSvg } from './category-icon.js';
import { applyCategoryPaint, categoryPaint } from './color.js';
import {
  EVEN_PEOPLE_MAX,
  EVEN_PEOPLE_MIN,
  EVEN_PEOPLE_PRESETS,
  canSaveCustomSplit,
  changeCategoryBody,
  changeSplitPartVerdict,
  clampEvenPeople,
  confirmVerdict,
  decisionBody,
  defaultSplitExtraCategory,
  evenPeopleFromParts,
  evenShareCents,
  evenSplitParts,
  fillRemainingPart,
  initialSplitDraft,
  splitRemainder
} from './decide.js';
import { createLucideIcon } from './lucide.js';
import {
  avatarTone,
  flagLabel,
  formatBookedOn,
  formatBuildStamp,
  formatConfidence,
  formatConfidenceShort,
  formatDayHeading,
  formatRate,
  isWarnFlag,
  localIsoDate,
  merchantInitials,
  shortGitSha,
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
import { createLedger, type LedgerSnapshot } from './ledger-state.js';
import { toggleAccordion } from './accordion.js';
import { refreshToNewestBuild } from './refresh.js';
import { bindAllSegmented, syncSegmented } from './segmented.js';
import { haptic } from './haptic.js';
import { dismissSheet, followKeyboard, openSheet, pullDownToClose } from './sheet.js';
import {
  ATTENTION_CONFIDENCE,
  activeVerdict,
  filterCards,
  groupByDay,
  monthHeader,
  needsAttention,
  summariseIncome,
  summariseLedger,
  summariseMonth,
  type GroupBreakdown,
  type LeafBreakdown,
  type ListFilter
} from './summary.js';
import { bindRowReveal, closeOpenReveal } from './swipe.js';
import { mountTrends } from './trends-view.js';

type View = 'list' | 'summary' | 'trends' | 'bills';
type ManualSource = 'cash' | 'twint';

const monthEl = $<HTMLSelectElement>('month');
const messageEl = $('message');
const undoEl = $<HTMLButtonElement>('undo');
const refreshEl = $<HTMLButtonElement>('refresh');
const titleEl = $('title');
const listEl = $('list');
const summaryEl = $('summary');
const attentionCountEl = $('attention-count');
const pickerEl = $<HTMLDialogElement>('picker');
const splitEl = $<HTMLDialogElement>('split');
const splitEvenBtn = $<HTMLButtonElement>('split-even');
const splitCustomBtn = $<HTMLButtonElement>('split-custom');
const splitPeople = $('split-people');
const splitRows = $('split-rows');
const splitStatus = $('split-status');
const splitRemaining = $('split-remaining');
const splitAdd = $<HTMLButtonElement>('split-add');
const splitSave = $<HTMLButtonElement>('split-save');
const noteEl = $<HTMLDialogElement>('note');
const noteText = $<HTMLTextAreaElement>('note-text');
const detailEl = $<HTMLDialogElement>('detail');
const detailBody = $('detail-body');
const detailActions = $('detail-actions');
const paybackEl = $<HTMLDialogElement>('payback');
const paybackList = $('payback-list');

const views: Record<View, HTMLElement> = {
  list: $('list-view'),
  summary: $('summary-view'),
  trends: $('trends-view'),
  bills: $('bills-view')
};

const titles: Record<View, string> = {
  list: 'Review',
  summary: 'Month',
  trends: 'Trends',
  bills: 'Bills'
};

const addEntryEl = $<HTMLButtonElement>('add-entry');
const manualEl = $<HTMLDialogElement>('manual');
const manualErrorEl = $('manual-error');
const manualSubmitEl = $<HTMLButtonElement>('manual-submit');
const billsEl = $('bills');
const addBillEl = $<HTMLButtonElement>('add-bill');
const billEl = $<HTMLDialogElement>('bill');
const billActions = $('bill-actions');
const controlsEl = document.querySelector('.controls') as HTMLElement | null;
const chipsEl = document.querySelector('.controls .chips') as HTMLElement | null;
const trendsEl = $('trends');

let months: MonthRow[] = [];
let categories: Category[] = [];
let cards: CardJson[] = [];
let ledgerLines: LedgerLineJson[] = [];
let openGroups = new Set<string>();
let openLeaves = new Set<string>();
let view: View = 'list';
let listFilter: ListFilter = 'all';
let lastUndo: { txId: string; expectedRev: number } | null = null;
let chromeBusy = false;
let paintedMonth = '';
let pendingIgnore: { card: TxCardJson; remember: boolean } | null = null;
let sheetCard: CardJson | null = null;
let splitMode: 'even' | 'custom' = 'even';
let evenPeople = EVEN_PEOPLE_MIN;
let evenCats: { a: string; b: string } = { a: '', b: '' };
let customParts: Array<{ category: string; amount_cents: number }> = [];
let splitAmountFocus = 1;
let busy = false;
let manualSource: ManualSource = 'cash';
let manualCategory = '';

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

function ymNow(): string {
  return new Date().toISOString().slice(0, 7);
}

const ledger = createLedger({
  api: {
    listMonths,
    listCategories,
    getQueue,
    getLedger,
    listBills,
    postDecision,
    undoDecision,
    addManualEntry,
    postPayback,
    deletePayback,
    convertToGift,
    unlinkSelfTransfer,
    ackFlag,
    createCategory
  },
  storage: localStorage,
  urlMonth: new URLSearchParams(location.search).get('month'),
  nowYm: ymNow
});
const picker = mountCategoryPicker(pickerEl, { ledger });
const trendsPage = mountTrends(trendsEl, { ledger, getReport });
const billsPage = mountBills({
  root: billsEl,
  dialog: billEl,
  addButton: addBillEl,
  ledger,
  picker,
  createBill,
  createBillVersion,
  cancelBill,
  undoCancelBill,
  endBill,
  updateBillFromMonth,
  showMessage,
  setBusy,
  nowYm: ymNow
});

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
  if (kind === 'error' && billsPage.showError(text)) return;
  messageEl.hidden = !text;
  messageEl.textContent = text;
  messageEl.className = `banner ${kind}`.trim();
}

function applyDisabled(): void {
  undoEl.disabled = busy || lastUndo === null;
  addEntryEl.disabled = busy;
  manualSubmitEl.disabled = busy;
  for (const id of ['just-one', 'sheet-just-one']) {
    const justOne = document.getElementById(id);
    if (justOne instanceof HTMLInputElement) justOne.disabled = busy;
  }
  for (const btn of detailActions.querySelectorAll('button')) btn.disabled = busy;
  for (const btn of billActions.querySelectorAll('button')) btn.disabled = busy;
  addBillEl.disabled = busy;
  const ack = document.getElementById('btn-ack');
  if (ack instanceof HTMLButtonElement) {
    const flag = sheetCard?.kind === 'fixed_flag' ? sheetCard : undefined;
    ack.disabled = busy || Boolean(flag?.ack);
  }
  splitSave.disabled = busy || (splitEl.open && splitMode === 'custom' && !customSplitBalanced());
  const noteSave = document.getElementById('note-save');
  if (noteSave instanceof HTMLButtonElement) noteSave.disabled = busy;
  for (const id of ['btn-unlink', 'btn-add-reason']) {
    const extra = document.getElementById(id);
    if (extra instanceof HTMLButtonElement) extra.disabled = busy;
  }
  for (const root of [listEl, detailBody]) {
    for (const btn of root.querySelectorAll<HTMLButtonElement>(
      'button.part-chip, button.row-action-split, button.row-avatar, button.row-cat'
    )) {
      btn.disabled = busy;
    }
  }
}

function setBusy(next: boolean): void {
  chromeBusy = next;
  busy = chromeBusy || ledger.get().busy;
  applyDisabled();
}

function handleWriteError(err: unknown): void {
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
  if (controlsEl) controlsEl.hidden = next === 'bills' || next === 'trends';
  if (chipsEl) chipsEl.hidden = next === 'trends';
  addBillEl.hidden = next !== 'bills';
  addEntryEl.hidden = next !== 'list';
  if (next === 'trends') trendsPage.show();
  else trendsPage.hide();
  if (next === 'bills') billsPage.show();
}

async function loadBuildStamp(): Promise<void> {
  const el = $('build-stamp');
  const apply = (gitSha: string, buildDate: string): void => {
    const full = formatBuildStamp(gitSha, buildDate);
    el.textContent = shortGitSha(gitSha);
    el.title = full;
    if (full) el.setAttribute('aria-label', full);
    else el.removeAttribute('aria-label');
  };
  try {
    const info = await getVersion();
    apply(info.git_sha, info.build_date);
  } catch {
    apply('dev', 'dev');
  }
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

function listCategoryAvatar(
  categoryId: string | null | undefined,
  opts: { merchant: string; picker: boolean; split?: boolean; uncategorised?: boolean }
): HTMLElement {
  const node = document.createElement(opts.picker ? 'button' : 'div');
  if (opts.picker && node instanceof HTMLButtonElement) {
    node.type = 'button';
    node.dataset.openPicker = '';
    node.title = 'Change category';
    node.setAttribute('aria-label', `Change category for ${opts.merchant}`);
  }
  node.className = opts.picker ? 'row-avatar press' : 'row-avatar';
  if (opts.uncategorised) {
    const mark = document.createElement('div');
    mark.className = 'avatar uncat-mark';
    mark.textContent = '?';
    mark.setAttribute('aria-hidden', 'true');
    node.appendChild(mark);
    return node;
  }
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
  if (verdict.type !== 'none') applyCategoryPaint(node, paintForVerdict(verdict));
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

function addReasonTag(card: TxCardJson): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'sub-tag info reason-tag press';
  node.textContent = 'Add a reason';
  node.addEventListener('click', (e) => {
    e.stopPropagation();
    sheetCard = card;
    openNote();
  });
  return node;
}

function resetNoteChrome(): void {
  $('note-title').textContent = 'Note';
  noteText.placeholder = 'Optional note';
}

function fillSubline(
  sub: HTMLElement,
  bits: string[],
  flags: string[],
  extras: HTMLElement[] = [],
  conf?: { text: string; low: boolean }
): void {
  const prefix = bits.join(' · ');
  const hasConf = Boolean(conf?.text);
  if (flags.length === 0 && extras.length === 0 && !hasConf) {
    sub.textContent = prefix;
    return;
  }
  sub.classList.add('has-tags');
  const parts: Array<{ flag?: string; text?: string; node?: HTMLElement; conf?: { text: string; low: boolean } }> =
    [];
  if (prefix) parts.push({ text: prefix });
  if (conf?.text) parts.push({ conf });
  for (const flag of flags) parts.push({ flag });
  for (const node of extras) parts.push({ node });
  parts.forEach((part, i) => {
    const bit = document.createElement('span');
    bit.className = 'sub-tag-bit';
    if (part.flag) bit.appendChild(createSubTag(part.flag));
    else if (part.conf) {
      const confEl = document.createElement('span');
      confEl.className = part.conf.low ? 'row-conf low' : 'row-conf';
      confEl.textContent = part.conf.text;
      bit.appendChild(confEl);
    } else if (part.node) bit.appendChild(part.node);
    else bit.append(part.text ?? '');
    if (i < parts.length - 1) bit.append(' ·');
    sub.appendChild(bit);
  });
}

function appendRowNote(parent: HTMLElement, note: string | null | undefined): void {
  const text = note?.trim();
  if (!text) return;
  const row = document.createElement('div');
  row.className = 'row-note';
  row.appendChild(createLucideIcon('sticky-note'));
  const label = document.createElement('span');
  label.className = 'row-note-text';
  label.textContent = text;
  row.appendChild(label);
  parent.appendChild(row);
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

function appendTxShare(parent: HTMLElement, card: TxCardJson, variant: 'row' | 'sheet'): void {
  if (!card.bill_share) return;
  const line = document.createElement('div');
  line.className = variant === 'row' ? 'row-share' : 'card-share';
  line.textContent =
    variant === 'row' ? billShareRowText(card.bill_share) : billShareSheetText(card.bill_share);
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

function appendSplitParts(
  parent: HTMLElement,
  card: TxCardJson,
  parts: Array<{ category: string; amount_cents: number }>,
  disabled: boolean
): void {
  const stack = document.createElement('div');
  stack.className = 'part-stack';
  parts.forEach((part, i) => {
    const chip = splitPartChip(part, disabled);
    bindOpenPicker(chip, card, i);
    stack.appendChild(chip);
  });
  parent.appendChild(stack);
}

function latestTx(card: TxCardJson): TxCardJson {
  const next = findCard(card);
  return next?.kind === 'tx' ? next : card;
}

function openChangePicker(card: TxCardJson, partIndex?: number): void {
  closeOpenReveal();
  picker.open({
    purpose: 'choose',
    rememberOption: true,
    async onPick(id, rememberMerchant) {
      const current = latestTx(card);
      if (partIndex === undefined) {
        if (isIgnore(id)) {
          pendingIgnore = { card: current, remember: rememberMerchant };
          openIgnoreNote(current);
          return;
        }
        await postDecisionAndReload(changeCategoryBody(current, id, rememberMerchant));
        return;
      }
      const verdict = changeSplitPartVerdict(current, partIndex, id);
      if (!verdict) return;
      await postFor(current, verdict, undefined, rememberMerchant);
    }
  });
}

function bindOpenPicker(el: HTMLElement, card: TxCardJson, partIndex?: number): void {
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    openChangePicker(card, partIndex);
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
  const verdict = activeVerdict(card);
  node.className = `row${verdict.type === 'none' ? ' uncategorised' : ''}`;
  const split = verdict.type === 'split';
  const catId = verdictCategoryId(verdict);
  const main = document.createElement('div');
  main.className = 'row-main';
  const avatar = listCategoryAvatar(catId, {
    merchant: card.tx.merchant_raw,
    picker: !split,
    split,
    uncategorised: verdict.type === 'none'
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
    cat.disabled = busy;
    bindOpenPicker(cat, card);
    ident.appendChild(cat);
  }
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  const bits = [sourceLabel(card.tx.source)];
  if (card.self_transfer?.linked) {
    bits.push(`linked · ${sourceLabel(card.self_transfer.counterpart.source)}`);
  }
  const extras: HTMLElement[] = [];
  if (isIgnore(catId) && !card.decision?.note?.trim()) extras.push(addReasonTag(card));
  const lowConf =
    !card.decision &&
    card.suggestion.confidence > 0 &&
    card.suggestion.confidence < ATTENTION_CONFIDENCE;
  fillSubline(
    sub,
    bits,
    [...anomalyFlags(card), ...paybackSubTags(card)],
    extras,
    lowConf ? { text: formatConfidenceShort(card.suggestion.confidence), low: true } : undefined
  );
  ident.appendChild(sub);
  appendRowNote(ident, card.decision?.note);
  const end = document.createElement('div');
  end.className = 'row-end';
  const amt = document.createElement('div');
  const cents = card.tx.chf.amount_cents;
  amt.className = `row-amt${isReceived(cents) ? ' accept' : ''}`;
  amt.textContent = formatSignedChf(cents);
  end.appendChild(amt);
  appendTxShare(end, card, 'row');
  if (avatar instanceof HTMLButtonElement) avatar.disabled = busy;
  main.append(avatar, ident, end);
  node.appendChild(main);
  if (split) {
    const parts = document.createElement('div');
    parts.className = 'row-parts';
    appendSplitParts(parts, card, verdict.parts, busy);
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
  splitBtn.disabled = busy;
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
  node.className = 'row';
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
  sub.textContent = `${card.label ?? card.bill_id} · ${card.ack ? 'Acknowledged' : 'Needs ack'}`;
  ident.append(title, sub);
  if (card.flag_kind === 'fixed_changed' && !card.ack && card.matched_amount_cents != null) {
    const update = document.createElement('button');
    update.type = 'button';
    update.className = 'row-update press';
    update.textContent = 'Update bill from this month';
    update.disabled = busy;
    update.addEventListener('click', (e) => {
      e.stopPropagation();
      void billsPage.updateFromFlag(card);
    });
    ident.appendChild(update);
  }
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
  attentionCountEl.textContent = String(cards.filter(needsAttention).length);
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

function monthLedgerSummary() {
  return summariseLedger(ledgerLines, categories);
}

function monthIncomeSummary() {
  return summariseIncome(ledgerLines, categories);
}

function breakdownBarRow(
  title: string,
  cents: number,
  max: number,
  paintId: string | null,
  expanded: boolean,
  onToggle: () => void
): HTMLButtonElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'breakdown-row press';
  item.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  const name = document.createElement('div');
  const head = document.createElement('div');
  head.className = 'breakdown-name';
  head.textContent = title;
  name.appendChild(head);
  const amt = document.createElement('div');
  amt.className = 'breakdown-amt';
  amt.textContent = formatChf(cents);
  const bar = document.createElement('div');
  bar.className = 'bar';
  const fill = document.createElement('span');
  fill.style.width = `${Math.round((Math.abs(cents) / max) * 100)}%`;
  applyCategoryPaint(fill, paintId ? paintForCategory(paintId) : null);
  bar.appendChild(fill);
  item.append(name, amt, bar);
  item.addEventListener('click', onToggle);
  return item;
}

function renderBreakdownLine(line: LedgerLineJson): HTMLElement {
  const card = line.tx_id
    ? cards.find((row) => row.kind === 'tx' && row.tx.id === line.tx_id)
    : undefined;
  const node = document.createElement(card ? 'button' : 'div');
  if (node instanceof HTMLButtonElement) node.type = 'button';
  node.className = `breakdown-tx${card ? ' press' : ''}`;
  const merchant = document.createElement('div');
  merchant.className = 'breakdown-tx-merchant';
  merchant.textContent = line.merchant;
  const amt = document.createElement('div');
  const income = isIncome(line.category);
  amt.className = `breakdown-tx-amt${income || isReceived(line.amount_cents) ? ' accept' : ''}`;
  amt.textContent = income ? formatChf(asIncomeCents(line.amount_cents)) : formatSignedChf(line.amount_cents);
  const date = document.createElement('div');
  date.className = 'breakdown-tx-date';
  date.textContent = formatBookedOn(line.date);
  node.append(merchant, amt, date);
  if (card) node.addEventListener('click', () => openDetail(card));
  return node;
}

function renderLeafBlock(leaf: LeafBreakdown, max: number): HTMLElement {
  const item = document.createElement('div');
  item.className = 'breakdown-item';
  const expanded = openLeaves.has(leaf.id);
  const cents = isIncome(leaf.id) ? asIncomeCents(leaf.cents) : leaf.cents;
  item.appendChild(
    breakdownBarRow(leaf.leaf, cents, max, leaf.id, expanded, () => {
      openLeaves = toggleAccordion(openLeaves, leaf.id);
      item.replaceWith(renderLeafBlock(leaf, max));
    })
  );
  if (!expanded) return item;
  const children = document.createElement('div');
  children.className = 'breakdown-children';
  for (const line of leaf.lines) children.appendChild(renderBreakdownLine(line));
  item.appendChild(children);
  return item;
}

function renderGroupBlock(group: GroupBreakdown, max: number): HTMLElement {
  const item = document.createElement('div');
  item.className = 'breakdown-item';
  const expanded = openGroups.has(group.group);
  const paintId = group.leaves[0]?.id ?? group.group;
  item.appendChild(
    breakdownBarRow(group.group, group.cents, max, paintId, expanded, () => {
      openGroups = toggleAccordion(openGroups, group.group);
      item.replaceWith(renderGroupBlock(group, max));
    })
  );
  if (!expanded) return item;
  const children = document.createElement('div');
  children.className = 'breakdown-children';
  const leafMax = Math.max(...group.leaves.map((row) => Math.abs(row.cents)), 1);
  for (const leaf of group.leaves) children.appendChild(renderLeafBlock(leaf, leafMax));
  item.appendChild(children);
  return item;
}

function renderSummary(): void {
  const summary = monthLedgerSummary();
  const income = monthIncomeSummary();
  const header = monthHeader(summary.spendCents, income.spendCents);
  const excluded = summariseMonth(cards, categories).excludedCents;
  const incomeLeaves = income.groups.flatMap((group) => group.leaves);
  summaryEl.replaceChildren();
  const hero = document.createElement('section');
  hero.className = 'summary-hero';
  const metrics = document.createElement('div');
  metrics.className = 'summary-metrics';
  const metric = (label: string, cents: number, extraClass?: string): HTMLElement => {
    const wrap = document.createElement('div');
    wrap.className = extraClass ? `summary-metric ${extraClass}` : 'summary-metric';
    const name = document.createElement('div');
    name.className = 'summary-metric-label';
    name.textContent = label;
    const value = document.createElement('div');
    value.className = 'summary-metric-value';
    value.textContent = formatChf(cents);
    wrap.append(name, value);
    return wrap;
  };
  metrics.append(
    metric('Income', header.incomeCents, 'accept'),
    metric('Expenses', header.expenseCents),
    metric('Left over', header.leftoverCents, header.leftoverCents >= 0 ? 'accept' : undefined)
  );
  hero.appendChild(metrics);
  if (header.savingsRate != null) {
    const rate = document.createElement('div');
    rate.className = 'summary-rate';
    rate.textContent = `Saved ${Math.round(header.savingsRate * 100)}%`;
    hero.appendChild(rate);
  }
  const stats = document.createElement('div');
  stats.className = 'summary-stats';
  stats.innerHTML = `<div>${formatChf(excluded)} excluded</div>`;
  hero.appendChild(stats);
  summaryEl.appendChild(hero);
  if (summary.groups.length === 0 && incomeLeaves.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nothing to summarise in this month.';
    summaryEl.appendChild(empty);
    return;
  }
  if (summary.groups.length > 0) {
    const list = document.createElement('div');
    list.className = 'breakdown';
    const max = Math.max(...summary.groups.map((row) => Math.abs(row.cents)), 1);
    for (const group of summary.groups) list.appendChild(renderGroupBlock(group, max));
    summaryEl.appendChild(list);
  }
  if (incomeLeaves.length === 0) return;
  const heading = document.createElement('h2');
  heading.className = 'summary-heading';
  heading.textContent = 'Income';
  summaryEl.appendChild(heading);
  const incomeList = document.createElement('div');
  incomeList.className = 'breakdown';
  const incomeMax = Math.max(...incomeLeaves.map((row) => Math.abs(row.cents)), 1);
  for (const leaf of incomeLeaves) incomeList.appendChild(renderLeafBlock(leaf, incomeMax));
  summaryEl.appendChild(incomeList);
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
    if (card.flag_kind === 'fixed_changed' && !card.ack && card.matched_amount_cents != null) {
      detailActions.append(
        actionButton('btn-update-bill', 'Update bill from this month', 'btn-secondary span-2')
      );
    }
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
  appendTxShare(detailBody, card, 'sheet');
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
  if (verdict.type === 'split') {
    appendSplitParts(detailBody, card, verdict.parts, busy);
  } else {
    const chip = categoryChip(verdict, { button: true, id: 'btn-chip-category' });
    detailBody.appendChild(chip);
  }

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
  if (card.self_transfer) {
    const box = document.createElement('div');
    box.className = 'counterpart';
    const label = document.createElement('div');
    label.className = 'counterpart-label';
    label.textContent = 'Linked transfer';
    const line = document.createElement('div');
    line.className = 'counterpart-line';
    const other = card.self_transfer.counterpart;
    line.textContent = `${other.merchant_raw} · ${sourceLabel(other.source)} · ${formatBookedOn(other.booked_on)} · ${formatSignedChf(other.amount_cents)}`;
    box.append(label, line);
    if (card.self_transfer.linked) {
      box.appendChild(actionButton('btn-unlink', 'Unlink', 'btn-secondary'));
    }
    detailBody.appendChild(box);
  }
  if (card.decision?.note) {
    const note = document.createElement('p');
    note.className = 'sheet-copy';
    note.textContent = card.decision.note;
    detailBody.appendChild(note);
  } else if (isIgnore(verdictCategoryId(verdict))) {
    const missing = document.createElement('button');
    missing.type = 'button';
    missing.className = 'sub-tag info reason-tag press';
    missing.id = 'btn-add-reason';
    missing.textContent = 'Add a reason';
    detailBody.appendChild(missing);
  }

  const rememberLabel = document.createElement('label');
  rememberLabel.className = 'remember';
  const justOne = document.createElement('input');
  justOne.type = 'checkbox';
  justOne.id = 'sheet-just-one';
  rememberLabel.append(justOne, document.createTextNode('Just this one'));
  detailBody.appendChild(rememberLabel);

  const confirmable = Boolean(card.decision || confirmVerdict(card));
  detailActions.append(
    actionButton(
      'btn-change',
      confirmable ? 'Change' : 'Pick category',
      confirmable ? 'btn-secondary span-2' : 'btn-primary span-2'
    ),
    actionButton('btn-split', 'Split', 'btn-ghost'),
    actionButton('btn-note', 'Note', 'btn-ghost span-2')
  );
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

function paintMonthSelect(s: LedgerSnapshot): void {
  monthEl.replaceChildren();
  for (const row of s.months) {
    const opt = document.createElement('option');
    opt.value = row.ym;
    opt.textContent = `${row.ym}${row.state === 'closed' ? ' (closed)' : ''}`;
    monthEl.appendChild(opt);
  }
  monthEl.value = s.month;
}

function applyLedger(s: LedgerSnapshot): void {
  const cardsChanged = s.cards !== cards;
  const linesChanged = s.ledgerLines !== ledgerLines;
  const monthsChanged = s.months !== months;
  const monthChanged = s.month !== paintedMonth;
  months = s.months;
  categories = s.categories;
  cards = s.cards;
  ledgerLines = s.ledgerLines;
  lastUndo = s.undo;
  busy = chromeBusy || s.busy;
  paintedMonth = s.month;
  if (monthsChanged || monthChanged) paintMonthSelect(s);
  undoEl.hidden = lastUndo === null;
  applyDisabled();
  if (cardsChanged || linesChanged) {
    renderList();
    renderSummary();
    refreshOpenSheets();
  }
}

function refreshOpenSheets(): void {
  if (sheetCard) {
    const next = findCard(sheetCard);
    if (next) {
      sheetCard = next;
      if (detailEl.open) renderDetail();
    } else if (detailEl.open) {
      dismissSheet(detailEl, 0, false);
      sheetCard = null;
    }
  }
}

async function postFor(card: TxCardJson, verdict: DecisionBody['verdict'], note?: string, rememberMerchant = remember()): Promise<void> {
  try {
    await ledger.change({ type: 'decision', body: decisionBody(card, verdict, rememberMerchant, note) });
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  }
}

async function postDecisionAndReload(body: DecisionBody): Promise<void> {
  try {
    await ledger.change({ type: 'decision', body });
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  }
}

function splitCard(): TxCardJson | undefined {
  return sheetCard?.kind === 'tx' ? sheetCard : undefined;
}

function openSplitPicker(card: TxCardJson, target: 'a' | 'b' | number): void {
  closeOpenReveal();
  picker.open({
    purpose: 'split',
    onPick(id) {
      if (target === 'a') evenCats.a = id;
      else if (target === 'b') evenCats.b = id;
      else customParts[target] && (customParts[target]!.category = id);
      renderSplitRows();
    }
  });
}

function customAllocatedCents(): number {
  return customParts.reduce((n, part) => n + part.amount_cents, 0);
}

function customSplitBalanced(): boolean {
  const card = splitCard();
  if (!card) return false;
  return canSaveCustomSplit(card.tx.chf.amount_cents, customAllocatedCents());
}

function paintSplitModes(): void {
  splitEvenBtn.className = `btn ${splitMode === 'even' ? 'btn-secondary' : 'btn-ghost'} press`;
  splitCustomBtn.className = `btn ${splitMode === 'custom' ? 'btn-secondary' : 'btn-ghost'} press`;
}

function setSplitMode(next: 'even' | 'custom'): void {
  const card = splitCard();
  if (next === 'custom' && splitMode === 'even' && card) {
    customParts = evenSplitParts(evenCats.a, evenCats.b, card.tx.chf.amount_cents, evenPeople);
    splitAmountFocus = customParts.length - 1;
  }
  splitMode = next;
  splitAdd.hidden = next !== 'custom';
  paintSplitModes();
  renderSplitRows();
}

function setEvenPeople(next: number): void {
  evenPeople = clampEvenPeople(next);
  const card = splitCard();
  if (card) {
    customParts = evenSplitParts(evenCats.a, evenCats.b, card.tx.chf.amount_cents, evenPeople);
  }
  renderSplitRows();
}

function hydrateSplit(card: TxCardJson): void {
  const suggested = verdictCategoryId(activeVerdict(card)) ?? '';
  const extra = extraSplitCategory();
  const verdict =
    card.decision?.verdict?.type === 'split'
      ? card.decision.verdict
      : card.suggestion.verdict.type === 'split'
        ? card.suggestion.verdict
        : null;
  if (verdict) {
    customParts = verdict.parts.map((part) => ({
      category: part.category,
      amount_cents: part.amount_cents
    }));
    const n = evenPeopleFromParts(customParts, card.tx.chf.amount_cents);
    if (n !== null) {
      splitMode = 'even';
      evenPeople = n;
      evenCats = { a: customParts[0]?.category ?? suggested, b: customParts[1]?.category ?? extra };
      return;
    }
    splitMode = 'custom';
    evenPeople = EVEN_PEOPLE_MIN;
    evenCats = { a: suggested, b: extra };
    splitAmountFocus = Math.max(customParts.length - 1, 0);
    return;
  }
  splitMode = 'even';
  evenPeople = EVEN_PEOPLE_MIN;
  const draft = initialSplitDraft(suggested, extra, card.tx.chf.amount_cents);
  evenCats = draft.even;
  customParts = draft.parts;
  splitAmountFocus = 1;
}

function openSplit(): void {
  closeOpenReveal();
  const card = splitCard();
  if (!card) return;
  hydrateSplit(card);
  splitAdd.hidden = splitMode !== 'custom';
  paintSplitModes();
  renderSplitRows();
  openSheet(splitEl);
}

function renderPeoplePicker(): void {
  splitPeople.replaceChildren();
  splitPeople.hidden = false;
  splitPeople.setAttribute('role', 'group');
  splitPeople.setAttribute('aria-label', 'People');
  for (const n of EVEN_PEOPLE_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `split-people-btn press${evenPeople === n ? ' is-on' : ''}`;
    btn.textContent = String(n);
    btn.setAttribute('aria-pressed', evenPeople === n ? 'true' : 'false');
    btn.addEventListener('click', () => setEvenPeople(n));
    splitPeople.appendChild(btn);
  }
  if (evenPeople <= EVEN_PEOPLE_PRESETS[EVEN_PEOPLE_PRESETS.length - 1]!) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'split-people-btn press';
    more.textContent = '+';
    more.setAttribute('aria-label', 'More people');
    more.addEventListener('click', () => setEvenPeople(EVEN_PEOPLE_PRESETS[EVEN_PEOPLE_PRESETS.length - 1]! + 1));
    splitPeople.appendChild(more);
    return;
  }
  const stepper = document.createElement('div');
  stepper.className = 'split-people-more is-on';
  const minus = document.createElement('button');
  minus.type = 'button';
  minus.className = 'split-people-step press';
  minus.textContent = '−';
  minus.setAttribute('aria-label', 'Fewer people');
  minus.disabled = evenPeople <= EVEN_PEOPLE_MIN;
  minus.addEventListener('click', () => setEvenPeople(evenPeople - 1));
  const input = document.createElement('input');
  input.type = 'number';
  input.inputMode = 'numeric';
  input.min = String(EVEN_PEOPLE_MIN);
  input.max = String(EVEN_PEOPLE_MAX);
  input.value = String(evenPeople);
  input.setAttribute('aria-label', 'People');
  input.addEventListener('change', () => {
    const parsed = Number.parseInt(input.value, 10);
    setEvenPeople(Number.isFinite(parsed) ? parsed : evenPeople);
  });
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'split-people-step press';
  plus.textContent = '+';
  plus.setAttribute('aria-label', 'More people');
  plus.disabled = evenPeople >= EVEN_PEOPLE_MAX;
  plus.addEventListener('click', () => setEvenPeople(evenPeople + 1));
  stepper.append(minus, input, plus);
  splitPeople.appendChild(stepper);
}

function paintSplitRemaining(totalCents: number): void {
  const allocated = customAllocatedCents();
  const remainder = splitRemainder(totalCents, allocated);
  splitRemaining.hidden = false;
  splitRemaining.className = `split-remaining${
    remainder.kind === 'balanced' ? ' is-balanced' : remainder.kind === 'over' ? ' is-over' : ''
  }`;
  splitRemaining.textContent =
    remainder.kind === 'over'
      ? `over by ${formatChf(-remainder.remainingCents)}`
      : `remaining to allocate: ${formatChf(remainder.remainingCents)}`;
  splitSave.disabled = busy || remainder.kind !== 'balanced';
  const fill = splitRows.querySelector('.split-fill');
  if (fill instanceof HTMLButtonElement) fill.hidden = remainder.kind === 'balanced';
}

function fillFocusedRemaining(): void {
  const card = splitCard();
  if (!card || customParts.length === 0) return;
  const index = Math.min(Math.max(splitAmountFocus, 0), customParts.length - 1);
  customParts = fillRemainingPart(customParts, index, card.tx.chf.amount_cents);
  renderSplitRows();
}

function renderSplitRows(): void {
  const card = splitCard();
  splitRows.replaceChildren();
  if (!card) return;
  if (splitMode === 'even') {
    splitRemaining.hidden = true;
    splitStatus.hidden = false;
    renderPeoplePicker();
    const amounts = evenShareCents(card.tx.chf.amount_cents, evenPeople);
    const perPerson = Math.trunc(card.tx.chf.amount_cents / evenPeople);
    splitStatus.textContent = `${formatChf(perPerson)} per person · my share ${formatChf(amounts[0] ?? 0)}`;
    const a = document.createElement('button');
    a.type = 'button';
    a.className = 'split-cat press';
    a.textContent = evenCats.a ? categoryLabel(evenCats.a) : 'My category';
    applyCategoryPaint(a, evenCats.a ? paintForCategory(evenCats.a) : null);
    a.addEventListener('click', () => openSplitPicker(card, 'a'));
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'split-cat press';
    b.textContent = evenCats.b ? categoryLabel(evenCats.b) : 'Others';
    applyCategoryPaint(b, evenCats.b ? paintForCategory(evenCats.b) : null);
    b.addEventListener('click', () => openSplitPicker(card, 'b'));
    splitRows.append(a, b);
    splitSave.disabled = busy;
    return;
  }
  splitPeople.hidden = true;
  splitPeople.replaceChildren();
  splitStatus.hidden = true;
  splitStatus.textContent = '';
  paintSplitRemaining(card.tx.chf.amount_cents);
  const fillIndex = Math.min(Math.max(splitAmountFocus, 0), Math.max(customParts.length - 1, 0));
  const showFill = splitRemainder(card.tx.chf.amount_cents, customAllocatedCents()).kind !== 'balanced';
  customParts.forEach((part, i) => {
    const isFillRow = i === fillIndex;
    const row = document.createElement('div');
    row.className = 'split-row';
    const cat = document.createElement('button');
    cat.type = 'button';
    cat.className = 'split-cat press';
    cat.textContent = part.category ? categoryLabel(part.category) : 'Category';
    applyCategoryPaint(cat, part.category ? paintForCategory(part.category) : null);
    cat.addEventListener('click', () => {
      openSplitPicker(card, i);
    });
    const amt = document.createElement('input');
    amt.inputMode = 'decimal';
    amt.value = (part.amount_cents / 100).toFixed(2);
    amt.addEventListener('focus', () => {
      splitAmountFocus = i;
    });
    amt.addEventListener('input', () => {
      try {
        customParts[i]!.amount_cents = parseChfToCents(amt.value || '0');
      } catch {
        customParts[i]!.amount_cents = 0;
      }
      paintSplitRemaining(card.tx.chf.amount_cents);
    });
    row.append(cat, amt);
    if (isFillRow) {
      const fill = document.createElement('button');
      fill.type = 'button';
      fill.className = 'split-fill press';
      fill.textContent = 'Fill remaining';
      fill.hidden = !showFill;
      fill.addEventListener('click', () => {
        splitAmountFocus = i;
        fillFocusedRemaining();
      });
      row.appendChild(fill);
    }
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
    const even =
      evenPeople === EVEN_PEOPLE_MIN
        ? { a: evenCats.a, b: evenCats.b }
        : { a: evenCats.a, b: evenCats.b, n: evenPeople };
    await postFor(card, { type: 'split', even }, undefined, sheetRemember());
    return;
  }
  if (customParts.some((part) => !part.category)) {
    splitStatus.textContent = 'Every part needs a category.';
    return;
  }
  if (!customSplitBalanced()) {
    paintSplitRemaining(card.tx.chf.amount_cents);
    return;
  }
  dismissSheet(splitEl);
  await postFor(card, {
    type: 'split',
    parts: customParts.map((part) => ({ category: part.category, amount_cents: part.amount_cents }))
  }, undefined, sheetRemember());
}

function openIgnoreNote(card: TxCardJson): void {
  $('note-title').textContent = 'Why ignore?';
  noteText.placeholder = 'Short reason';
  noteText.value = card.decision?.note ?? '';
  openSheet(noteEl);
}

async function openPaybackPicker(): Promise<void> {
  const card = splitCard();
  if (!card) return;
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
  try {
    const body =
      role === 'outflow'
        ? { repayment_tx_id: row.tx.id, outflow_tx_id: card.tx.id }
        : {
            repayment_tx_id: card.tx.id,
            outflow_tx_id: row.tx.id,
            ...(row.outflow_part !== undefined ? { outflow_part: row.outflow_part } : {})
          };
    await ledger.change({ type: 'linkPayback', body });
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  }
}

async function unlinkCurrentPayback(): Promise<void> {
  const card = splitCard();
  if (!card?.payback?.links.length) {
    return;
  }
  try {
    await ledger.change({ type: 'unlinkPayback', ids: card.payback.links.map((link) => link.id) });
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  }
}

async function giftCurrent(): Promise<void> {
  const card = splitCard();
  if (!card?.decision) {
    return;
  }
  try {
    await ledger.change({
      type: 'gift',
      body: { tx_id: card.tx.id, expected_rev: card.decision.rev }
    });
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  }
}

function openNote(): void {
  const card = splitCard();
  if (!card) return;
  pendingIgnore = null;
  if (isIgnore(verdictCategoryId(activeVerdict(card)))) {
    openIgnoreNote(card);
    return;
  }
  resetNoteChrome();
  noteText.value = card.decision?.note ?? '';
  openSheet(noteEl);
}

async function saveNote(): Promise<void> {
  const pending = pendingIgnore;
  pendingIgnore = null;
  if (pending) {
    dismissSheet(noteEl);
    resetNoteChrome();
    await postFor(
      pending.card,
      { type: 'category', category: IGNORE_ID },
      noteText.value.trim(),
      pending.remember
    );
    return;
  }
  const card = splitCard();
  if (!card) return;
  const verdict = isIgnore(verdictCategoryId(activeVerdict(card)))
    ? { type: 'category' as const, category: IGNORE_ID }
    : confirmVerdict(card);
  if (!verdict) {
    dismissSheet(noteEl);
    resetNoteChrome();
    openChangePicker(card);
    return;
  }
  dismissSheet(noteEl);
  resetNoteChrome();
  await postFor(card, verdict, noteText.value.trim(), sheetRemember());
}

async function unlinkCurrent(): Promise<void> {
  const card = splitCard();
  if (!card) {
    return;
  }
  try {
    await ledger.change({ type: 'unlinkTransfer', txId: card.tx.id });
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  }
}

async function ackCurrent(): Promise<void> {
  const card = sheetCard?.kind === 'fixed_flag' ? sheetCard : undefined;
  if (!card) {
    return;
  }
  try {
    await ledger.change({
      type: 'ackFlag',
      body: { month: card.month, bill_id: card.bill_id, kind: card.flag_kind }
    });
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  }
}

async function undoLast(): Promise<void> {
  if (!ledger.get().undo) {
    return;
  }
  try {
    await ledger.change({ type: 'undo' });
    haptic();
    showMessage('');
  } catch (err) {
    handleWriteError(err);
  }
}

function paintManualSource(): void {
  document.querySelectorAll<HTMLButtonElement>('#manual-form [data-source]').forEach((btn) => {
    btn.setAttribute('aria-pressed', btn.dataset.source === manualSource ? 'true' : 'false');
  });
  const group = document.querySelector<HTMLElement>('#manual-form .segmented');
  if (group) syncSegmented(group);
}

function paintManualCategory(): void {
  $<HTMLButtonElement>('manual-category').textContent = manualCategory
    ? categoryLabel(manualCategory)
    : 'Uncategorised';
}

function showManualError(text: string): void {
  manualErrorEl.hidden = !text;
  manualErrorEl.textContent = text;
}

function resetManualForm(): void {
  manualSource = 'cash';
  manualCategory = '';
  $<HTMLInputElement>('manual-date').value = localIsoDate();
  $<HTMLInputElement>('manual-amount').value = '';
  $<HTMLInputElement>('manual-item').value = '';
  $<HTMLInputElement>('manual-merchant').value = '';
  $<HTMLInputElement>('manual-note').value = '';
  paintManualSource();
  paintManualCategory();
  showManualError('');
}

function openManualSheet(): void {
  resetManualForm();
  openSheet(manualEl);
  const group = manualEl.querySelector<HTMLElement>('.segmented');
  if (group) syncSegmented(group, { snap: true });
}

async function submitManual(e: Event): Promise<void> {
  e.preventDefault();
  const bookedOn = $<HTMLInputElement>('manual-date').value;
  const item = $<HTMLInputElement>('manual-item').value.trim();
  if (!item) {
    showManualError('Item is required.');
    return;
  }
  let amount_cents: number;
  try {
    amount_cents = parseChfToCents($<HTMLInputElement>('manual-amount').value);
  } catch (err) {
    showManualError(err instanceof Error ? err.message : 'Invalid amount');
    return;
  }
  if (amount_cents <= 0) {
    showManualError('Amount must be a positive CHF amount.');
    return;
  }
  const merchant = $<HTMLInputElement>('manual-merchant').value.trim();
  const note = $<HTMLInputElement>('manual-note').value.trim();
  showManualError('');
  try {
    await ledger.change({
      type: 'manualEntry',
      body: {
        booked_on: bookedOn,
        item,
        amount_cents,
        source: manualSource,
        ...(merchant ? { merchant_raw: merchant } : {}),
        ...(manualCategory ? { category: manualCategory } : {}),
        ...(note ? { note } : {})
      }
    });
    dismissSheet(manualEl);
    showMessage('Saved.', 'ok');
  } catch (err) {
    showManualError(err instanceof Error ? err.message : 'Request failed');
  }
}

function onDetailClick(e: Event): void {
  const target = (e.target as HTMLElement).closest('button');
  if (!target) return;
  const card = sheetCard?.kind === 'tx' ? sheetCard : undefined;
  switch (target.id) {
    case 'btn-change':
    case 'btn-chip-category':
      if (card) openChangePicker(card);
      break;
    case 'btn-split':
      openSplit();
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
    case 'btn-add-reason':
      openNote();
      break;
    case 'btn-unlink':
      void unlinkCurrent();
      break;
    case 'btn-ack':
      void ackCurrent();
      break;
    case 'btn-update-bill':
      if (sheetCard?.kind === 'fixed_flag') void billsPage.updateFromFlag(sheetCard);
      break;
    default:
      break;
  }
}

document.querySelectorAll<HTMLButtonElement>('.tab-bar .tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.view;
    if (next === 'list' || next === 'summary' || next === 'trends' || next === 'bills') {
      if (next !== view) haptic();
      setView(next);
      if (next === 'list') renderList();
      if (next === 'summary') renderSummary();
    }
  });
});
document.querySelectorAll<HTMLButtonElement>('.chips .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.filter;
    if (next !== 'attention') return;
    listFilter = listFilter === next ? 'all' : next;
    paintFilterChips();
    renderList();
  });
});
monthEl.addEventListener('change', () => {
  openGroups = new Set();
  openLeaves = new Set();
  void ledger.selectMonth(monthEl.value);
});
undoEl.addEventListener('click', () => void undoLast());
refreshEl.append(createLucideIcon('refresh-cw'));
refreshEl.addEventListener('click', () => {
  if (refreshEl.classList.contains('is-spinning')) return;
  haptic();
  void runRefresh();
});
detailActions.addEventListener('click', onDetailClick);
detailBody.addEventListener('click', onDetailClick);
splitEvenBtn.addEventListener('click', () => setSplitMode('even'));
splitCustomBtn.addEventListener('click', () => setSplitMode('custom'));
splitAdd.addEventListener('click', () => {
  customParts.push({ category: extraSplitCategory(), amount_cents: 0 });
  splitAmountFocus = customParts.length - 1;
  renderSplitRows();
});
splitSave.addEventListener('click', () => void saveSplit());
$('note-save').addEventListener('click', () => void saveNote());
$('manual-form').addEventListener('submit', (e) => void submitManual(e));
$('manual-category').addEventListener('click', () => {
  closeOpenReveal();
  picker.open({
    purpose: 'choose',
    allowNone: true,
    onPick(id) {
      manualCategory = id;
      paintManualCategory();
    }
  });
});
document.querySelectorAll<HTMLButtonElement>('#manual-form [data-source]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.source;
    if (next !== 'cash' && next !== 'twint') return;
    if (next === manualSource) return;
    haptic();
    manualSource = next;
    paintManualSource();
  });
});
addEntryEl.append(createLucideIcon('plus'));
addEntryEl.addEventListener('click', () => openManualSheet());

for (const id of ['detail', 'picker', 'split', 'note', 'payback', 'bill', 'manual']) {
  pullDownToClose($<HTMLDialogElement>(id));
}
followKeyboard();
bindAllSegmented();

detailEl.addEventListener('close', () => {
  if (!pickerEl.open && !splitEl.open && !noteEl.open) sheetCard = null;
});
noteEl.addEventListener('close', () => {
  pendingIgnore = null;
  resetNoteChrome();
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

ledger.subscribe(applyLedger);
void ledger.load().catch((err) => {
  showMessage(err instanceof Error ? err.message : 'Failed to load', 'error');
});
void loadBuildStamp();
registerServiceWorker();
