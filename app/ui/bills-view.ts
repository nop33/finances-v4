import {
  cancelBill,
  createBill,
  createBillVersion,
  endBill,
  undoCancelBill,
  updateBillFromMonth,
  type BillGroup,
  type BillJson,
  type BillShareJson,
  type FlagCardJson
} from './api.js';
import {
  BILL_GROUP_LABEL,
  BILL_GROUP_ORDER,
  billNetCents,
  frequencyLabel,
  groupMonthlyTotal,
  monthlyFromCharge,
  paidBackRowHint,
  partitionBills,
  shareCaption,
  shareRowHint
} from './bills.js';
import { categoryIconSvg } from './category-icon.js';
import type { CategoryPicker } from './category-picker.js';
import type { Ledger, LedgerSnapshot } from './ledger-state.js';
import { createLucideIcon } from './lucide.js';
import { formatAmountNumber, formatChf, parseChfToCents } from './money.js';
import { dismissSheet, openSheet } from './sheet.js';

export type BillsDeps = {
  root: HTMLElement;
  dialog: HTMLDialogElement;
  addButton: HTMLButtonElement;
  ledger: Ledger;
  picker: CategoryPicker;
  createBill: typeof createBill;
  createBillVersion: typeof createBillVersion;
  cancelBill: typeof cancelBill;
  undoCancelBill: typeof undoCancelBill;
  endBill: typeof endBill;
  updateBillFromMonth: typeof updateBillFromMonth;
  showMessage: (text: string, kind?: 'error' | 'ok' | '') => void;
  setBusy: (next: boolean) => void;
  nowYm?: () => string;
};

export type BillsPage = {
  show(): void;
  updateFromFlag(card: FlagCardJson): Promise<void>;
  showError(text: string): boolean;
};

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

function defaultNowYm(): string {
  return new Date().toISOString().slice(0, 7);
}

function must<T extends Element>(root: ParentNode, selector: string): T {
  const node = root.querySelector(selector);
  if (!node) throw new Error(`missing ${selector}`);
  return node as T;
}

function categoryLabel(categories: ReadonlyArray<{ id: string; group: string; leaf: string }>, id: string): string {
  const cat = categories.find((row) => row.id === id);
  return cat ? `${cat.group} / ${cat.leaf}` : id;
}

function actionButton(id: string, label: string, className: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = id;
  btn.className = `btn ${className} press`;
  btn.textContent = label;
  return btn;
}

function field(label: string, input: HTMLElement): HTMLLabelElement {
  const wrap = document.createElement('label');
  wrap.append(label, input);
  return wrap;
}

function groupAvatar(group: BillGroup, categoryId: string): HTMLElement {
  const node = document.createElement('div');
  node.className = `avatar avatar-group-${group}`;
  node.setAttribute('aria-hidden', 'true');
  node.appendChild(categoryId ? categoryIconSvg(categoryId) : createLucideIcon('receipt'));
  return node;
}

