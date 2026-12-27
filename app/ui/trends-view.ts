import { getReport, type MonthRow, type ReportJson } from './api.js';
import { toggleAccordion } from './accordion.js';
import { applyCategoryPaint, categoryPaint } from './color.js';
import { categoryAvatar } from './category-avatar.js';
import { el } from './el.js';
import { haptic } from './haptic.js';
import { formatAmountNumber, formatChf } from './money.js';
import type { Ledger, LedgerSnapshot } from './ledger-state.js';
import { bindSegmented } from './segmented.js';
import {
  SPEND_TIER_LABEL,
  TREND_GRANULARITIES,
  TREND_LIST_PREVIEW,
  TREND_SPANS,
  averageAmount,
  buildTrends,
  chartExtrema,
  formatChartValue,
  formatPeriodCompact,
  formatPeriodLong,
  formatPeriodShort,
  periodAmount,
  periodTiers,
  trendRange,
  trendsHasOther,
  visibleList,
  type SpendTier,
  type TrendChartMode,
  type TrendGranularity,
  type TrendPeriod,
  type TrendRow,
  type TrendSpan,
  type Trends
} from './trends.js';

export type TrendsDeps = {
  ledger: Pick<Ledger, 'get' | 'subscribe'>;
  getReport: typeof getReport;
};

export type TrendsPage = {
  show(): void;
  hide(): void;
};

function readTrendSpan(): TrendSpan {
  const saved = localStorage.getItem('trendSpan');
  if (saved === 'all') return 'all';
  return saved === '12' ? 12 : 6;
}

