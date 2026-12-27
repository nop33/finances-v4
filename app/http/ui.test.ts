import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { categoryId } from '../domain/index.js';
import { openStore, type Db } from '../store/connection.js';
import {
  getDecision,
  getRawTransaction,
  insertImportBatch,
  insertMonth,
  insertRawTransaction,
  listMerchantMemory,
  saveCategorisationRule,
  saveDecision,
  upsertBill,
  type ImportBatch,
  type RawTransaction
} from '../store/index.js';
import { createFinancesServer, startServer } from './server.js';
import { uiRoots } from './static.js';

const TOKEN = 't'.repeat(32);
const FAILING_FX = {
  async getRate() {
    return null;
  }
};

function seedCategory(db: Db, id: string, leaf: string, group = 'Food'): void {
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
     VALUES (?, ?, ?, 'want', 1, NULL)`
  ).run(id, group, leaf);
}

function sampleBatch(): ImportBatch {
  return {
    id: 'batch-ui',
    sha256: 'e'.repeat(64),
    source: 'neon',
    account: 'neon-chf',
    fileName: 'neon-synthetic.csv',
    receivedAt: '2024-10-15T12:00:00.000Z',
    minDate: '2024-10-01',
    maxDate: '2024-10-28',
    rowCount: 6,
    parseReport: '{"rows":6}'
  };
}

function sampleRaw(over: Partial<RawTransaction> = {}): RawTransaction {
  return {
    id: 'tx-cafe',
    source: 'neon',
    account: 'neon-chf',
    bookedOn: '2024-10-12',
    merchantRaw: 'Cafe Example',
    merchantKey: 'cafe example',
    merchantKeyVersion: 1,
    original: { amount: 1250, currency: 'CHF' },
    chf: { amount: 1250, fx: null, status: 'ok' },
    pending: false,
    batchId: 'batch-ui',
    enteredBy: 'import',
    ...over
  };
}

function seedUiFixture(db: Db): void {
  insertImportBatch(db, sampleBatch());
  seedCategory(db, 'coffee', 'Coffee');
  seedCategory(db, 'snacks', 'Snacks');
  seedCategory(db, 'living-rent', 'Rent', 'Living');
  saveCategorisationRule(db, {
    id: 'rule-cafe',
    pattern: 'Cafe Example',
    category: categoryId('coffee')
  });
  const rows: Array<[string, string, string, number]> = [
    ['tx-cafe', '2024-10-12', 'Cafe Example', 1250],
    ['tx-shop', '2024-10-13', 'Shop Example', 2000],
    ['tx-deli', '2024-10-14', 'Deli Example', 1001],
    ['tx-market', '2024-10-15', 'Market Example', 1500],
    ['tx-transfer', '2024-10-16', 'Transfer Example', 5000],
    ['tx-bakery', '2024-10-17', 'Bakery Example', 400]
  ];
  for (const [id, bookedOn, merchantRaw, amount] of rows) {
    insertRawTransaction(
      db,
      sampleRaw({
        id,
        bookedOn,
        merchantRaw,
        merchantKey: merchantRaw.toLowerCase(),
        original: { amount, currency: 'CHF' },
        chf: { amount, fx: null, status: 'ok' }
      })
    );
  }
  upsertBill(db, {
    billId: 'example-rent',
    effectiveFrom: '2024-01',
    amount: 80000,
    category: 'living-rent',
    label: 'Example Rent',
    merchantPatterns: ['example landlord']
  });
}

function decideCategory(db: Db, txId: string, category: string): void {
  saveDecision(db, {
    txId,
    verdict: { type: 'category', category },
    rememberMerchant: true,
    decidedAt: '2024-10-20T08:00:00.000Z',
    decidedBy: 'ui'
  });
}

function seedBreakdownFixture(db: Db): void {
  insertImportBatch(db, sampleBatch());
  seedCategory(db, 'Home/Rent', 'Rent', 'Home');
  seedCategory(db, 'Food/Groceries', 'Groceries', 'Food');
  const rows: Array<[string, string, string, string, number]> = [
    ['tx-rent', 'neon', '2024-10-03', 'Example Landlord Inc', 80000],
    ['tx-sw-rent', 'splitwise', '2024-10-18', 'Example Flatmate', -20000],
    ['tx-grocer', 'neon', '2024-10-05', 'Example Grocer', 4000],
    ['tx-sw-groc', 'splitwise', '2024-10-06', 'Example Grocer lunch', -1000]
  ];
  for (const [id, source, bookedOn, merchantRaw, amount] of rows) {
    insertRawTransaction(
      db,
      sampleRaw({
        id,
        source,
        bookedOn,
        merchantRaw,
        merchantKey: merchantRaw.toLowerCase(),
        original: { amount, currency: 'CHF' },
        chf: { amount, fx: null, status: 'ok' }
      })
    );
  }
  upsertBill(db, {
    billId: 'example-rent',
    effectiveFrom: '2024-01',
    amount: 80000,
    category: 'Home/Rent',
    label: 'Example Rent',
    merchantPatterns: ['example landlord']
  });
  decideCategory(db, 'tx-sw-rent', 'Home/Rent');
  decideCategory(db, 'tx-grocer', 'Food/Groceries');
  decideCategory(db, 'tx-sw-groc', 'Food/Groceries');
}

function closeHttp(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
}

async function withServer(
  fn: (ctx: { db: Db; origin: string; server: Server }) => Promise<void>
): Promise<void> {
  const db = openStore();
  const server = await startServer({
    db,
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    fx: FAILING_FX
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('missing listen address');
    await fn({ db, origin: `http://127.0.0.1:${addr.port}`, server });
  } finally {
    await closeHttp(server);
    db.close();
  }
}

