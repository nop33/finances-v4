import {
  ApiError,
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
  type BillGroup,
  type BillJson,
  type BillShareJson,
  type BillsPayload,
  type CardJson,
  type Category,
  type DecisionBody,
  type FlagCardJson,
  type LedgerLineJson,
  type MonthRow,
  type PaybackCandidateJson,
  type ReportJson,
  type TxCardJson,
  type VerdictJson
} from './api.js';
import {
  BILL_GROUP_LABEL,
  BILL_GROUP_ORDER,
  billNetCents,
  billShareRowText,
  billShareSheetText,
  frequencyLabel,
  groupMonthlyTotal,
  monthlyFromCharge,
  paidBackRowHint,
  partitionBills,
  shareCaption,
  shareRowHint
} from './bills.js';
import { IGNORE_ID, asIncomeCents, isIgnore, isIncome } from './buckets.js';
import { CATEGORY_ICONS, categoryIconSvg, groupIconSvg } from './category-icon.js';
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
import { toggleAccordion } from './accordion.js';
import { refreshToNewestBuild } from './refresh.js';
import { bindAllSegmented, bindSegmented, syncSegmented } from './segmented.js';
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
import {
  SPEND_TIER_LABEL,
  TREND_GRANULARITIES,
  TREND_SPANS,
  averageAmount,
  biggestMovers,
  buildTrends,
  chartExtrema,
  formatChartValue,
  formatDeltaRatio,
  formatPeriodCompact,
  formatPeriodLong,
  formatPeriodShort,
  periodAmount,
  periodTiers,
  trendRange,
  trendsHasOther,
  ymForPeriod,
  type SpendTier,
  type TrendChartMode,
  type TrendGranularity,
  type TrendPeriod,
  type TrendRow,
  type TrendSpan,
  type Trends
} from './trends.js';

type View = 'list' | 'summary' | 'trends' | 'bills';
type PickerTarget = 'change' | 'change-part' | 'split-a' | 'split-b' | 'split-part' | 'bill' | 'manual';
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
const pickerList = $('picker-list');
const pickerSearch = $<HTMLInputElement>('picker-search');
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
const billBody = $('bill-body');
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
let billsPayload: BillsPayload | null = null;
let view: View = 'list';
let billDraft: BillDraft | null = null;
let listFilter: ListFilter = 'all';
let lastUndo: { txId: string; expectedRev: number } | null = null;
let pickerTarget: PickerTarget = 'change';
let pickerCard: TxCardJson | null = null;
let pickerAddGroup: string | null = null;
let pickerAddError = '';
let pendingIgnore: { card: TxCardJson; remember: boolean } | null = null;
let sheetCard: CardJson | null = null;
let splitPartIndex = 0;
let splitMode: 'even' | 'custom' = 'even';
let evenPeople = EVEN_PEOPLE_MIN;
let evenCats: { a: string; b: string } = { a: '', b: '' };
let customParts: Array<{ category: string; amount_cents: number }> = [];
let splitAmountFocus = 1;
let busy = false;
let trendSpan: TrendSpan = readTrendSpan();
let trendGranularity: TrendGranularity = localStorage.getItem('trendGranularity') === 'year' ? 'year' : 'month';
let trendChartMode: TrendChartMode = localStorage.getItem('trendChartMode') === 'essentials' ? 'essentials' : 'total';
let trendReport: { key: string; report: ReportJson } | null = null;
let trendRequest = 0;
let openTrendGroups = new Set<string>();
let manualSource: ManualSource = 'cash';
let manualCategory = '';

type BillDraft = {
  billId?: string;
  isNew: boolean;
  label: string;
  group: BillGroup;
  category: string;
  charge: string;
  periodMonths: number;
  nextRenewal: string;
  merchantPatterns: string;
  shared: boolean;
  shareNum: string;
  shareDen: string;
  paidBack: string;
  versions: BillJson[];
  cancelledOn: string | null;
  endsOn: string;
  ended: boolean;
  statusChip?: string;
  changeFromMonth: string;
};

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
  if (billEl.open && kind === 'error') {
    showBillError(text);
    return;
  }
  messageEl.hidden = !text;
  messageEl.textContent = text;
  messageEl.className = `banner ${kind}`.trim();
}