function trendSpanLabel(span: TrendSpan): string {
  return span === 'all' ? 'All' : `${span}M`;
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

function scrollChartToLatest(scroller: HTMLElement): void {
  requestAnimationFrame(() => {
    scroller.scrollLeft = scroller.scrollWidth;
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

function paintForCategory(id: string) {
  return categoryPaint(id);
}

function isCompleteMonth(row: MonthRow): boolean {
  return row.state === 'closed' || row.kind === 'aggregate';
}

export function mountTrends(root: HTMLElement, deps: TrendsDeps): TrendsPage {
  let trendSpan: TrendSpan = readTrendSpan();
  let trendGranularity: TrendGranularity =
    localStorage.getItem('trendGranularity') === 'year' ? 'year' : 'month';
  let trendChartMode: TrendChartMode =
    localStorage.getItem('trendChartMode') === 'essentials' ? 'essentials' : 'total';
  let trendReport: { key: string; report: ReportJson } | null = null;
  let trendRequest = 0;
  let openTrendGroups = new Set<string>();
  let trendListOpen = new Set<string>();
  let visible = false;

  function knownTrendYms(): string[] {
    const months = deps.ledger.get().months;
    const complete = months.filter(isCompleteMonth);
    return (complete.length > 0 ? complete : months).map((row) => row.ym);
  }

  function trendKey(range: { from: string; to: string }): string {
    return `${range.from}|${range.to}`;
  }

  function currentTrendRange(): { from: string; to: string } | null {
    return trendRange(knownTrendYms(), trendGranularity === 'year' ? 'all' : trendSpan);
  }

  function renderTrendHero(trends: Trends): HTMLElement {
    const hero = el('section', 'summary-hero trend-hero');
    const essentials = trendChartMode === 'essentials';
    const per = trends.granularity === 'year' ? 'year' : 'month';
    const label = essentials ? `Average essentials per ${per}` : `Average per ${per}`;
    hero.appendChild(el('div', 'summary-metric-label', label));
    const amount = el('div', 'amount');
    const avg = averageAmount(trends, trendChartMode);
    amount.append(
      el('span', 'amount-ccy', 'CHF'),
      el('span', 'amount-num', avg == null ? '\u2014' : formatAmountNumber(avg))
    );
    hero.appendChild(amount);
    const included = new Set(knownTrendYms());
    const latest = deps.ledger
      .get()
      .months.filter((row) => included.has(row.ym) && row.ym >= trends.from && row.ym <= trends.to)
      .at(-1);
    if (latest && !isCompleteMonth(latest)) {
      hero.appendChild(el('p', 'trend-note', 'Latest month still open'));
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
          render();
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
    chart.setAttribute('role', 'list');
    if (avg != null) appendAvgLine(chart, avg, max);
    trends.periods.forEach((period, index) => {
      const col = el('div', `trend-col${period.gap ? ' is-gap' : ''}`);
      col.setAttribute('role', 'listitem');
      const name = formatPeriodLong(period.id);
      const cents = periodAmount(period, trendChartMode);
      col.setAttribute(
        'aria-label',
        essentials ? (period.gap ? `${name}: no data` : `${name}: ${formatChf(cents)}`) : stackAriaLabel(period)
      );
      const track = el('span', 'trend-col-track');
      if (essentials) fillSingleTrack(track, period.gap ? 0 : cents, max, 'is-need');
      else fillStackTrack(track, period, max);
      col.append(track, periodColumnLabel(period.id, index, trends.granularity));
      chart.appendChild(col);
    });
    scroller.appendChild(chart);
    card.appendChild(scroller);
    scrollChartToLatest(scroller);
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
    const { highest, lowest } = chartExtrema(trends, trendChartMode);
    if (highest) stat('Highest', formatChf(periodAmount(highest, trendChartMode)), formatPeriodCompact(highest.id));
    if (lowest) stat('Lowest', formatChf(periodAmount(lowest, trendChartMode)), formatPeriodCompact(lowest.id));
    return grid;
  }

  function trendShowMore(expanded: boolean, onToggle: () => void): HTMLElement {
    const more = el('button', 'trend-more press', expanded ? 'Show less' : 'Show more');
    more.type = 'button';
    more.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    more.addEventListener('click', () => {
      haptic();
      onToggle();
    });
    return more;
  }

  function appendClipped<T>(
    parent: HTMLElement,
    items: readonly T[],
    key: string,
    renderItem: (item: T) => HTMLElement,
    onRerender: () => void
  ): void {
    const expanded = trendListOpen.has(key);
    for (const item of visibleList(items, expanded)) parent.appendChild(renderItem(item));
    if (items.length <= TREND_LIST_PREVIEW) return;
    parent.appendChild(
      trendShowMore(expanded, () => {
        trendListOpen = toggleAccordion(trendListOpen, key);
        onRerender();
      })
    );
  }

  function renderCashFlow(trends: Trends): HTMLElement | null {
    if (!trends.hasIncome) return null;
    const card = el('section', 'trend-card');
    const head = el('div', 'trend-card-head');
    head.append(el('h2', 'trend-card-title', 'Income vs spending'));
    card.appendChild(head);
    const present = [...trends.periods.filter((period) => !period.gap)].reverse();
    const max = Math.max(...present.map((period) => Math.max(period.incomeCents, period.spendCents)), 1);
    const list = el('div', 'cashflow');
    const rowOf = (period: TrendPeriod): HTMLElement => {
      const row = el('div', 'cashflow-row');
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
        line.append(
          el('span', 'cashflow-bar-label', label),
          el('span', 'cashflow-bar-track'),
          el('span', 'cashflow-bar-amt', formatChf(cents))
        );
        line.querySelector('.cashflow-bar-track')!.appendChild(fill);
        bars.appendChild(line);
      };
      bar('in', period.incomeCents, 'In');
      bar('out', period.spendCents, 'Out');
      row.append(top, bars);
      return row;
    };
    appendClipped(list, present, 'cash', rowOf, () => card.replaceWith(renderCashFlow(trends)!));
    card.appendChild(list);
    return card;
  }

  function renderCategoryChart(row: TrendRow, trends: Trends): HTMLElement {
    const wrap = el('div', 'trend-group-chart');
    const avg = row.averageCents;
    const max = Math.max(...row.byPeriod.map((point) => point.cents ?? 0), avg ?? 0, 1);
    const scroller = el('div', 'trend-chart-scroll');
    const chart = el('div', 'trend-chart is-cat');
    chart.style.setProperty('--cols', String(row.byPeriod.length));
    chart.setAttribute('role', 'list');
    applyCategoryPaint(chart, paintForCategory(row.paintId));
    if (avg != null) appendAvgLine(chart, avg, max);
    const gapIds = new Set(trends.periods.filter((period) => period.gap).map((period) => period.id));
    row.byPeriod.forEach((point, index) => {
      const gap = point.cents == null || gapIds.has(point.id);
      const col = el('div', `trend-col${gap ? ' is-gap' : ''}`);
      col.setAttribute('role', 'listitem');
      const name = formatPeriodLong(point.id);
      const cents = point.cents ?? 0;
      col.setAttribute('aria-label', gap ? `${name}: no data` : `${name}: ${formatChf(cents)}`);
      const value = el('span', 'trend-col-value', gap ? '' : formatChartValue(cents));
      const track = el('span', 'trend-col-track');
      fillSingleTrack(track, gap ? 0 : cents, max, 'is-cat');
      col.append(value, track, periodColumnLabel(point.id, index, trends.granularity));
      chart.appendChild(col);
    });
    scroller.appendChild(chart);
    wrap.appendChild(scroller);
    scrollChartToLatest(scroller);
    return wrap;
  }

  function trendRowButton(
    row: TrendRow,
    opts: { avatar: boolean; expanded?: boolean; onToggle?: () => void }
  ): HTMLElement {
    const node = el(
      opts.onToggle ? 'button' : 'div',
      `trend-row${opts.onToggle ? ' press' : ''}${opts.avatar ? '' : ' is-leaf'}`
    );
    if (node instanceof HTMLButtonElement) {
      node.type = 'button';
      node.setAttribute('aria-expanded', opts.expanded ? 'true' : 'false');
      node.addEventListener('click', () => {
        haptic();
        opts.onToggle!();
      });
    }
    if (opts.avatar) node.append(categoryAvatar(row.paintId));
    const body = el('div', 'trend-row-body');
    const top = el('div', 'trend-row-top');
    top.append(
      el('span', 'trend-row-name', row.label),
      el('span', 'trend-row-amt', row.averageCents == null ? '\u2014' : formatChf(row.averageCents))
    );
    body.append(top);
    node.append(body);
    return node;
  }

  function renderTrendGroup(row: TrendRow, trends: Trends): HTMLElement {
    const item = el('div', 'trend-item');
    const expanded = openTrendGroups.has(row.id);
    item.appendChild(
      trendRowButton(row, {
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
      appendClipped(children, row.leaves, `leaves:${row.id}`, (leaf) => trendRowButton(leaf, { avatar: false }), () =>
        item.replaceWith(renderTrendGroup(row, trends))
      );
      detail.appendChild(children);
      item.appendChild(detail);
    }
    return item;
  }

  function renderTrendCategories(trends: Trends): HTMLElement {
    const card = el('section', 'trend-card');
    const head = el('div', 'trend-card-head');
    head.append(
      el(
        'h2',
        'trend-card-title',
        trendGranularity === 'year' ? 'Categories · yearly avg' : 'Categories · monthly avg'
      )
    );
    card.appendChild(head);
    if (trends.groups.length === 0) {
      card.appendChild(el('div', 'empty', 'No categorised spending in this range.'));
      return card;
    }
    const list = el('div', 'trend-list');
    appendClipped(list, trends.groups, 'cats', (row) => renderTrendGroup(row, trends), () =>
      card.replaceWith(renderTrendCategories(trends))
    );
    card.appendChild(list);
    return card;
  }

  async function load(): Promise<void> {
    const range = currentTrendRange();
    if (!range) return;
    const key = trendKey(range);
    const request = ++trendRequest;
    try {
      const report = await deps.getReport(range.from, range.to);
      if (request !== trendRequest) return;
      trendReport = { key, report };
      if (visible) render();
    } catch (err) {
      if (request !== trendRequest) return;
      root.replaceChildren(el('div', 'empty', err instanceof Error ? err.message : 'Could not load trends.'));
    }
  }

  /** Keep the current chart on screen while a fresh report loads after a write or month change. */
  function refresh(): void {
    const range = currentTrendRange();
    const cached = range != null && trendReport?.key === trendKey(range);
    render();
    if (cached) void load();
  }

  function render(): void {
    const range = currentTrendRange();
    root.replaceChildren();
    const toolbar = el('div', 'trend-toolbar');
    toolbar.appendChild(
      segmented<TrendGranularity>(
        'Granularity',
        TREND_GRANULARITIES.map((value) => ({ value, text: value === 'month' ? 'Month' : 'Year' })),
        trendGranularity,
        (value) => {
          trendGranularity = value;
          localStorage.setItem('trendGranularity', value);
          render();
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
            render();
          }
        )
      );
    }
    root.appendChild(toolbar);
    if (!range) {
      root.appendChild(el('div', 'empty', 'No months yet.'));
      return;
    }
    if (!trendReport || trendReport.key !== trendKey(range)) {
      root.appendChild(el('div', 'empty trend-loading', 'Loading trends…'));
      void load();
      return;
    }
    const trends = buildTrends(trendReport.report, deps.ledger.get().categories, trendGranularity);
    const present = trends.periods.filter((period) => !period.gap);
    if (present.length === 0) {
      root.appendChild(el('div', 'empty', 'No spending recorded in this range.'));
      return;
    }
    root.append(renderTrendHero(trends), renderTrendChart(trends), renderTrendStats(trends));
    const cash = renderCashFlow(trends);
    if (cash) root.appendChild(cash);
    root.appendChild(renderTrendCategories(trends));
  }

  function trendInputs(s: LedgerSnapshot) {
    return { cards: s.cards, ledgerLines: s.ledgerLines, months: s.months, categories: s.categories };
  }

  let lastInputs = trendInputs(deps.ledger.get());
  deps.ledger.subscribe((s) => {
    const next = trendInputs(s);
    const changed =
      next.cards !== lastInputs.cards ||
      next.ledgerLines !== lastInputs.ledgerLines ||
      next.months !== lastInputs.months ||
      next.categories !== lastInputs.categories;
    lastInputs = next;
    if (!changed) return;
    if (visible) refresh();
    else trendReport = null;
  });

  return {
    show() {
      visible = true;
      render();
    },
    hide() {
      visible = false;
    }
  };
}