async function call(
  origin: string,
  path: string,
  opts: { method?: string; body?: unknown } = {}
): Promise<{ status: number; headers: Headers; text: string; json: unknown }> {
  const headers = new Headers({ connection: 'close' });
  let body: string | undefined;
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers.set('content-type', 'application/json');
  }
  const res = await fetch(`${origin}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, json };
}

test('GET / and static assets load from the same listener; UI v1 is not shadowed', async () => {
  const roots = uiRoots();
  assert.equal(existsSync(join(roots.src, 'index.html')), true);
  assert.equal(existsSync(join(roots.src, 'manifest.webmanifest')), true);
  assert.equal(existsSync(join(roots.js, 'app.js')), true);

  await withServer(async ({ origin, db }) => {
    seedUiFixture(db);
    const page = await call(origin, '/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.match(page.text, /\/ui\/app\.js/);
    assert.match(page.text, /manifest\.webmanifest/);
    assert.doesNotMatch(page.text, /REVIEW_TOKEN|login|cookie/i);
    assert.doesNotMatch(page.text, /This month is closed\. Writes are disabled/);
    assert.doesNotMatch(page.text, /id="closed"/);

    const appJs = await call(origin, '/ui/app.js');
    assert.equal(appJs.status, 200);
    assert.match(appJs.headers.get('content-type') ?? '', /javascript/);
    assert.match(appJs.text, /from '\.\/api\.js'/);
    assert.match(appJs.text, /from '\.\/ledger-state\.js'/);
    assert.doesNotMatch(appJs.text, /month-select/);
    assert.match(appJs.text, /remember/);
    assert.doesNotMatch(appJs.text, /This month is closed/);
    assert.doesNotMatch(appJs.text, /function monthClosed/);
    assert.doesNotMatch(appJs.text, /Pick a date in an open month/);
    assert.doesNotMatch(appJs.text, /isMonthClosedError/);

    const apiJs = await call(origin, '/ui/api.js');
    assert.equal(apiJs.status, 200);
    assert.match(apiJs.text, /\/ui\/v1\/decisions/);
    assert.match(apiJs.text, /\/ui\/v1\/manual-entries/);
    assert.match(apiJs.text, /\/ui\/v1\/categories/);
    assert.match(apiJs.text, /\/ui\/v1\/bills/);
    assert.match(apiJs.text, /\/version/);
    assert.match(apiJs.text, /\/ui\/v1\/months\/\$\{encodeURIComponent\(ym\)\}\/ledger/);
    assert.match(apiJs.text, /mode=/);

    const css = await call(origin, '/ui/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
    assert.match(css.text, /\[hidden\]/);
    assert.match(css.text, /color-scheme:\s*light/);
    assert.doesNotMatch(css.text, /prefers-color-scheme:\s*dark/);
    assert.doesNotMatch(css.text, /--cat-bg-dark|--cat-ink-dark/);
    assert.match(css.text, /--color-accent/);
    assert.match(css.text, /--color-warn:\s*#b45309/);
    assert.match(css.text, /\.sub-tag\.info/);
    assert.match(css.text, /\.sub-tag\.warn/);
    assert.match(css.text, /\.row-sub\.has-tags/);
    assert.match(css.text, /\.row-sub\.has-tags[\s\S]{0,120}flex-wrap:\s*wrap/);
    assert.doesNotMatch(css.text, /\.flags\s*\{/);
    assert.doesNotMatch(css.text, /\.flag\s*\{/);
    assert.doesNotMatch(css.text, /\.flag\.warn/);
    assert.doesNotMatch(css.text, /\.row-check/);
    assert.doesNotMatch(css.text, /row-check-pop/);
    assert.match(css.text, /--uncat-bg:\s*#e9e6f4/i);
    assert.match(css.text, /--uncat-accent:\s*#5c5480/i);
    assert.match(css.text, /\.row\.uncategorised/);
    assert.match(css.text, /2px dashed var\(--uncat-accent\)/);
    assert.match(css.text, /\.chip-count[\s\S]{0,220}background:\s*var\(--uncat-bg\)/);
    assert.match(css.text, /\.chip-count[\s\S]{0,220}color:\s*var\(--uncat-accent\)/);
    assert.match(css.text, /\.chip\.active \.chip-count[\s\S]{0,120}background:\s*var\(--uncat-accent\)/);
    assert.match(css.text, /\.chip\.active \.chip-count[\s\S]{0,120}color:\s*#fff/);
    assert.match(css.text, /\.controls\s*\{[^}]*justify-content:\s*space-between/);
    assert.match(css.text, /\.controls \.month-field select[\s\S]{0,500}appearance:\s*none/);
    assert.match(css.text, /\.controls \.month-field select[\s\S]{0,500}padding-left:\s*16px/);
    assert.match(css.text, /\.controls \.month-field select[\s\S]{0,500}padding-right:\s*44px/);
    assert.match(css.text, /\.controls \.month-field select[\s\S]{0,500}background-position:\s*right 16px center/);
    assert.match(css.text, /\.row-conf\.low/);
    assert.match(css.text, /\.row-note/);
    assert.match(css.text, /\.row-avatar\s*\{/);
    assert.match(css.text, /\.row-cat\.none/);
    assert.match(css.text, /\.row-end\s*\{/);
    assert.match(css.text, /\.row-parts\s*\{/);
    assert.match(css.text, /\.row-parts[\s\S]{0,180}overflow:\s*hidden/);
    assert.match(css.text, /\.part-stack[\s\S]{0,120}flex-direction:\s*column/);
    assert.match(css.text, /\.part-leaf[\s\S]{0,120}text-overflow:\s*ellipsis/);
    assert.match(css.text, /#detail-body \.part-stack/);
    assert.match(css.text, /#detail-body \.part-chip/);
    assert.match(css.text, /\.bills-hero/);
    assert.match(css.text, /\.breakdown-children/);
    assert.match(css.text, /\.breakdown-tx/);
    assert.doesNotMatch(css.text, /dialog\.dialog-sheet\.cat-tint/);
    assert.match(css.text, /--sheet-duration-open:\s*200ms/);
    assert.match(css.text, /--sheet-duration-close:\s*150ms/);
    assert.match(css.text, /--sheet-ease:\s*cubic-bezier\(0\.2,\s*0\.8,\s*0\.2,\s*1\)/);
    assert.match(css.text, /translate var\(--sheet-duration-open\) var\(--sheet-ease\)/);
    assert.match(css.text, /dialog\.dialog-sheet::backdrop[\s\S]{0,200}opacity var\(--sheet-duration-open\) var\(--sheet-ease\)/);
    assert.match(css.text, /dialog\.sheet-closing::backdrop[\s\S]{0,120}--sheet-duration-close/);
    assert.doesNotMatch(css.text, /translate 480ms/);
    assert.match(css.text, /\.summary-metrics/);
    assert.match(css.text, /\.summary-heading/);
    assert.match(css.text, /grid-template-columns:\s*repeat\(4, 1fr\)/);
    assert.doesNotMatch(css.text, /grid-template-columns:\s*repeat\(5, 1fr\)/);
    assert.doesNotMatch(css.text, /grid-template-columns:\s*repeat\(6, 1fr\)/);
    assert.match(css.text, /\.fab\s*\{/);
    assert.match(css.text, /--fab-size:\s*56px/);
    assert.match(css.text, /\.list\s*\{[^}]*padding-bottom:\s*calc\(var\(--fab-size\)/);
    assert.match(css.text, /\.bills\s*\{[^}]*padding-bottom:\s*calc\(var\(--fab-size\)/);
    assert.doesNotMatch(css.text, /\.row-tools\s*\{/);
    assert.doesNotMatch(css.text, /need attention|all good/);
    assert.doesNotMatch(css.text, /\.progress-label|\.progress-fill|#mark-all/);
    assert.match(page.text, /tab-bar/);
    assert.match(page.text, /data-view="list"/);
    assert.match(page.text, /data-view="summary"/);
    assert.match(page.text, /data-view="trends"/);
    assert.match(page.text, /id="trends-view"/);
    assert.match(page.text, /data-view="bills"/);
    assert.doesNotMatch(page.text, /data-view="settings"/);
    assert.doesNotMatch(page.text, /id="settings-view"|class="settings"/);
    assert.doesNotMatch(page.text, /data-view="manual"/);
    assert.doesNotMatch(page.text, /id="manual-view"/);
    assert.match(page.text, /id="add-entry" class="fab press" aria-label="Add entry"/);
    assert.match(page.text, /<dialog id="manual" class="dialog-sheet"/);
    assert.match(page.text, /id="manual-item"/);
    assert.match(page.text, /Coffee, bakery, haircut/);
    assert.match(page.text, />Add entry</);
    assert.match(page.text, /id="build-stamp"/);
    assert.match(page.text, /id="build-stamp"[\s\S]{0,80}id="refresh"/);
    assert.match(css.text, /\.build-stamp/);
    assert.match(css.text, /\.build-stamp:empty/);
    assert.doesNotMatch(css.text, /\.settings\s*\{/);
    assert.match(page.text, /id="add-bill" class="fab press" aria-label="Add bill"/);
    assert.doesNotMatch(page.text, /id="add-bill"[^>]*>\+ Add bill/);
    assert.doesNotMatch(page.text, /topbar-actions[\s\S]{0,400}id="add-bill"/);
    assert.match(page.text, /id="bills-view"/);
    assert.match(page.text, /<dialog id="detail" class="dialog-sheet"/);
    assert.doesNotMatch(page.text, /id="breakdown"|breakdown-title|breakdown-body/);
    assert.match(page.text, /sheet-grabber/);
    assert.doesNotMatch(page.text, /modal-close|detail-close|picker-close|split-close|note-close|breakdown-close|confirm-all-close|&times;/);
    assert.doesNotMatch(page.text, /id="mark-all"|id="confirm-all"|id="progress"/);
    assert.doesNotMatch(page.text, /need attention|all good|Mark all shown as reviewed/);
    assert.match(page.text, /id="refresh"/);
    assert.match(page.text, /aria-label="Refresh"/);
    assert.match(page.text, /data-filter="attention"/);
    assert.match(page.text, /id="attention-count"/);
    assert.doesNotMatch(page.text, /data-filter="open"|data-filter="flags"/);
    assert.doesNotMatch(page.text, /id="category-filter"|id="search"|data-filter="all"|data-filter="reviewed"/);
    assert.doesNotMatch(page.text, /id="review-view"|id="card-container"|data-view="review"/);
    assert.doesNotMatch(appJs.text, /bindSwipe|flyOff|swipe-stamp/);
    assert.match(appJs.text, /changeCategoryBody|openDetail/);
    assert.match(appJs.text, /openManualSheet|submitManual/);
    assert.match(appJs.text, /localIsoDate/);
    assert.match(appJs.text, /toggleAccordion|aria-expanded/);
    assert.doesNotMatch(appJs.text, /openGroupBreakdown|openLeafBreakdown|breakdownEl|breakdownView/);
    assert.match(appJs.text, /Update bill from this month/);
    assert.match(appJs.text, /from ['"]\.\/bills-view\.js['"]/);
    assert.match(appJs.text, /mountBills/);
    assert.match(appJs.text, /addEntryEl\.append\(createLucideIcon\('plus'\)\)/);
    assert.match(appJs.text, /addEntryEl\.hidden = next !== 'list'/);
    assert.match(appJs.text, /addBillEl\.hidden = next !== 'bills'/);
    assert.doesNotMatch(appJs.text, /markAllShown|toggleRowReviewed|playCheckPop|paintProgress/);
    assert.match(appJs.text, /sub-tag/);
    assert.match(appJs.text, /fillSubline|createSubTag/);
    assert.doesNotMatch(appJs.text, /appendFlags|className = ['"]flag['"]|className = ['"]flags['"]/);
    assert.doesNotMatch(appJs.text, /bits\.push\(['"]Reviewed['"]\)/);
    assert.doesNotMatch(appJs.text, /need attention|all good/);
    assert.match(appJs.text, /row-avatar/);
    assert.match(appJs.text, /row-cat/);
    assert.match(appJs.text, /Pick category/);
    assert.match(appJs.text, /bindOpenPicker|stopPropagation/);
    assert.match(appJs.text, /appendSplitParts/);
    assert.match(appJs.text, /verdict\.type === ['"]split['"][\s\S]{0,180}appendSplitParts/);
    assert.match(appJs.text, /dataset\.openPicker|data-open-picker/);
    assert.doesNotMatch(appJs.text, /row-tools/);
    assert.doesNotMatch(appJs.text, /detail-close|picker-close|split-close|note-close|confirm-all-close/);
    assert.doesNotMatch(css.text, /modal-close/);

    const colorJs = await call(origin, '/ui/color.js');
    assert.equal(colorJs.status, 200);
    assert.match(colorJs.text, /categoryPaint/);
    assert.match(colorJs.text, /GROUP_COLORS/);
    assert.doesNotMatch(colorJs.text, /bgDark|inkDark|cat-bg-dark|cat-ink-dark/);
    assert.doesNotMatch(colorJs.text, /TIER_HUE|hash32|TIER_SPAN/);

    const lucideJs = await call(origin, '/ui/lucide.js');
    assert.equal(lucideJs.status, 200);
    assert.match(lucideJs.text, /ISC License/);
    assert.match(lucideJs.text, /createLucideIcon/);
    assert.match(lucideJs.text, /refresh-cw/);
    assert.match(lucideJs.text, /alert-triangle/);
    assert.match(lucideJs.text, /plus/);
    assert.match(lucideJs.text, /sticky-note/);

    const iconJs = await call(origin, '/ui/category-icon.js');
    assert.equal(iconJs.status, 200);
    assert.match(iconJs.text, /resolveCategoryIcon/);
    assert.match(iconJs.text, /resolveGroupIcon/);
    assert.match(iconJs.text, /GROUP_ICONS/);
    assert.match(iconJs.text, /circle-help/);
    assert.match(appJs.text, /from ['"]\.\/category-picker\.js['"]/);
    assert.match(appJs.text, /mountCategoryPicker/);
    assert.match(appJs.text, /createCategory|category-add/);
    assert.match(css.text, /\.row-cat svg/);
    assert.match(css.text, /\.category-group-name svg/);
    assert.match(css.text, /\.category-add\b/);
    assert.match(css.text, /\.category-add-form/);

    const accordionJs = await call(origin, '/ui/accordion.js');
    assert.equal(accordionJs.status, 200);
    assert.match(accordionJs.text, /toggleAccordion/);

    const segmentedJs = await call(origin, '/ui/segmented.js');
    assert.equal(segmentedJs.status, 200);
    assert.match(segmentedJs.text, /planThumbMove|bindSegmented|syncSegmented/);
    assert.match(segmentedJs.text, /segmented-thumb/);
    assert.match(appJs.text, /from '\.\/segmented\.js'/);
    assert.match(appJs.text, /bindAllSegmented|bindSegmented|syncSegmented/);
    assert.match(css.text, /\.segmented-thumb/);
    assert.match(css.text, /\.segmented\.is-ready/);
    assert.match(css.text, /prefers-reduced-motion: reduce[\s\S]*?\.segmented-thumb/);
    assert.match(page.text, /class="segmented-thumb"/);

    const trendsJs = await call(origin, '/ui/trends.js');
    assert.equal(trendsJs.status, 200);
    assert.match(trendsJs.text, /buildTrends/);
    assert.match(trendsJs.text, /granularity === ['"]year['"]/);
    assert.doesNotMatch(trendsJs.text, /TrendBaseline|['"]previous['"]/);
    const trendsViewJs = await call(origin, '/ui/trends-view.js');
    assert.equal(trendsViewJs.status, 200);
    assert.match(trendsViewJs.text, /export function mountTrends/);
    assert.match(trendsViewJs.text, /Latest month still open/);
    assert.match(trendsViewJs.text, /Show more/);
    assert.match(trendsViewJs.text, /trendGranularity/);
    assert.match(trendsViewJs.text, /renderCategoryChart/);
    assert.doesNotMatch(trendsViewJs.text, /from ['"]\.\/app\.js['"]/);
    assert.match(appJs.text, /from ['"]\.\/trends-view\.js['"]/);
    assert.match(appJs.text, /mountTrends/);
    const categoryPickerJs = await call(origin, '/ui/category-picker.js');
    assert.equal(categoryPickerJs.status, 200);
    assert.match(categoryPickerJs.text, /export function mountCategoryPicker/);
    assert.match(categoryPickerJs.text, /purpose === ['"]choose['"]/);
    assert.doesNotMatch(categoryPickerJs.text, /from ['"]\.\/app\.js['"]/);
    const billsViewJs = await call(origin, '/ui/bills-view.js');
    assert.equal(billsViewJs.status, 200);
    assert.match(billsViewJs.text, /export function mountBills/);
    assert.match(billsViewJs.text, /Paid back by others/);
    assert.doesNotMatch(billsViewJs.text, /from ['"]\.\/app\.js['"]/);
    assert.doesNotMatch(appJs.text, /pickerTarget/);
    assert.doesNotMatch(appJs.text, /function renderBills|function openBillSheet/);
    assert.doesNotMatch(appJs.text, /trendReport/);
    assert.doesNotMatch(appJs.text, /trendBaseline|vs previous month|vs last month/);
    assert.doesNotMatch(appJs.text, /vs avg|Spent in |pickTrendPeriod|Biggest changes|is-focus/);
    assert.doesNotMatch(appJs.text, /Month still open: totals count saved categories only/);
    assert.doesNotMatch(appJs.text, /stat\(['"]Average['"]\)/);
    assert.match(appJs.text, /next === ['"]bills['"] \|\| next === ['"]trends['"]/);
    assert.doesNotMatch(appJs.text, /function sparkline|\.spark\b|spark-bar/);
    assert.match(css.text, /--tier-need:\s*#1d4ed8/);
    assert.match(css.text, /\.trend-col-stack/);
    assert.match(css.text, /\.trend-group-chart/);
    assert.doesNotMatch(css.text, /\.spark\b|\.spark-bar/);
    assert.doesNotMatch(css.text, /linear-gradient|radial-gradient/);

    const hapticJs = await call(origin, '/ui/haptic.js');
    assert.equal(hapticJs.status, 200);
    assert.match(hapticJs.text, /navigator\.vibrate/);
    assert.doesNotMatch(hapticJs.text, /prefers-reduced-motion/);
    assert.match(appJs.text, /from '\.\/haptic\.js'/);

    const sheetJs = await call(origin, '/ui/sheet.js');
    assert.equal(sheetJs.status, 200);
    assert.match(sheetJs.text, /pullDownToClose/);
    assert.match(sheetJs.text, /showModal/);
    assert.match(sheetJs.text, /getPropertyValue\(['"]--sheet-duration-close['"]\)/);
    assert.match(sheetJs.text, /getPropertyValue\(['"]--sheet-ease['"]\)/);
    assert.match(sheetJs.text, /prefers-reduced-motion/);
    assert.match(sheetJs.text, /from '\.\/haptic\.js'/);

    const swipeJs = await call(origin, '/ui/swipe.js');
    assert.equal(swipeJs.status, 200);
    assert.match(swipeJs.text, /snapRevealX|decideRevealSnap/);
    assert.match(swipeJs.text, /touchstart|touchmove/);
    assert.match(swipeJs.text, /rowTapIntent/);
    assert.match(swipeJs.text, /intent !== ['"]detail['"]/);
    assert.doesNotMatch(swipeJs.text, /bindSwipe|flyOff|swipe-stamp/);
    assert.match(swipeJs.text, /from '\.\/haptic\.js'/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/haptic\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/swipe\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/bills\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/accordion\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/segmented\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/trends\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/ledger-state\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/trends-view\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/category-picker\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/bills-view\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/el\.js/);
    assert.match(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/category-avatar\.js/);
    assert.doesNotMatch(readFileSync(join(roots.src, 'sw.js'), 'utf8'), /\/ui\/ledger\.js/);

    const billsJs = await call(origin, '/ui/bills.js');
    assert.equal(billsJs.status, 200);
    assert.match(billsJs.text, /Shared — your share/);
    assert.match(billsJs.text, /Charge .* your share/);
    assert.match(billsJs.text, /others pay back/);
    assert.match(billsJs.text, /your share \$\{formatChf/);
    assert.match(billsJs.text, /bill: \$\{share\.bill_label\}/);
    assert.match(appJs.text, /billShareRowText|appendTxShare/);
    assert.match(css.text, /\.row-share/);
    assert.match(css.text, /\.card-share/);

    const decideJs = await call(origin, '/ui/decide.js');
    assert.equal(decideJs.status, 200);
    assert.match(decideJs.text, /changeCategoryBody/);
    assert.match(decideJs.text, /expected_rev/);
    assert.match(decideJs.text, /defaultSplitExtraCategory|categoryIdByLeaf/);

    assert.equal((await call(origin, '/ui/motion.js')).status, 404);

    const manifest = await call(origin, '/ui/manifest.webmanifest');
    assert.equal(manifest.status, 200);
    assert.match(manifest.text, /standalone/);

    const icon = await call(origin, '/ui/icon.svg');
    assert.equal(icon.status, 200);

    const money = await call(origin, '/ui/money.js');
    assert.equal(money.status, 200);
    assert.match(money.text, /formatChf/);
    assert.match(money.text, /formatSignedChf/);
    assert.match(money.text, /\\u2212|−/);

    const months = await call(origin, '/ui/v1/months');
    assert.equal(months.status, 200);
    const monthBody = months.json as { months: Array<{ ym: string }> };
    assert.ok(monthBody.months.some((row) => row.ym === '2024-10'));

    const traversal = await call(origin, '/ui/%2e%2e/http/server.js');
    assert.equal(traversal.status, 404);

    const source = await call(origin, '/ui/app.ts');
    assert.equal(source.status, 404);

    const missing = await call(origin, '/ui/does-not-exist.js');
    assert.equal(missing.status, 404);
  });
});

test('smoke: the client /ui/v1 calls on a synthetic month move months', async () => {
  await withServer(async ({ origin, db }) => {
    seedUiFixture(db);

    const months = await call(origin, '/ui/v1/months');
    assert.equal(months.status, 200);
    const monthBody = months.json as { months: Array<{ ym: string; state: string }> };
    assert.equal(monthBody.months.find((row) => row.ym === '2024-10')?.state, 'open');

    const queue = await call(origin, '/ui/v1/months/2024-10/queue?mode=full');
    assert.equal(queue.status, 200);
    const cards = (queue.json as {
      cards: Array<{ kind: string; tx?: { id: string }; bill_id?: string; category?: string | null }>;
    }).cards;
    assert.ok(cards.some((card) => card.kind === 'tx' && card.tx?.id === 'tx-cafe'));
    assert.ok(
      cards.some(
        (card) => card.kind === 'fixed_flag' && card.bill_id === 'example-rent' && card.category === 'living-rent'
      )
    );
    const ids = cards.filter((card) => card.kind === 'tx').map((card) => card.tx!.id);
    assert.deepEqual(ids, ['tx-cafe', 'tx-shop', 'tx-deli', 'tx-market', 'tx-transfer', 'tx-bakery']);

    const cats = await call(origin, '/ui/v1/categories');
    assert.equal(cats.status, 200);
    const catBody = cats.json as { categories: Array<{ id: string; sheet_column: string | null }> };
    assert.ok(
      catBody.categories.some((row) => row.id === 'Exclude/Paid-for-someone' && row.sheet_column === null)
    );
    assert.ok(
      catBody.categories.some((row) => row.id === 'Exclude/Self-transfer' && row.sheet_column === null)
    );
    assert.ok(
      catBody.categories.some((row) => row.id === 'Exclude/Ignore' && row.sheet_column === null)
    );

    const gone = await call(origin, '/ui/v1/months/2024-10/progress');
    assert.equal(gone.status, 404);

    const beforeMonths = await call(origin, '/ui/v1/months');
    const beforeRow = (beforeMonths.json as { months: Array<{ ym: string; decided: number; total: number; needs_attention: number }> }).months.find(
      (row) => row.ym === '2024-10'
    );
    assert.equal(beforeRow?.decided, 0);
    assert.ok((beforeRow?.total ?? 0) >= 7);
    assert.ok((beforeRow?.needs_attention ?? 0) >= 7);
    assert.ok(cards.some((card) => 'needs_attention' in card));

    const confirm = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-cafe',
        expected_rev: 0,
        verdict: { type: 'category', category: 'coffee' },
        remember: true
      }
    });
    assert.equal(confirm.status, 200);
    assert.equal((confirm.json as { decision: { decided_by: string; rev: number } }).decision.decided_by, 'ui');

    const afterConfirmMonths = await call(origin, '/ui/v1/months');
    const afterConfirmRow = (
      afterConfirmMonths.json as { months: Array<{ ym: string; decided: number; needs_attention: number }> }
    ).months.find((row) => row.ym === '2024-10');
    assert.equal(afterConfirmRow?.decided, (beforeRow?.decided ?? 0) + 1);
    assert.equal(afterConfirmRow?.needs_attention, (beforeRow?.needs_attention ?? 0) - 1);

    const change = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-shop',
        expected_rev: 0,
        verdict: { type: 'category', category: 'snacks' },
        remember: true
      }
    });
    assert.equal(change.status, 200);

    const even = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-deli',
        expected_rev: 0,
        verdict: { type: 'split', even: { a: 'coffee', b: 'snacks' } },
        remember: true
      }
    });
    assert.equal(even.status, 200);
    const evenParts = (even.json as { decision: { verdict: { parts: Array<{ amount_cents: number }> } } }).decision
      .verdict.parts;
    assert.equal(
      evenParts.reduce((sum, part) => sum + part.amount_cents, 0),
      1001
    );
    assert.deepEqual(
      evenParts.map((part) => part.amount_cents),
      [501, 500]
    );

    const custom = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-market',
        expected_rev: 0,
        verdict: {
          type: 'split',
          parts: [
            { category: 'coffee', amount_cents: 900 },
            { category: 'snacks', amount_cents: 600 }
          ]
        },
        remember: true
      }
    });
    assert.equal(custom.status, 200);

    const exclude = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-transfer',
        expected_rev: 0,
        verdict: { type: 'exclude', reason: 'transfer' },
        remember: true
      }
    });
    assert.equal(exclude.status, 200);

    const noted = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-bakery',
        expected_rev: 0,
        verdict: { type: 'category', category: 'snacks' },
        note: 'synthetic note',
        remember: false
      }
    });
    assert.equal(noted.status, 200);
    assert.equal(getDecision(db, 'tx-bakery')?.rememberMerchant, false);
    assert.equal(getDecision(db, 'tx-bakery')?.note, 'synthetic note');

    const undone = await call(origin, '/ui/v1/decisions/tx-bakery/undo', {
      method: 'POST',
      body: { expected_rev: 0 }
    });
    assert.equal(undone.status, 200);
    assert.equal(getDecision(db, 'tx-bakery'), undefined);

    const firstManual = await call(origin, '/ui/v1/manual-entries', {
      method: 'POST',
      body: {
        booked_on: '2024-10-21',
        merchant_raw: 'Twint Example',
        amount_cents: 350,
        source: 'twint'
      }
    });
    const secondManual = await call(origin, '/ui/v1/manual-entries', {
      method: 'POST',
      body: {
        booked_on: '2024-10-21',
        merchant_raw: 'Twint Example',
        amount_cents: 350,
        source: 'twint'
      }
    });
    assert.equal(firstManual.status, 200);
    assert.equal(secondManual.status, 200);
    const id1 = (firstManual.json as { transaction: { id: string } }).transaction.id;
    const id2 = (secondManual.json as { transaction: { id: string } }).transaction.id;
    assert.notEqual(id1, id2);

    const ack = await call(origin, '/ui/v1/acks', {
      method: 'POST',
      body: { month: '2024-10', bill_id: 'example-rent', kind: 'missing' }
    });
    assert.equal(ack.status, 200);

    const afterMonths = await call(origin, '/ui/v1/months');
    const afterRow = (
      afterMonths.json as { months: Array<{ ym: string; decided: number; total: number; needs_attention: number }> }
    ).months.find((row) => row.ym === '2024-10');
    assert.ok((afterRow?.decided ?? 0) > (afterConfirmRow?.decided ?? 0));
    assert.ok((afterRow?.total ?? 0) > (beforeRow?.total ?? 0));

    insertMonth(db, { ym: '2024-11', kind: 'transactional', state: 'closed', currentVersion: 1 });
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-closed',
        bookedOn: '2024-11-02',
        merchantRaw: 'Closed Example',
        merchantKey: 'closed example',
        batchId: 'batch-ui'
      })
    );
    const closedWrite = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-closed',
        expected_rev: 0,
        verdict: { type: 'category', category: 'coffee' }
      }
    });
    assert.equal(closedWrite.status, 200);
    const closedDecision = getDecision(db, 'tx-closed');
    assert.equal(closedDecision?.verdict.type, 'category');
    assert.equal(closedDecision?.verdict.type === 'category' && closedDecision.verdict.category, 'coffee');
  });
});

test('even split n people leftover cents go to my share; n=2 matches 50/50; n out of range is rejected', async () => {
  await withServer(async ({ origin, db }) => {
    seedUiFixture(db);

    const thirds = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-shop',
        expected_rev: 0,
        verdict: { type: 'split', even: { a: 'coffee', b: 'snacks', n: 3 } }
      }
    });
    assert.equal(thirds.status, 200);
    const thirdParts = (
      thirds.json as { decision: { verdict: { parts: Array<{ category: string; amount_cents: number }> } } }
    ).decision.verdict.parts;
    assert.deepEqual(
      thirdParts.map((part) => ({ category: part.category, amount_cents: part.amount_cents })),
      [
        { category: 'coffee', amount_cents: 668 },
        { category: 'snacks', amount_cents: 666 },
        { category: 'snacks', amount_cents: 666 }
      ]
    );
    assert.equal(
      thirdParts.reduce((sum, part) => sum + part.amount_cents, 0),
      2000
    );

    const hundred = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-market',
        expected_rev: 0,
        verdict: { type: 'split', even: { a: 'coffee', b: 'snacks', n: 3 } }
      }
    });
    assert.equal(hundred.status, 200);
    const marketParts = (
      hundred.json as { decision: { verdict: { parts: Array<{ amount_cents: number }> } } }
    ).decision.verdict.parts;
    assert.deepEqual(
      marketParts.map((part) => part.amount_cents),
      [500, 500, 500]
    );

    const bad = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-cafe',
        expected_rev: 0,
        verdict: { type: 'split', even: { a: 'coffee', b: 'snacks', n: 1 } }
      }
    });
    assert.equal(bad.status, 400);
  });
});

test('category change from the list saves immediately and honours just-this-one', async () => {
  await withServer(async ({ origin, db }) => {
    seedUiFixture(db);

    const remembered = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-shop',
        expected_rev: 0,
        verdict: { type: 'category', category: 'snacks' },
        remember: true
      }
    });
    assert.equal(remembered.status, 200);
    assert.equal(getDecision(db, 'tx-shop')?.rememberMerchant, true);
    assert.equal(
      (getDecision(db, 'tx-shop')?.verdict as { type: string; category: string }).category,
      'snacks'
    );

    const queue = await call(origin, '/ui/v1/months/2024-10/queue?mode=full');
    const shop = (
      queue.json as { cards: Array<{ kind: string; tx?: { id: string }; decision?: { verdict: { category: string } } }> }
    ).cards.find((card) => card.kind === 'tx' && card.tx?.id === 'tx-shop');
    assert.equal(shop?.decision?.verdict.category, 'snacks');

    const justOne = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-bakery',
        expected_rev: 0,
        verdict: { type: 'category', category: 'coffee' },
        remember: false
      }
    });
    assert.equal(justOne.status, 200);
    assert.equal(getDecision(db, 'tx-bakery')?.rememberMerchant, false);

    const open = await call(origin, '/ui/v1/months/2024-10/queue?mode=open');
    const openIds = (
      open.json as { cards: Array<{ kind: string; tx?: { id: string } }> }
    ).cards.filter((card) => card.kind === 'tx').map((card) => card.tx!.id);
    assert.equal(openIds.includes('tx-shop'), false);
    assert.equal(openIds.includes('tx-bakery'), true);
  });
});

test('sheet actions split, exclude, note, and undo a decision', async () => {
  await withServer(async ({ origin, db }) => {
    seedUiFixture(db);

    const confirm = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-cafe',
        expected_rev: 0,
        verdict: { type: 'category', category: 'coffee' },
        remember: true
      }
    });
    assert.equal(confirm.status, 200);

    const split = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-deli',
        expected_rev: 0,
        verdict: { type: 'split', even: { a: 'coffee', b: 'snacks' } },
        remember: true
      }
    });
    assert.equal(split.status, 200);

    const exclude = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-transfer',
        expected_rev: 0,
        verdict: { type: 'exclude', reason: 'transfer' },
        remember: true
      }
    });
    assert.equal(exclude.status, 200);

    const noted = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-market',
        expected_rev: 0,
        verdict: { type: 'category', category: 'snacks' },
        note: 'synthetic sheet note',
        remember: true
      }
    });
    assert.equal(noted.status, 200);
    assert.equal(getDecision(db, 'tx-market')?.note, 'synthetic sheet note');

    const unreview = await call(origin, '/ui/v1/decisions/tx-cafe/undo', {
      method: 'POST',
      body: { expected_rev: getDecision(db, 'tx-cafe')!.rev }
    });
    assert.equal(unreview.status, 200);
    assert.equal(getDecision(db, 'tx-cafe'), undefined);

    const ack = await call(origin, '/ui/v1/acks', {
      method: 'POST',
      body: { month: '2024-10', bill_id: 'example-rent', kind: 'missing' }
    });
    assert.equal(ack.status, 200);
  });
});

test('payback link, overdue flag, and gift conversion', async () => {
  await withServer(async ({ origin, db }) => {
    seedUiFixture(db);
    db.prepare(
      `INSERT INTO category (id, "group", leaf, tier, active, sheet_column)
       VALUES ('Gifts/Donations/Gift', 'Gifts/Donations', 'Gift', 'gifting', 1, NULL)`
    ).run();
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-course',
        bookedOn: '2024-10-01',
        merchantRaw: 'Example Course',
        merchantKey: 'example course',
        original: { amount: 18500, currency: 'CHF' },
        chf: { amount: 18500, fx: null, status: 'ok' }
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-in',
        bookedOn: '2024-10-12',
        merchantRaw: 'Example Transfer',
        merchantKey: 'example transfer',
        original: { amount: -18500, currency: 'CHF' },
        chf: { amount: -18500, fx: null, status: 'ok' }
      })
    );

    const decided = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-course',
        expected_rev: 0,
        verdict: { type: 'category', category: 'Exclude/Paid-for-someone' },
        remember: false
      }
    });
    assert.equal(decided.status, 200);

    const candidates = await call(origin, '/ui/v1/paybacks/candidates/tx-course');
    assert.equal(candidates.status, 200);
    const candBody = candidates.json as { role: string; candidates: Array<{ tx: { id: string } }> };
    assert.equal(candBody.role, 'outflow');
    assert.ok(candBody.candidates.some((row) => row.tx.id === 'tx-in'));

    const linked = await call(origin, '/ui/v1/paybacks', {
      method: 'POST',
      body: { repayment_tx_id: 'tx-in', outflow_tx_id: 'tx-course' }
    });
    assert.equal(linked.status, 200);
    const again = await call(origin, '/ui/v1/paybacks', {
      method: 'POST',
      body: { repayment_tx_id: 'tx-in', outflow_tx_id: 'tx-course' }
    });
    assert.equal(again.status, 200);
    assert.equal(
      (again.json as { link: { id: string } }).link.id,
      (linked.json as { link: { id: string } }).link.id
    );

    const queue = await call(origin, '/ui/v1/months/2024-10/queue?mode=full');
    const cards = (
      queue.json as {
        cards: Array<{
          kind: string;
          tx?: { id: string };
          payback?: { status: string | null };
          suggestion?: { flags: string[] };
        }>;
      }
    ).cards;
    const course = cards.find((card) => card.tx?.id === 'tx-course');
    assert.equal(course?.payback?.status, 'paid_back');

    const unlink = await call(
      origin,
      `/ui/v1/paybacks/${(linked.json as { link: { id: string } }).link.id}`,
      { method: 'DELETE' }
    );
    assert.equal(unlink.status, 200);

    const gift = await call(origin, '/ui/v1/gift', {
      method: 'POST',
      body: { tx_id: 'tx-course', expected_rev: 0 }
    });
    assert.equal(gift.status, 200);
    assert.equal(
      (gift.json as { decision: { verdict: { type: string; category?: string } } }).decision.verdict.category,
      'Gifts/Donations/Gift'
    );
  });
});

test('GET /manifest.webmanifest and /sw.js are served for PWA install', async () => {
  const roots = uiRoots();
  const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const name of ['icon-192.png', 'icon-512.png', 'icon-512-maskable.png', 'apple-touch-icon.png']) {
    const bytes = readFileSync(join(roots.src, 'icons', name));
    assert.equal(bytes.subarray(0, 8).equals(pngMagic), true);
  }

  await withServer(async ({ origin }) => {
    const page = await call(origin, '/');
    assert.equal(page.status, 200);
    assert.match(page.text, /href="\/manifest\.webmanifest"/);
    assert.match(page.text, /apple-touch-icon\.png/);
    assert.match(page.text, /viewport-fit=cover/);
    assert.match(page.text, /<meta name="color-scheme" content="light">/);
    assert.match(page.text, /<meta name="theme-color" content="#f3f4f6">/);
    assert.doesNotMatch(page.text, /prefers-color-scheme/);
    assert.match(page.text, /apple-mobile-web-app-capable/);
    assert.match(page.text, /apple-mobile-web-app-status-bar-style/);
    assert.match(page.text, /Update available, tap to reload/);
    assert.match(page.text, /Split evenly/);
    assert.doesNotMatch(page.text, /50 \/ 50/);

    const manifestRes = await call(origin, '/manifest.webmanifest');
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') ?? '', /application\/manifest\+json/);
    const manifest = JSON.parse(manifestRes.text) as {
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      theme_color: string;
      background_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };
    assert.equal(manifest.name, 'finances v4');
    assert.equal(manifest.short_name, 'finances');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.theme_color, '#f3f4f6');
    assert.equal(manifest.background_color, '#f3f4f6');
    assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192' && icon.type === 'image/png'));
    assert.ok(
      manifest.icons.some(
        (icon) => icon.sizes === '512x512' && icon.type === 'image/png' && icon.purpose === 'any'
      )
    );
    assert.ok(
      manifest.icons.some(
        (icon) => icon.sizes === '512x512' && icon.type === 'image/png' && icon.purpose === 'maskable'
      )
    );

    const sw = await call(origin, '/sw.js');
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type') ?? '', /javascript/);
    assert.match(sw.text, /finances-v4-shell-[0-9a-f]{12}/);
    assert.doesNotMatch(sw.text, /__CACHE_VERSION__/);
    assert.match(sw.text, /startsWith\('\/agent\/v1\/'\)\) return;/);
    assert.match(sw.text, /path === '\/healthz' \|\| path === '\/version'/);
    assert.match(sw.text, /startsWith\('\/ui\/v1\/'\)/);
    assert.match(sw.text, /event\.respondWith\(fetch\(event\.request\)\)/);
    assert.doesNotMatch(sw.text, /\/ui\/v1[\s\S]*caches\.(put|add)/);
    assert.match(sw.text, /\/ui\/color\.js/);
    assert.match(sw.text, /\/ui\/lucide\.js/);
    assert.match(sw.text, /\/ui\/category-icon\.js/);
    assert.match(sw.text, /\/ui\/refresh\.js/);
    assert.match(sw.text, /\/ui\/haptic\.js/);
    assert.match(sw.text, /\/ui\/sheet\.js/);
    assert.match(sw.text, /\/ui\/decide\.js/);
    assert.match(sw.text, /\/ui\/buckets\.js/);
    assert.match(sw.text, /\/ui\/bills\.js/);
    assert.match(sw.text, /\/ui\/segmented\.js/);
    assert.match(sw.text, /\/ui\/ledger-state\.js/);
    assert.doesNotMatch(sw.text, /\/ui\/month-select\.js/);
    assert.match(sw.text, /\/ui\/trends-view\.js/);
    assert.match(sw.text, /\/ui\/category-picker\.js/);
    assert.match(sw.text, /\/ui\/bills-view\.js/);
    assert.match(sw.text, /\/ui\/el\.js/);
    assert.match(sw.text, /\/ui\/category-avatar\.js/);
    assert.doesNotMatch(sw.text, /\/ui\/ledger\.js/);
    assert.doesNotMatch(sw.text, /\/ui\/motion\.js/);

    const png = await call(origin, '/ui/icons/icon-192.png');
    assert.equal(png.status, 200);
    assert.match(png.headers.get('content-type') ?? '', /image\/png/);
    assert.equal((await call(origin, '/ui/sw.js')).status, 404);

    const appJs = await call(origin, '/ui/app.js');
    assert.match(appJs.text, /isSecureContext/);
    assert.match(appJs.text, /serviceWorker/);
    assert.match(appJs.text, /refreshToNewestBuild/);
    assert.match(appJs.text, /createLucideIcon\('refresh-cw'\)/);
    assert.match(appJs.text, /getVersion/);
    assert.match(appJs.text, /formatBuildStamp/);
    assert.match(appJs.text, /shortGitSha/);
    assert.match(appJs.text, /loadBuildStamp/);
    assert.doesNotMatch(appJs.text, /settings-view/);
    assert.doesNotMatch(appJs.text, /next === 'settings'/);

    const refreshJs = await call(origin, '/ui/refresh.js');
    assert.equal(refreshJs.status, 200);
    assert.match(refreshJs.text, /registration\.update/);
    assert.match(refreshJs.text, /skipWaiting/);
  });
});

test('POST /ui/v1/categories creates a leaf and rejects a duplicate in the same group', async () => {
  await withServer(async ({ origin, db }) => {
    seedUiFixture(db);
    const created = await call(origin, '/ui/v1/categories', {
      method: 'POST',
      body: { group: 'Food', leaf: 'Matcha' }
    });
    assert.equal(created.status, 200);
    const cat = (created.json as {
      category: { id: string; group: string; leaf: string; user_created: boolean; sheet_column: string };
    }).category;
    assert.equal(cat.id, 'Food/Matcha');
    assert.equal(cat.group, 'Food');
    assert.equal(cat.leaf, 'Matcha');
    assert.equal(cat.user_created, true);
    assert.equal(cat.sheet_column, 'C');

    const listed = await call(origin, '/ui/v1/categories');
    const cats = (listed.json as { categories: Array<{ id: string; group: string }> }).categories;
    assert.ok(cats.some((row) => row.id === 'Food/Matcha' && row.group === 'Food'));

    const decided = await call(origin, '/ui/v1/decisions', {
      method: 'POST',
      body: {
        tx_id: 'tx-cafe',
        expected_rev: 0,
        verdict: { type: 'category', category: 'Food/Matcha' },
        remember: true
      }
    });
    assert.equal(decided.status, 200);
    assert.equal(
      (decided.json as { decision: { verdict: { category: string } } }).decision.verdict.category,
      'Food/Matcha'
    );

    const dup = await call(origin, '/ui/v1/categories', {
      method: 'POST',
      body: { group: 'Food', leaf: 'MATCHA' }
    });
    assert.equal(dup.status, 409);
  });
});

test('queue bill_share is only set for a covered shared charge', async () => {
  await withServer(async ({ origin, db }) => {
    insertImportBatch(db, sampleBatch());
    seedCategory(db, 'tech-phone', 'Phone', 'Tech');
    seedCategory(db, 'living-rent', 'Rent', 'Living');
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-stream',
        bookedOn: '2024-10-04',
        merchantRaw: 'Example Stream Family Plan',
        merchantKey: 'example stream family plan',
        original: { amount: 2695, currency: 'CHF' },
        chf: { amount: 2695, fx: null, status: 'ok' }
      })
    );
    insertRawTransaction(
      db,
      sampleRaw({
        id: 'tx-rent',
        bookedOn: '2024-10-03',
        merchantRaw: 'Example Landlord Inc',
        merchantKey: 'example landlord inc',
        original: { amount: 80000, currency: 'CHF' },
        chf: { amount: 80000, fx: null, status: 'ok' }
      })
    );
    upsertBill(db, {
      billId: 'example-family-stream',
      effectiveFrom: '2024-01',
      amount: 449,
      category: 'tech-phone',
      label: 'Example Family Stream',
      merchantPatterns: ['example stream family'],
      shareOf: { numerator: 1, denominator: 6 },
      group: 'apps'
    });
    upsertBill(db, {
      billId: 'example-rent',
      effectiveFrom: '2024-01',
      amount: 80000,
      category: 'living-rent',
      label: 'Example Rent',
      merchantPatterns: ['example landlord']
    });

    const queue = await call(origin, '/ui/v1/months/2024-10/queue?mode=full');
    assert.equal(queue.status, 200);
    const cards = (
      queue.json as {
        cards: Array<{
          kind: string;
          tx?: { id: string };
          bill_share?: { share_cents: number; charge_cents: number; bill_label: string } | null;
        }>;
      }
    ).cards;
    const stream = cards.find((card) => card.tx?.id === 'tx-stream');
    const rent = cards.find((card) => card.tx?.id === 'tx-rent');
    assert.deepEqual(stream?.bill_share, {
      share_cents: 449,
      charge_cents: 2695,
      bill_label: 'Example Family Stream'
    });
    assert.equal(rent?.bill_share, null);
  });
});

test('UI manual entries accept cash item-only and twint extras; date month is independent of review month', async () => {
  await withServer(async ({ origin, db }) => {
    seedUiFixture(db);
    insertMonth(db, { ym: '2024-09', kind: 'transactional', state: 'closed', currentVersion: 1 });

    const cash = await call(origin, '/ui/v1/manual-entries', {
      method: 'POST',
      body: {
        booked_on: '2024-10-22',
        item: 'Bakery',
        amount_cents: 380,
        source: 'cash'
      }
    });
    assert.equal(cash.status, 200);
    const cashTx = (cash.json as { transaction: { id: string; source: string; merchant_raw: string; description: string | null } })
      .transaction;
    assert.equal(cashTx.source, 'cash');
    assert.equal(cashTx.merchant_raw, 'Bakery');
    assert.equal(cashTx.description, null);
    assert.equal(getDecision(db, cashTx.id), undefined);
    const cashRow = getRawTransaction(db, cashTx.id);
    assert.equal(cashRow?.enteredBy, 'manual');

    const queue = await call(origin, '/ui/v1/months/2024-10/queue');
    const cards = (queue.json as { cards: Array<{ kind: string; tx?: { id: string } }> }).cards;
    assert.ok(cards.some((card) => card.kind === 'tx' && card.tx?.id === cashTx.id));

    const twint = await call(origin, '/ui/v1/manual-entries', {
      method: 'POST',
      body: {
        booked_on: '2024-10-22',
        item: 'Coffee',
        merchant_raw: 'Cafe Counter',
        amount_cents: 650,
        source: 'twint',
        category: 'coffee',
        note: 'synthetic note'
      }
    });
    assert.equal(twint.status, 200);
    const twintTx = (
      twint.json as { transaction: { id: string; merchant_raw: string; description: string | null; source: string } }
    ).transaction;
    assert.equal(twintTx.source, 'twint');
    assert.equal(twintTx.merchant_raw, 'Cafe Counter');
    assert.equal(twintTx.description, 'Coffee');
    const decision = getDecision(db, twintTx.id);
    assert.equal(decision?.verdict.type, 'category');
    assert.equal(decision?.verdict.type === 'category' && decision.verdict.category, 'coffee');
    assert.equal(decision?.note, 'synthetic note');
    assert.equal(decision?.rememberMerchant, false);
    assert.equal(listMerchantMemory(db).length, 0);

    const ledger = await call(origin, '/ui/v1/months/2024-10/ledger');
    const lines = (ledger.json as { lines: Array<{ tx_id: string | null; merchant: string; source: string; category: string }> }).lines;
    assert.ok(lines.some((line) => line.tx_id === twintTx.id && line.merchant === 'Cafe Counter' && line.source === 'twint'));
    assert.equal(lines.some((line) => line.tx_id === cashTx.id), false);

    const closedDate = await call(origin, '/ui/v1/manual-entries', {
      method: 'POST',
      body: {
        booked_on: '2024-09-12',
        item: 'Closed kiosk',
        amount_cents: 200,
        source: 'cash'
      }
    });
    assert.equal(closedDate.status, 200);
    const closedTx = (closedDate.json as { transaction: { id: string; booked_on: string; merchant_raw: string } })
      .transaction;
    assert.equal(closedTx.booked_on, '2024-09-12');
    assert.equal(closedTx.merchant_raw, 'Closed kiosk');
    assert.ok(getRawTransaction(db, closedTx.id));
  });
});

test('GET /ui/v1/months/:ym/ledger breakdown totals match the month summary', async () => {
  await withServer(async ({ origin, db }) => {
    seedBreakdownFixture(db);
    const res = await call(origin, '/ui/v1/months/2024-10/ledger');
    assert.equal(res.status, 200);
    const body = res.json as {
      lines: Array<{
        line_id: string;
        source: string;
        category: string;
        amount_cents: number;
        splitwise_adjustment: number | null;
      }>;
    };
    assert.ok(body.lines.some((line) => line.source === 'fixed' && line.amount_cents === 80000));
    assert.ok(body.lines.some((line) => line.source === 'splitwise' && line.amount_cents < 0));
    assert.ok(body.lines.some((line) => line.splitwise_adjustment === -1000));
    assert.equal(
      body.lines.some((line) => line.line_id.startsWith('tx-rent:')),
      false
    );

    const rentLines = body.lines.filter((line) => line.category === 'Home/Rent');
    const rentTotal = rentLines.reduce((sum, line) => sum + line.amount_cents, 0);
    const allTotal = body.lines.reduce((sum, line) => sum + line.amount_cents, 0);
    assert.equal(rentTotal, 60000);
    assert.equal(allTotal, 63000);
  });
});

test('GET /ui/v1/report returns month totals across a range without the agent token', async () => {
  await withServer(async ({ origin, db }) => {
    seedBreakdownFixture(db);
    const res = await call(origin, '/ui/v1/report?from=2024-09&to=2024-10');
    assert.equal(res.status, 200);
    const body = res.json as {
      from: string;
      to: string;
      months: Array<{ ym: string; origin: string; total_cents?: number; categories?: Record<string, number> }>;
    };
    assert.equal(body.from, '2024-09');
    assert.equal(body.to, '2024-10');
    assert.deepEqual(
      body.months.map((row) => [row.ym, row.origin]),
      [
        ['2024-09', 'gap'],
        ['2024-10', 'transactions']
      ]
    );
    const oct = body.months[1]!;
    assert.equal(oct.total_cents, 63000);
    assert.equal(oct.categories?.['Home/Rent'], 60000);
    assert.equal(oct.categories?.['Food/Groceries'], 3000);

    const missing = await call(origin, '/ui/v1/report?from=2024-09');
    assert.equal(missing.status, 400);
  });
});

test('the UI listener is still createFinancesServer on one port', () => {
  const src = readFileSync(fileURLToPath(new URL('./server.js', import.meta.url)), 'utf8');
  assert.match(src, /tryServeUi/);
  assert.equal(typeof createFinancesServer, 'function');
});