export function mountBills(deps: BillsDeps): BillsPage {
  const { root, dialog, addButton, ledger, picker } = deps;
  const nowYm = deps.nowYm ?? defaultNowYm;
  const body = must<HTMLElement>(dialog, '#bill-body');
  const actions = must<HTMLElement>(dialog, '#bill-actions');
  const title = must<HTMLElement>(dialog, '#bill-title');

  let billDraft: BillDraft | null = null;

  function fail(err: unknown): void {
    deps.showMessage(err instanceof Error ? err.message : 'Request failed', 'error');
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
      changeFromMonth: nowYm()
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
      changeFromMonth: nowYm()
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

  function renderBills(): void {
    root.replaceChildren();
    const payload = ledger.get().bills;
    if (!payload) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No bills yet.';
      root.appendChild(empty);
      return;
    }
    const { live, ended } = partitionBills(payload.bills);
    const totals = payload.totals;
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
    const upcoming = payload.bills.filter((row) => {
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
    root.appendChild(hero);

    for (const group of BILL_GROUP_ORDER) {
      const rows = live[group];
      const section = document.createElement('section');
      section.className = 'bills-section';
      const head = document.createElement('div');
      head.className = 'bills-section-head';
      const heading = document.createElement('h2');
      heading.textContent = BILL_GROUP_LABEL[group];
      const sub = document.createElement('div');
      sub.className = 'bills-section-sub';
      const monthly = groupMonthlyTotal(rows);
      sub.textContent = `${formatChf(monthly)}/mo · ${formatChf(monthly * 12)}/yr`;
      head.append(heading, sub);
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
      root.appendChild(section);
    }

    if (ended.length > 0) {
      const section = document.createElement('section');
      section.className = 'bills-section';
      const head = document.createElement('div');
      head.className = 'bills-section-head';
      const heading = document.createElement('h2');
      heading.textContent = 'Ended';
      head.appendChild(heading);
      section.appendChild(head);
      for (const row of ended) section.appendChild(renderBillRow(row));
      root.appendChild(section);
    }
  }

  function renderBillRow(row: BillJson): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bill-row press';
    const ident = document.createElement('div');
    ident.className = 'bill-id';
    const heading = document.createElement('div');
    heading.className = 'bill-title';
    heading.textContent = row.label;
    const meta = document.createElement('div');
    meta.className = 'bill-meta';
    meta.append(frequencyLabel(row.period_months));
    const chip = document.createElement('span');
    const kind = row.status?.kind ?? 'active';
    chip.className = `bill-chip ${kind === 'cancelled' ? 'cancelled' : kind === 'ended' ? 'ended' : 'renews'}`;
    chip.textContent = row.status?.chip ?? 'Active';
    meta.appendChild(chip);
    ident.append(heading, meta);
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

  function renderBillSheet(): void {
    const draft = billDraft;
    body.replaceChildren();
    actions.replaceChildren();
    if (!draft) return;
    title.textContent = draft.isNew ? 'Add bill' : draft.label || 'Bill';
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
    cat.textContent = draft.category
      ? categoryLabel(ledger.get().categories, draft.category)
      : 'Choose category';
    cat.addEventListener('click', () => {
      readBillFields();
      picker.open({
        purpose: 'choose',
        onPick(id) {
          if (billDraft) {
            billDraft.category = id;
            renderBillSheet();
          }
        }
      });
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
    body.appendChild(form);
    actions.className = 'dialog-sheet-footer';
    const err = document.createElement('div');
    err.id = 'bill-error';
    err.className = 'banner error span-2';
    err.hidden = true;
    actions.append(
      err,
      actionButton('btn-bill-save', draft.isNew ? 'Add bill' : 'Save', 'btn-primary span-2')
    );
    if (!draft.isNew) {
      actions.append(actionButton('btn-bill-amount', 'Change from month', 'btn-secondary'));
      if (draft.cancelledOn) {
        actions.append(actionButton('btn-bill-undo-cancel', 'Undo cancel', 'btn-ghost'));
      } else {
        actions.append(actionButton('btn-bill-cancel', 'Mark cancelled', 'btn-ghost'));
      }
      if (!draft.ended) actions.append(actionButton('btn-bill-end', 'End bill', 'btn-ghost span-2'));
    }
  }

  function openBillSheet(row?: BillJson): void {
    billDraft = row ? draftFromBill(row) : emptyDraft();
    renderBillSheet();
    openSheet(dialog);
  }

  async function reloadBills(): Promise<void> {
    await ledger.refresh('bills');
  }

  async function saveBillDraft(fromMonth?: string): Promise<void> {
    readBillFields();
    if (!billDraft) return;
    if (!billDraft.label.trim() || !billDraft.category) {
      deps.showMessage('Label and category are required.', 'error');
      return;
    }
    deps.setBusy(true);
    try {
      const effective = fromMonth || nowYm();
      const write = billWriteBody(effective);
      if (billDraft.isNew) await deps.createBill(write);
      else await deps.createBillVersion(billDraft.billId!, write);
      dismissSheet(dialog);
      billDraft = null;
      deps.showMessage('Saved.', 'ok');
      await reloadBills();
    } catch (err) {
      fail(err);
    } finally {
      deps.setBusy(false);
    }
  }

  async function onBillAction(id: string): Promise<void> {
    readBillFields();
    if (!billDraft) return;
    if (id === 'btn-bill-save') {
      await saveBillDraft(nowYm());
      return;
    }
    if (id === 'btn-bill-amount') {
      await saveBillDraft(billDraft.changeFromMonth || nowYm());
      return;
    }
    if (!billDraft.billId) return;
    deps.setBusy(true);
    try {
      if (id === 'btn-bill-cancel') {
        if (!billDraft.endsOn) {
          deps.showMessage('Pick an ends-on date, then mark cancelled.', 'error');
          deps.setBusy(false);
          return;
        }
        await deps.cancelBill(billDraft.billId, { ends_on: billDraft.endsOn });
      } else if (id === 'btn-bill-undo-cancel') {
        await deps.undoCancelBill(billDraft.billId);
      } else if (id === 'btn-bill-end') {
        await deps.endBill(billDraft.billId, billDraft.endsOn ? { ends_on: billDraft.endsOn } : {});
      }
      dismissSheet(dialog);
      billDraft = null;
      deps.showMessage('Saved.', 'ok');
      await reloadBills();
    } catch (err) {
      fail(err);
    } finally {
      deps.setBusy(false);
    }
  }

  addButton.append(createLucideIcon('plus'));
  addButton.addEventListener('click', () => openBillSheet());
  actions.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest('button');
    if (!target) return;
    void onBillAction(target.id);
  });

  function billInputs(s: LedgerSnapshot) {
    return { bills: s.bills, categories: s.categories };
  }

  let lastInputs = billInputs(ledger.get());
  ledger.subscribe((s) => {
    const next = billInputs(s);
    const changed = next.bills !== lastInputs.bills || next.categories !== lastInputs.categories;
    lastInputs = next;
    if (!changed) return;
    renderBills();
  });

  return {
    show() {
      renderBills();
      void reloadBills();
    },
    async updateFromFlag(card) {
      if (card.matched_amount_cents == null) {
        return;
      }
      deps.setBusy(true);
      try {
        await deps.updateBillFromMonth(card.bill_id, {
          month: card.month,
          charge_cents: card.matched_amount_cents
        });
        deps.showMessage('Bill updated.', 'ok');
        await ledger.refresh();
        await ledger.refresh('bills');
      } catch (err) {
        fail(err);
      } finally {
        deps.setBusy(false);
      }
    },
    showError(text) {
      if (!dialog.open) return false;
      const el = document.getElementById('bill-error');
      if (!(el instanceof HTMLElement)) return false;
      el.hidden = !text;
      el.textContent = text;
      return true;
    }
  };
}