function showBillError(text: string): void {
  const el = document.getElementById('bill-error');
  if (!(el instanceof HTMLElement)) {
    messageEl.hidden = !text;
    messageEl.textContent = text;
    messageEl.className = 'banner error';
    return;
  }
  el.hidden = !text;
  el.textContent = text;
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
  busy = next;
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
  if (controlsEl) controlsEl.hidden = next === 'bills';
  if (chipsEl) chipsEl.hidden = next === 'trends';
  addBillEl.hidden = next !== 'bills';
  addEntryEl.hidden = next !== 'list';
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
      void updateFlagBill(card);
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

function readTrendSpan(): TrendSpan {
  const saved = localStorage.getItem('trendSpan');
  if (saved === 'all') return 'all';
  return saved === '12' ? 12 : 6;
}

function trendSpanLabel(span: TrendSpan): string {
  return span === 'all' ? 'All' : `${span}M`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function segmented<T extends string | number>(
  label: string,
  options: ReadonlyArray<{ value: T; text: string }>,
  current: T,
  onPick: (value: T) => void
): HTMLElement {
  const group = el('div', 'segmented');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  for (const option of options) {
    const btn = el('button', 'segmented-btn press', option.text);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', option.value === current ? 'true' : 'false');
    btn.addEventListener('click', () => {
      if (option.value === current) return;
      haptic();
      onPick(option.value);
    });
    group.appendChild(btn);
  }
  bindSegmented(group);
  return group;
}

/** Spending up reads as a warning, spending down as good news; income is the reverse. */
function deltaChip(deltaCents: number | null, ratio: number | null, opts: { compact?: boolean } = {}): HTMLElement | null {
  if (deltaCents == null) return null;
  const pct = formatDeltaRatio(ratio);
  const flat = deltaCents === 0 || pct === '0%';
  const chip = el('span', `delta delta-${flat ? 'flat' : deltaCents > 0 ? 'up' : 'down'}`);
  if (deltaCents === 0 || (flat && opts.compact)) {
    chip.textContent = 'No change';
    return chip;
  }
  const sign = deltaCents > 0 ? '+' : '\u2212';
  const amount = `${sign}${formatChf(Math.abs(deltaCents))}`;
  if (opts.compact) chip.textContent = pct || amount;
  else chip.textContent = pct ? `${amount} · ${pct}` : amount;
  return chip;
}

function knownTrendYms(): string[] {
  return months.map((row) => row.ym);
}

function pickTrendMonth(ym: string): void {
  if (!months.some((row) => row.ym === ym) || ym === selectedYm()) return;
  monthEl.value = ym;
  monthEl.dispatchEvent(new Event('change'));
}

function pickTrendPeriod(periodId: string): void {
  const ym = ymForPeriod(periodId, knownTrendYms(), selectedYm());
  if (ym) pickTrendMonth(ym);
}

function periodColumnLabel(id: string, index: number, granularity: TrendGranularity): HTMLElement {
  const label = el('span', 'trend-col-label', formatPeriodShort(id));
  if (granularity === 'month' && (index === 0 || id.endsWith('-01'))) {
    label.appendChild(el('small', '', `\u2019${id.slice(2, 4)}`));
  }
  return label;
}

function appendAvgLine(chart: HTMLElement, averageCents: number, max: number): void {
  const avg = el('div', 'trend-avg-line');
  avg.style.setProperty('--avg', String(Math.max(averageCents, 0) / max));
  avg.setAttribute('aria-hidden', 'true');
  chart.appendChild(avg);
}

function scrollChartToFocus(scroller: HTMLElement): void {
  requestAnimationFrame(() => {
    const focus = scroller.querySelector<HTMLElement>('.trend-col.is-focus');
    if (!focus) {
      scroller.scrollLeft = scroller.scrollWidth;
      return;
    }
    const left = focus.offsetLeft - (scroller.clientWidth - focus.offsetWidth) / 2;
    scroller.scrollLeft = Math.max(0, Math.min(left, scroller.scrollWidth - scroller.clientWidth));
  });
}

function stackAriaLabel(period: TrendPeriod): string {
  const name = formatPeriodLong(period.id);
  if (period.gap) return `${name}: no data`;
  const bits = [`${name}: ${formatChf(period.spendCents)}`];
  for (const { key, cents } of periodTiers(period)) {
    if (cents > 0) bits.push(`${SPEND_TIER_LABEL[key]} ${formatChf(cents)}`);
  }
  return bits.join(', ');
}

function fillStackTrack(track: HTMLElement, period: TrendPeriod, max: number): void {
  if (period.gap || period.spendCents <= 0) {
    const fill = el('span', 'trend-col-fill');
    fill.style.height = period.gap ? '0' : '3px';
    track.appendChild(fill);
    return;
  }
  const stack = el('span', 'trend-col-stack');
  stack.style.height = `${(period.spendCents / max) * 100}%`;
  for (const { key, cents } of periodTiers(period)) {
    if (cents <= 0) continue;
    const seg = el('span', `trend-stack-seg is-${key}`);
    seg.style.height = `${(cents / period.spendCents) * 100}%`;
    stack.appendChild(seg);
  }
  track.appendChild(stack);
}

function fillSingleTrack(track: HTMLElement, cents: number, max: number, paintClass = ''): void {
  const fill = el('span', `trend-col-fill${paintClass ? ` ${paintClass}` : ''}`);
  fill.style.height = cents <= 0 ? '3px' : `${(Math.max(cents, 0) / max) * 100}%`;
  track.appendChild(fill);
}

function renderTierLegend(includeOther: boolean): HTMLElement {
  const legend = el('div', 'trend-legend');
  legend.setAttribute('role', 'list');
  const keys: SpendTier[] = includeOther ? ['need', 'want', 'gifting', 'other'] : ['need', 'want', 'gifting'];
  for (const key of keys) {
    const item = el('span', 'trend-legend-item');
    item.setAttribute('role', 'listitem');
    item.append(el('i', `trend-legend-swatch is-${key}`), document.createTextNode(SPEND_TIER_LABEL[key]));
    legend.appendChild(item);
  }
  return legend;
}

function renderTrendHero(trends: Trends): HTMLElement {
  const hero = el('section', 'summary-hero trend-hero');
  const essentials = trendChartMode === 'essentials';
  const focusName = formatPeriodLong(trends.focusId);
  hero.appendChild(el('div', 'summary-metric-label', `${essentials ? 'Essentials' : 'Spent'} in ${focusName}`));
  const amount = el('div', 'amount');
  const focusCents = trends.focus ? periodAmount(trends.focus, trendChartMode) : 0;
  amount.append(el('span', 'amount-ccy', 'CHF'), el('span', 'amount-num', formatAmountNumber(focusCents)));
  hero.appendChild(amount);
  const baseline = averageAmount(trends, trendChartMode);
  if (baseline != null && trends.focus) {
    const compare = el('div', 'trend-compare');
    const row = el('div', 'trend-compare-row');
    row.append(el('span', '', 'vs avg'));
    const delta = focusCents - baseline;
    const chip = deltaChip(delta, baseline > 0 ? delta / baseline : null);
    if (chip) row.append(chip);
    compare.appendChild(row);
    hero.appendChild(compare);
  }
  if (!trends.focus) {
    const unit = trends.granularity === 'year' ? 'year' : 'month';
    hero.appendChild(el('p', 'trend-note', `No data for this ${unit} yet.`));
  } else if (trends.granularity === 'month' && currentMonth()?.state !== 'closed') {
    hero.appendChild(el('p', 'trend-note', 'Month still open: totals count saved categories only.'));
  }
  return hero;
}

function renderTrendChart(trends: Trends): HTMLElement {
  const card = el('section', 'trend-card');
  const head = el('div', 'trend-card-head');
  const essentials = trendChartMode === 'essentials';
  head.append(el('h2', 'trend-card-title', essentials ? 'Cost of living' : 'Total costs'));
  head.appendChild(
    segmented<TrendChartMode>(
      'Chart',
      [
        { value: 'total', text: 'Total' },
        { value: 'essentials', text: 'Essentials' }
      ],
      trendChartMode,
      (value) => {
        trendChartMode = value;
        localStorage.setItem('trendChartMode', value);
        renderTrends();
      }
    )
  );
  card.appendChild(head);
  const avg = averageAmount(trends, trendChartMode);
  if (avg != null) card.appendChild(el('div', 'trend-card-avg', `Avg ${formatChf(avg)}`));
  if (!essentials) card.appendChild(renderTierLegend(trendsHasOther(trends)));
  const max = Math.max(...trends.periods.map((period) => periodAmount(period, trendChartMode)), avg ?? 0, 1);
  const scroller = el('div', 'trend-chart-scroll');
  const chart = el('div', `trend-chart${essentials ? ' is-essentials' : ' is-stack'}`);
  chart.style.setProperty('--cols', String(trends.periods.length));
  if (avg != null) appendAvgLine(chart, avg, max);
  const known = knownTrendYms();
  trends.periods.forEach((period, index) => {
    const selectable = ymForPeriod(period.id, known, selectedYm()) != null;
    const col = el(
      'button',
      `trend-col press${period.id === trends.focusId ? ' is-focus' : ''}${period.gap ? ' is-gap' : ''}`
    );
    col.type = 'button';
    col.disabled = !selectable;
    const name = formatPeriodLong(period.id);
    const cents = periodAmount(period, trendChartMode);
    col.setAttribute(
      'aria-label',
      essentials ? (period.gap ? `${name}: no data` : `${name}: ${formatChf(cents)}`) : stackAriaLabel(period)
    );
    if (period.id === trends.focusId) col.setAttribute('aria-current', 'true');
    const track = el('span', 'trend-col-track');
    if (essentials) fillSingleTrack(track, period.gap ? 0 : cents, max, 'is-need');
    else fillStackTrack(track, period, max);
    col.append(track, periodColumnLabel(period.id, index, trends.granularity));
    col.addEventListener('click', () => pickTrendPeriod(period.id));
    chart.appendChild(col);
  });
  scroller.appendChild(chart);
  card.appendChild(scroller);
  scrollChartToFocus(scroller);
  return card;
}

function renderTrendStats(trends: Trends): HTMLElement {
  const grid = el('section', 'trend-stats');
  const stat = (label: string, value: string, sub = ''): void => {
    const box = el('div', 'trend-stat');
    box.append(el('div', 'summary-metric-label', label), el('div', 'summary-metric-value', value));
    if (sub) box.append(el('div', 'trend-stat-sub', sub));
    grid.appendChild(box);
  };
  const avg = averageAmount(trends, trendChartMode);
  const { highest, lowest } = chartExtrema(trends, trendChartMode);
  const per = trends.granularity === 'year' ? 'per year' : 'per month';
  stat('Average', avg == null ? '\u2014' : formatChf(avg), per);
  if (highest) stat('Highest', formatChf(periodAmount(highest, trendChartMode)), formatPeriodCompact(highest.id));
  if (lowest) stat('Lowest', formatChf(periodAmount(lowest, trendChartMode)), formatPeriodCompact(lowest.id));
  return grid;
}

function renderCashFlow(trends: Trends): HTMLElement | null {
  if (!trends.hasIncome) return null;
  const card = el('section', 'trend-card');
  const head = el('div', 'trend-card-head');
  head.append(el('h2', 'trend-card-title', 'Income vs spending'));
  card.appendChild(head);
  const present = trends.periods.filter((period) => !period.gap);
  const max = Math.max(...present.map((period) => Math.max(period.incomeCents, period.spendCents)), 1);
  const list = el('div', 'cashflow');
  for (const period of [...present].reverse()) {
    const row = el('div', `cashflow-row${period.id === trends.focusId ? ' is-focus' : ''}`);
    const top = el('div', 'cashflow-top');
    top.append(el('span', 'cashflow-month', formatPeriodLong(period.id)));
    const net = el('span', `cashflow-net${period.netCents >= 0 ? ' accept' : ' warn'}`);
    net.textContent =
      period.incomeCents > 0
        ? `${period.netCents >= 0 ? 'Saved' : 'Overspent'} ${formatChf(Math.abs(period.netCents))}` +
          (period.savingsRate != null ? ` · ${Math.round(period.savingsRate * 100)}%` : '')
        : 'No income recorded';
    top.append(net);
    const bars = el('div', 'cashflow-bars');
    const bar = (cls: string, cents: number, label: string): void => {
      const line = el('div', `cashflow-bar ${cls}`);
      const fill = el('span');
      fill.style.width = `${(Math.max(cents, 0) / max) * 100}%`;
      line.append(el('span', 'cashflow-bar-label', label), el('span', 'cashflow-bar-track'), el('span', 'cashflow-bar-amt', formatChf(cents)));
      line.querySelector('.cashflow-bar-track')!.appendChild(fill);
      bars.appendChild(line);
    };
    bar('in', period.incomeCents, 'In');
    bar('out', period.spendCents, 'Out');
    row.append(top, bars);
    list.appendChild(row);
  }
  card.appendChild(list);
  return card;
}

function renderMovers(trends: Trends): HTMLElement | null {
  const { up, down } = biggestMovers(trends);
  if (up.length === 0 && down.length === 0) return null;
  const card = el('section', 'trend-card');
  const head = el('div', 'trend-card-head');
  head.append(el('h2', 'trend-card-title', 'Biggest changes'), el('span', 'trend-card-aside', 'vs avg'));
  card.appendChild(head);
  const list = el('div', 'movers');
  for (const row of [...up, ...down]) {
    const item = el('div', 'mover');
    const avatar = categoryAvatar(row.paintId);
    const text = el('div', 'mover-text');
    text.append(el('div', 'mover-name', row.label));
    text.append(
      el('div', 'mover-sub', `${formatAmountNumber(row.baselineCents ?? 0)} \u2192 ${formatAmountNumber(row.focusCents)}`)
    );
    item.append(avatar, text);
    const chip = deltaChip(row.deltaCents, row.deltaRatio);
    if (chip) item.append(chip);
    list.appendChild(item);
  }
  card.appendChild(list);
  return card;
}

function sparkline(row: TrendRow, focusId: string): HTMLElement {
  const spark = el('div', 'spark');
  spark.setAttribute('aria-hidden', 'true');
  const max = Math.max(...row.byPeriod.map((point) => point.cents ?? 0), 1);
  for (const point of row.byPeriod) {
    const bar = el('span', `spark-bar${point.id === focusId ? ' is-focus' : ''}${point.cents == null ? ' is-gap' : ''}`);
    bar.style.height = `${Math.max(((point.cents ?? 0) / max) * 100, point.cents ? 6 : 0)}%`;
    spark.appendChild(bar);
  }
  applyCategoryPaint(spark, paintForCategory(row.paintId));
  return spark;
}

function renderCategoryChart(row: TrendRow, trends: Trends): HTMLElement {
  const wrap = el('div', 'trend-group-chart');
  const avg = row.baselineCents;
  if (avg != null) wrap.appendChild(el('div', 'trend-cat-avg', `Avg ${formatChf(avg)}`));
  const max = Math.max(...row.byPeriod.map((point) => point.cents ?? 0), avg ?? 0, 1);
  const scroller = el('div', 'trend-chart-scroll');
  const chart = el('div', 'trend-chart is-cat');
  chart.style.setProperty('--cols', String(row.byPeriod.length));
  applyCategoryPaint(chart, paintForCategory(row.paintId));
  if (avg != null) appendAvgLine(chart, avg, max);
  const known = knownTrendYms();
  const gapIds = new Set(trends.periods.filter((period) => period.gap).map((period) => period.id));
  row.byPeriod.forEach((point, index) => {
    const gap = point.cents == null || gapIds.has(point.id);
    const selectable = ymForPeriod(point.id, known, selectedYm()) != null;
    const col = el('button', `trend-col press${point.id === trends.focusId ? ' is-focus' : ''}${gap ? ' is-gap' : ''}`);
    col.type = 'button';
    col.disabled = !selectable;
    const name = formatPeriodLong(point.id);
    const cents = point.cents ?? 0;
    col.setAttribute('aria-label', gap ? `${name}: no data` : `${name}: ${formatChf(cents)}`);
    if (point.id === trends.focusId) col.setAttribute('aria-current', 'true');
    const value = el('span', 'trend-col-value', gap ? '' : formatChartValue(cents));
    const track = el('span', 'trend-col-track');
    fillSingleTrack(track, gap ? 0 : cents, max, 'is-cat');
    col.append(value, track, periodColumnLabel(point.id, index, trends.granularity));
    col.addEventListener('click', () => pickTrendPeriod(point.id));
    chart.appendChild(col);
  });
  scroller.appendChild(chart);
  wrap.appendChild(scroller);
  scrollChartToFocus(scroller);
  return wrap;
}

function trendRowButton(row: TrendRow, trends: Trends, opts: { avatar: boolean; expanded?: boolean; onToggle?: () => void }): HTMLElement {
  const node = el(opts.onToggle ? 'button' : 'div', `trend-row${opts.onToggle ? ' press' : ''}${opts.avatar ? '' : ' is-leaf'}`);
  if (node instanceof HTMLButtonElement) {
    node.type = 'button';
    node.setAttribute('aria-expanded', opts.expanded ? 'true' : 'false');
    node.addEventListener('click', opts.onToggle!);
  }
  if (opts.avatar) node.append(categoryAvatar(row.paintId));
  const body = el('div', 'trend-row-body');
  const top = el('div', 'trend-row-top');
  top.append(el('span', 'trend-row-name', row.label), el('span', 'trend-row-amt', formatChf(row.focusCents)));
  const bottom = el('div', 'trend-row-bottom');
  const chip = deltaChip(row.deltaCents, row.deltaRatio, { compact: true });
  bottom.append(
    el('span', 'trend-row-base', row.baselineCents == null ? '\u2014' : `Avg ${formatChf(row.baselineCents)}`)
  );
  if (chip) bottom.append(chip);
  body.append(top, bottom);
  node.append(body, sparkline(row, trends.focusId));
  return node;
}

function renderTrendGroup(row: TrendRow, trends: Trends): HTMLElement {
  const item = el('div', 'trend-item');
  const expanded = openTrendGroups.has(row.id);
  item.appendChild(
    trendRowButton(row, trends, {
      avatar: true,
      expanded,
      onToggle: () => {
        openTrendGroups = toggleAccordion(openTrendGroups, row.id);
        item.replaceWith(renderTrendGroup(row, trends));
      }
    })
  );
  if (expanded) {
    const detail = el('div', 'trend-group-detail');
    detail.appendChild(renderCategoryChart(row, trends));
    const children = el('div', 'trend-children');
    for (const leaf of row.leaves) children.appendChild(trendRowButton(leaf, trends, { avatar: false }));
    detail.appendChild(children);
    item.appendChild(detail);
  }
  return item;
}

function renderTrendCategories(trends: Trends): HTMLElement {
  const card = el('section', 'trend-card');
  const head = el('div', 'trend-card-head');
  head.append(el('h2', 'trend-card-title', 'Categories'));
  card.appendChild(head);
  if (trends.groups.length === 0) {
    card.appendChild(el('div', 'empty', 'No categorised spending in this range.'));
    return card;
  }
  const list = el('div', 'trend-list');
  for (const row of trends.groups) list.appendChild(renderTrendGroup(row, trends));
  card.appendChild(list);
  return card;
}

function trendKey(range: { from: string; to: string }): string {
  return `${range.from}|${range.to}`;
}

function currentTrendRange(): { from: string; to: string } | null {
  const ym = selectedYm();
  if (!ym) return null;
  return trendRange(knownTrendYms(), ym, trendGranularity === 'year' ? 'all' : trendSpan);
}

async function loadTrends(): Promise<void> {
  const range = currentTrendRange();
  if (!range) return;
  const key = trendKey(range);
  const request = ++trendRequest;
  try {
    const report = await getReport(range.from, range.to);
    if (request !== trendRequest) return;
    trendReport = { key, report };
    if (view === 'trends') renderTrends();
  } catch (err) {
    if (request !== trendRequest) return;
    trendsEl.replaceChildren(el('div', 'empty', err instanceof Error ? err.message : 'Could not load trends.'));
  }
}

/** Keep the current chart on screen while a fresh report loads after a write or month change. */
function refreshTrends(): void {
  const range = currentTrendRange();
  const cached = range != null && trendReport?.key === trendKey(range);
  renderTrends();
  if (cached) void loadTrends();
}

function renderTrends(): void {
  const range = currentTrendRange();
  trendsEl.replaceChildren();
  const toolbar = el('div', 'trend-toolbar');
  toolbar.appendChild(
    segmented<TrendGranularity>(
      'Granularity',
      TREND_GRANULARITIES.map((value) => ({ value, text: value === 'month' ? 'Month' : 'Year' })),
      trendGranularity,
      (value) => {
        trendGranularity = value;
        localStorage.setItem('trendGranularity', value);
        renderTrends();
      }
    )
  );
  if (trendGranularity === 'month') {
    toolbar.appendChild(
      segmented<TrendSpan>(
        'Range',
        TREND_SPANS.map((span) => ({ value: span, text: trendSpanLabel(span) })),
        trendSpan,
        (value) => {
          trendSpan = value;
          localStorage.setItem('trendSpan', String(value));
          renderTrends();
        }
      )
    );
  }
  trendsEl.appendChild(toolbar);
  if (!range) {
    trendsEl.appendChild(el('div', 'empty', 'No months yet.'));
    return;
  }
  if (!trendReport || trendReport.key !== trendKey(range)) {
    trendsEl.appendChild(el('div', 'empty trend-loading', 'Loading trends…'));
    void loadTrends();
    return;
  }
  const trends = buildTrends(trendReport.report, categories, selectedYm(), trendGranularity);
  const present = trends.periods.filter((period) => !period.gap);
  if (present.length === 0) {
    trendsEl.appendChild(el('div', 'empty', 'No spending recorded in this range.'));
    return;
  }
  trendsEl.append(renderTrendHero(trends), renderTrendChart(trends), renderTrendStats(trends));
  const cash = renderCashFlow(trends);
  if (cash) trendsEl.appendChild(cash);
  const movers = renderMovers(trends);
  if (movers) trendsEl.appendChild(movers);
  trendsEl.appendChild(renderTrendCategories(trends));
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
  if (pickerCard) {
    const next = findCard(pickerCard);
    pickerCard = next?.kind === 'tx' ? next : null;
  }
}

async function reload(): Promise<void> {
  const ym = selectedYm();
  if (!ym) {
    cards = [];
    ledgerLines = [];
    renderList();
    renderSummary();
    return;
  }
  localStorage.setItem('reviewMonth', ym);
  const [queue, ledger] = await Promise.all([getQueue(ym, 'full'), getLedger(ym)]);
  cards = queue.cards;
  ledgerLines = ledger.lines;
  undoEl.hidden = lastUndo === null;
  renderList();
  renderSummary();
  if (view === 'trends') refreshTrends();
  else trendReport = null;
  if (view === 'bills') renderBills();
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
  void reloadBills();
}

async function postFor(card: TxCardJson, verdict: DecisionBody['verdict'], note?: string, rememberMerchant = remember()): Promise<void> {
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

function openPicker(target: PickerTarget, card?: TxCardJson, partIndex?: number): void {
  closeOpenReveal();
  pickerTarget = target;
  if (partIndex !== undefined) splitPartIndex = partIndex;
  pickerCard = card ?? (sheetCard?.kind === 'tx' ? sheetCard : null);
  pickerSearch.value = '';
  pickerAddGroup = null;
  pickerAddError = '';
  $('picker-title').textContent =
    target === 'change' || target === 'change-part' || target === 'manual' || target === 'bill'
      ? 'Choose category'
      : 'Split category';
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
  if (pickerTarget === 'manual' && !q) {
    const none = document.createElement('button');
    none.type = 'button';
    none.className = 'category-item press';
    none.textContent = 'Uncategorised';
    none.addEventListener('click', () => void selectCategory(''));
    pickerList.appendChild(none);
  }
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
    if (isIgnore(id)) {
      pendingIgnore = { card, remember: remember() };
      openIgnoreNote(card);
      return;
    }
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
  if (pickerTarget === 'bill') {
    if (billDraft) {
      billDraft.category = id;
      renderBillSheet();
    }
    return;
  }
  if (pickerTarget === 'manual') {
    manualCategory = id;
    paintManualCategory();
    return;
  }
  if (pickerTarget === 'split-a') evenCats.a = id;
  else if (pickerTarget === 'split-b') evenCats.b = id;
  else customParts[splitPartIndex] && (customParts[splitPartIndex]!.category = id);
  renderSplitRows();
}

async function postDecisionAndReload(body: DecisionBody): Promise<void> {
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
    a.addEventListener('click', () => openPicker('split-a', card));
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'split-cat press';
    b.textContent = evenCats.b ? categoryLabel(evenCats.b) : 'Others';
    applyCategoryPaint(b, evenCats.b ? paintForCategory(evenCats.b) : null);
    b.addEventListener('click', () => openPicker('split-b', card));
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
      openPicker('split-part', card, i);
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
  if (!card?.payback?.links.length) {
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
  if (!card?.decision) {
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
    openPicker('change', card);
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
  setBusy(true);
  try {
    await unlinkSelfTransfer(card.tx.id);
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
  if (!card) {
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
  if (!lastUndo) {
    return;
  }
  setBusy(true);
  try {
    await undoDecision(lastUndo.txId, lastUndo.expectedRev);
    lastUndo = null;
    haptic();
    showMessage('');
    await reload();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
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
  setBusy(true);
  showManualError('');
  try {
    await addManualEntry({
      booked_on: bookedOn,
      item,
      amount_cents,
      source: manualSource,
      ...(merchant ? { merchant_raw: merchant } : {}),
      ...(manualCategory ? { category: manualCategory } : {}),
      ...(note ? { note } : {})
    });
    dismissSheet(manualEl);
    showMessage('Saved.', 'ok');
    const monthBody = await listMonths();
    months = monthBody.months;
    fillMonths();
    if (bookedOn.slice(0, 7) === selectedYm()) await reload();
  } catch (err) {
    showManualError(err instanceof Error ? err.message : 'Request failed');
  } finally {
    setBusy(false);
  }
}

function onDetailClick(e: Event): void {
  const target = (e.target as HTMLElement).closest('button');
  if (!target) return;
  const card = sheetCard?.kind === 'tx' ? sheetCard : undefined;
  switch (target.id) {
    case 'btn-change':
    case 'btn-chip-category':
      if (card) openPicker('change', card);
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
      if (sheetCard?.kind === 'fixed_flag') void updateFlagBill(sheetCard);
      break;
    default:
      break;
  }
}

async function reloadBills(): Promise<void> {
  billsPayload = await listBills();
  renderBills();
}

function draftShare(): BillShareJson | null {
  if (!billDraft?.shared) return null;
  const numerator = Number(billDraft.shareNum) || 1;
  const denominator = Number(billDraft.shareDen) || 1;
  return { numerator, denominator };
}

function draftFromBill(row: BillJson): BillDraft {
  const share = row.share_of;
  return {
    billId: row.bill_id,
    isNew: false,
    label: row.label,
    group: row.group,
    category: row.category,
    charge: formatAmountNumber(row.charge_cents),
    periodMonths: row.period_months,
    nextRenewal: row.next_renewal ?? '',
    merchantPatterns: row.merchant_patterns.join('\n'),
    shared: row.shared || !!share,
    shareNum: String(share?.numerator ?? 1),
    shareDen: String(share?.denominator ?? 1),
    paidBack: row.paid_back_cents ? formatAmountNumber(row.paid_back_cents) : '',
    versions: row.versions ?? [row],
    cancelledOn: row.cancelled_on,
    endsOn: row.ends_on ?? '',
    ended: row.ended,
    statusChip: row.status?.chip,
    changeFromMonth: ymNow()
  };
}

function emptyDraft(): BillDraft {
  return {
    isNew: true,
    label: '',
    group: 'bills',
    category: '',
    charge: '',
    periodMonths: 1,
    nextRenewal: '',
    merchantPatterns: '',
    shared: false,
    shareNum: '1',
    shareDen: '1',
    paidBack: '',
    versions: [],
    cancelledOn: null,
    endsOn: '',
    ended: false,
    changeFromMonth: ymNow()
  };
}

function readBillFields(): void {
  if (!billDraft) return;
  const label = document.getElementById('bill-label');
  const charge = document.getElementById('bill-charge');
  const period = document.getElementById('bill-period');
  const next = document.getElementById('bill-next');
  const patterns = document.getElementById('bill-patterns');
  const shareNum = document.getElementById('bill-share-num');
  const shareDen = document.getElementById('bill-share-den');
  const paidBack = document.getElementById('bill-paid-back');
  const ends = document.getElementById('bill-ends-on');
  const from = document.getElementById('bill-from-month');
  if (label instanceof HTMLInputElement) billDraft.label = label.value;
  if (charge instanceof HTMLInputElement) billDraft.charge = charge.value;
  if (period instanceof HTMLInputElement) billDraft.periodMonths = Math.max(1, Number(period.value) || 1);
  if (next instanceof HTMLInputElement) billDraft.nextRenewal = next.value;
  if (patterns instanceof HTMLTextAreaElement) billDraft.merchantPatterns = patterns.value;
  if (shareNum instanceof HTMLInputElement) billDraft.shareNum = shareNum.value;
  if (shareDen instanceof HTMLInputElement) billDraft.shareDen = shareDen.value;
  if (paidBack instanceof HTMLInputElement) billDraft.paidBack = paidBack.value;
  if (ends instanceof HTMLInputElement) billDraft.endsOn = ends.value;
  if (from instanceof HTMLInputElement) billDraft.changeFromMonth = from.value;
}

function billWriteBody(effectiveFrom: string): Parameters<typeof createBill>[0] {
  if (!billDraft) throw new Error('missing bill draft');
  const charge = parseChfToCents(billDraft.charge);
  const share = draftShare();
  const amount = monthlyFromCharge(charge, billDraft.periodMonths, share);
  const paidBackRaw = billDraft.paidBack.trim();
  const paidBack = paidBackRaw ? parseChfToCents(paidBackRaw) : 0;
  const patterns = billDraft.merchantPatterns
    .split('\n')
    .map((row) => row.trim())
    .filter(Boolean);
  return {
    ...(billDraft.billId ? { bill_id: billDraft.billId } : {}),
    effective_from: effectiveFrom,
    amount_cents: amount,
    category: billDraft.category,
    label: billDraft.label.trim(),
    period_months: billDraft.periodMonths,
    next_renewal: billDraft.nextRenewal || null,
    group: billDraft.group,
    merchant_patterns: patterns,
    share_of: share,
    paid_back_cents: paidBack
  };
}

function groupAvatar(group: BillGroup, categoryId: string): HTMLElement {
  const node = document.createElement('div');
  node.className = `avatar avatar-group-${group}`;
  node.setAttribute('aria-hidden', 'true');
  node.appendChild(categoryId ? categoryIconSvg(categoryId) : createLucideIcon('receipt'));
  return node;
}

function renderBills(): void {
  billsEl.replaceChildren();
  if (!billsPayload) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No bills yet.';
    billsEl.appendChild(empty);
    return;
  }
  const { live, ended } = partitionBills(billsPayload.bills);
  const totals = billsPayload.totals;
  const hero = document.createElement('section');
  hero.className = 'bills-hero';
  const label = document.createElement('div');
  label.className = 'bills-hero-label';
  label.textContent = 'Total';
  const amounts = document.createElement('div');
  amounts.className = 'bills-hero-amounts';
  const month = document.createElement('div');
  month.className = 'bills-hero-month';
  month.textContent = formatChf(totals.total_cents);
  const year = document.createElement('div');
  year.className = 'bills-hero-year';
  year.textContent = `${formatChf(totals.total_cents * 12)} / year`;
  amounts.append(month, year);
  const caption = document.createElement('div');
  caption.className = 'bills-caption';
  caption.textContent = `Total = bills + commitments. Apps ${formatChf(totals.apps_cents)}/mo are shown separately.`;
  hero.append(label, amounts, caption);
  const upcoming = billsPayload.bills.filter((row) => {
    if (row.status?.kind === 'ended' || !row.next_renewal) return false;
    const next = row.next_renewal.length === 7 ? `${row.next_renewal}-01` : row.next_renewal;
    const today = new Date().toISOString().slice(0, 10);
    const until = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86400000).toISOString().slice(0, 10);
    return next >= today && next <= until;
  });
  const soon = document.createElement('div');
  soon.className = 'bills-upcoming';
  soon.textContent =
    upcoming.length === 0
      ? 'No renewals in the next 30 days'
      : `Upcoming: ${upcoming.map((row) => row.label).join(', ')}`;
  hero.appendChild(soon);
  billsEl.appendChild(hero);

  for (const group of BILL_GROUP_ORDER) {
    const rows = live[group];
    const section = document.createElement('section');
    section.className = 'bills-section';
    const head = document.createElement('div');
    head.className = 'bills-section-head';
    const title = document.createElement('h2');
    title.textContent = BILL_GROUP_LABEL[group];
    const sub = document.createElement('div');
    sub.className = 'bills-section-sub';
    const monthly = groupMonthlyTotal(rows);
    sub.textContent = `${formatChf(monthly)}/mo · ${formatChf(monthly * 12)}/yr`;
    head.append(title, sub);
    section.appendChild(head);
    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'None';
      empty.style.padding = '8px 16px 16px';
      section.appendChild(empty);
    } else {
      for (const row of rows) section.appendChild(renderBillRow(row));
    }
    billsEl.appendChild(section);
  }

  if (ended.length > 0) {
    const section = document.createElement('section');
    section.className = 'bills-section';
    const head = document.createElement('div');
    head.className = 'bills-section-head';
    const title = document.createElement('h2');
    title.textContent = 'Ended';
    head.appendChild(title);
    section.appendChild(head);
    for (const row of ended) section.appendChild(renderBillRow(row));
    billsEl.appendChild(section);
  }
}

function renderBillRow(row: BillJson): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'bill-row press';
  const ident = document.createElement('div');
  ident.className = 'bill-id';
  const title = document.createElement('div');
  title.className = 'bill-title';
  title.textContent = row.label;
  const meta = document.createElement('div');
  meta.className = 'bill-meta';
  meta.append(frequencyLabel(row.period_months));
  const chip = document.createElement('span');
  const kind = row.status?.kind ?? 'active';
  chip.className = `bill-chip ${kind === 'cancelled' ? 'cancelled' : kind === 'ended' ? 'ended' : 'renews'}`;
  chip.textContent = row.status?.chip ?? 'Active';
  meta.appendChild(chip);
  ident.append(title, meta);
  const paidHint = paidBackRowHint(row);
  const hint = paidHint ?? shareRowHint(row);
  const end = document.createElement('div');
  end.className = 'bill-end';
  const amt = document.createElement('div');
  amt.className = 'bill-amt';
  amt.textContent = formatChf(billNetCents(row));
  const muted = document.createElement('div');
  muted.className = 'bill-amt-muted';
  muted.textContent = hint
    ? 'per month'
    : row.charge_cents === row.amount_cents
      ? 'per month'
      : `${formatChf(row.charge_cents)} per charge`;
  end.append(amt, muted);
  btn.append(groupAvatar(row.group, row.category), ident, end);
  if (hint) {
    const share = document.createElement('div');
    share.className = 'bill-share-hint';
    share.textContent = hint;
    btn.appendChild(share);
  }
  btn.addEventListener('click', () => openBillSheet(row));
  return btn;
}

function field(label: string, input: HTMLElement): HTMLLabelElement {
  const wrap = document.createElement('label');
  wrap.append(label, input);
  return wrap;
}

function renderBillSheet(): void {
  const draft = billDraft;
  billBody.replaceChildren();
  billActions.replaceChildren();
  if (!draft) return;
  $('bill-title').textContent = draft.isNew ? 'Add bill' : draft.label || 'Bill';
  const form = document.createElement('div');
  form.className = 'form';
  const label = document.createElement('input');
  label.id = 'bill-label';
  label.type = 'text';
  label.value = draft.label;
  label.placeholder = 'Example Streaming';
  const groups = document.createElement('div');
  groups.className = 'seg';
  for (const group of BILL_GROUP_ORDER) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = group === draft.group ? 'active' : '';
    btn.textContent = BILL_GROUP_LABEL[group];
    btn.addEventListener('click', () => {
      readBillFields();
      if (billDraft) billDraft.group = group;
      renderBillSheet();
    });
    groups.appendChild(btn);
  }
  const cat = document.createElement('button');
  cat.type = 'button';
  cat.className = 'btn btn-secondary press';
  cat.textContent = draft.category ? categoryLabel(draft.category) : 'Choose category';
  cat.addEventListener('click', () => {
    readBillFields();
    openPicker('bill');
  });
  const charge = document.createElement('input');
  charge.id = 'bill-charge';
  charge.type = 'text';
  charge.inputMode = 'decimal';
  charge.value = draft.charge;
  charge.placeholder = '20.00';
  const paidBack = document.createElement('input');
  paidBack.id = 'bill-paid-back';
  paidBack.type = 'text';
  paidBack.inputMode = 'decimal';
  paidBack.value = draft.paidBack;
  paidBack.placeholder = '0.00';
  const period = document.createElement('input');
  period.id = 'bill-period';
  period.type = 'number';
  period.min = '1';
  period.max = '60';
  period.value = String(draft.periodMonths);
  const next = document.createElement('input');
  next.id = 'bill-next';
  next.type = 'date';
  next.value = draft.nextRenewal.length === 10 ? draft.nextRenewal : '';
  const patterns = document.createElement('textarea');
  patterns.id = 'bill-patterns';
  patterns.rows = 3;
  patterns.placeholder = 'One merchant pattern per line';
  patterns.value = draft.merchantPatterns;
  const shareToggle = document.createElement('button');
  shareToggle.type = 'button';
  shareToggle.className = 'btn btn-ghost press';
  shareToggle.textContent = draft.shared ? 'Shared' : 'Not shared';
  shareToggle.addEventListener('click', () => {
    readBillFields();
    if (!billDraft) return;
    billDraft.shared = !billDraft.shared;
    if (billDraft.shared && billDraft.shareDen === '1') billDraft.shareDen = '5';
    renderBillSheet();
  });
  form.append(
    field('Label', label),
    field('Group', groups),
    field('Category', cat),
    field('Amount per charge', charge),
    field('Paid back by others', paidBack),
    field('Frequency (months)', period),
    field('Next renewal', next),
    field('Merchant patterns', patterns),
    field('Shared', shareToggle)
  );
  if (draft.shared) {
    const frac = document.createElement('div');
    frac.className = 'share-frac';
    const num = document.createElement('input');
    num.id = 'bill-share-num';
    num.type = 'number';
    num.min = '1';
    num.value = draft.shareNum;
    const slash = document.createElement('span');
    slash.textContent = '/';
    const den = document.createElement('input');
    den.id = 'bill-share-den';
    den.type = 'number';
    den.min = '1';
    den.value = draft.shareDen;
    frac.append(num, slash, den);
    form.append(
      field(
        shareCaption({
          shared: true,
          share_of: draftShare(),
          charge_cents: 0,
          amount_cents: 0
        }) ?? 'Shared — your share',
        frac
      )
    );
  }
  if (draft.versions.length > 0) {
    const hist = document.createElement('div');
    hist.className = 'bill-history';
    const h = document.createElement('div');
    h.className = 'bills-hero-label';
    h.textContent = 'Version history';
    hist.appendChild(h);
    for (const ver of [...draft.versions].sort((a, b) => b.version - a.version)) {
      const row = document.createElement('div');
      row.className = 'bill-history-row';
      const left = document.createElement('span');
      left.textContent = formatChf(billNetCents(ver));
      const right = document.createElement('span');
      right.textContent = `from ${ver.effective_from}`;
      row.append(left, right);
      hist.appendChild(row);
    }
    form.appendChild(hist);
  }
  const fromMonth = document.createElement('input');
  fromMonth.id = 'bill-from-month';
  fromMonth.type = 'month';
  fromMonth.value = draft.changeFromMonth;
  form.append(field('Change amount from month', fromMonth));
  const ends = document.createElement('input');
  ends.id = 'bill-ends-on';
  ends.type = 'date';
  ends.value = draft.endsOn;
  form.append(field('Ends on', ends));
  billBody.appendChild(form);
  billActions.className = 'dialog-sheet-footer';
  const err = document.createElement('div');
  err.id = 'bill-error';
  err.className = 'banner error span-2';
  err.hidden = true;
  billActions.append(
    err,
    actionButton('btn-bill-save', draft.isNew ? 'Add bill' : 'Save', 'btn-primary span-2')
  );
  if (!draft.isNew) {
    billActions.append(actionButton('btn-bill-amount', 'Change from month', 'btn-secondary'));
    if (draft.cancelledOn) {
      billActions.append(actionButton('btn-bill-undo-cancel', 'Undo cancel', 'btn-ghost'));
    } else {
      billActions.append(actionButton('btn-bill-cancel', 'Mark cancelled', 'btn-ghost'));
    }
    if (!draft.ended) billActions.append(actionButton('btn-bill-end', 'End bill', 'btn-ghost span-2'));
  }
}

function openBillSheet(row?: BillJson): void {
  billDraft = row ? draftFromBill(row) : emptyDraft();
  renderBillSheet();
  openSheet(billEl);
}

async function updateFlagBill(card: FlagCardJson): Promise<void> {
  if (card.matched_amount_cents == null) {
    return;
  }
  setBusy(true);
  try {
    await updateBillFromMonth(card.bill_id, { month: card.month, charge_cents: card.matched_amount_cents });
    showMessage('Bill updated.', 'ok');
    await reload();
    await reloadBills();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function saveBillDraft(fromMonth?: string): Promise<void> {
  readBillFields();
  if (!billDraft) return;
  if (!billDraft.label.trim() || !billDraft.category) {
    showMessage('Label and category are required.', 'error');
    return;
  }
  setBusy(true);
  try {
    const effective = fromMonth || ymNow();
    const body = billWriteBody(effective);
    if (billDraft.isNew) await createBill(body);
    else await createBillVersion(billDraft.billId!, body);
    dismissSheet(billEl);
    billDraft = null;
    showMessage('Saved.', 'ok');
    await reloadBills();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
  }
}

async function onBillAction(id: string): Promise<void> {
  readBillFields();
  if (!billDraft) return;
  if (id === 'btn-bill-save') {
    await saveBillDraft(ymNow());
    return;
  }
  if (id === 'btn-bill-amount') {
    await saveBillDraft(billDraft.changeFromMonth || ymNow());
    return;
  }
  if (!billDraft.billId) return;
  setBusy(true);
  try {
    if (id === 'btn-bill-cancel') {
      if (!billDraft.endsOn) {
        showMessage('Pick an ends-on date, then mark cancelled.', 'error');
        setBusy(false);
        return;
      }
      await cancelBill(billDraft.billId, { ends_on: billDraft.endsOn });
    } else if (id === 'btn-bill-undo-cancel') {
      await undoCancelBill(billDraft.billId);
    } else if (id === 'btn-bill-end') {
      await endBill(billDraft.billId, billDraft.endsOn ? { ends_on: billDraft.endsOn } : {});
    }
    dismissSheet(billEl);
    billDraft = null;
    showMessage('Saved.', 'ok');
    await reloadBills();
  } catch (err) {
    handleWriteError(err);
  } finally {
    setBusy(false);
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
      if (next === 'trends') renderTrends();
      if (next === 'bills') {
        renderBills();
        void reloadBills();
      }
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
  lastUndo = null;
  openGroups = new Set();
  openLeaves = new Set();
  void reload();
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
pickerSearch.addEventListener('input', () => renderPicker(pickerSearch.value));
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
$('manual-category').addEventListener('click', () => openPicker('manual'));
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
addBillEl.append(createLucideIcon('plus'));
addBillEl.addEventListener('click', () => openBillSheet());
billActions.addEventListener('click', (e) => {
  const target = (e.target as HTMLElement).closest('button');
  if (!target) return;
  void onBillAction(target.id);
});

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

void load().catch((err) => {
  showMessage(err instanceof Error ? err.message : 'Failed to load', 'error');
});
void loadBuildStamp();
registerServiceWorker();
