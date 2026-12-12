import { EVEN_SHARE_MAX, EVEN_SHARE_MIN, type ExcludeReason, type Tier } from '../domain/index.js';
import type { ManualEntry } from '../ingest/index.js';

export class SchemaError extends Error {
  readonly code = 'invalid_body' as const;
  readonly issues: string[];

  constructor(issues: string[]) {
    super(issues[0] ?? 'invalid body');
    this.name = 'SchemaError';
    this.issues = issues;
  }
}

function fail(issue: string): never {
  throw new SchemaError([issue]);
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${path || 'body'} must be an object`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknown(obj: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const extra = Object.keys(obj).filter((key) => !allowed.includes(key));
  if (extra.length > 0) {
    throw new SchemaError(extra.map((key) => `${path ? `${path}.` : ''}${key} is not allowed`));
  }
}

function has(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function requiredString(obj: Record<string, unknown>, key: string, path: string): string {
  const value = obj[key];
  if (typeof value !== 'string') fail(`${path}.${key} must be a string`);
  return value;
}

function optionalString(obj: Record<string, unknown>, key: string, path: string): string | undefined {
  if (!has(obj, key)) return undefined;
  const value = obj[key];
  if (typeof value !== 'string') fail(`${path}.${key} must be a string`);
  return value;
}

function optionalNullableString(
  obj: Record<string, unknown>,
  key: string,
  path: string
): string | null | undefined {
  if (!has(obj, key)) return undefined;
  const value = obj[key];
  if (value === null) return null;
  if (typeof value !== 'string') fail(`${path}.${key} must be a string or null`);
  return value;
}

function requiredInt(obj: Record<string, unknown>, key: string, path: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    fail(`${path}.${key} must be an integer`);
  }
  return value;
}

function optionalInt(obj: Record<string, unknown>, key: string, path: string): number | undefined {
  if (!has(obj, key)) return undefined;
  return requiredInt(obj, key, path);
}

function optionalBool(obj: Record<string, unknown>, key: string, path: string): boolean | undefined {
  if (!has(obj, key)) return undefined;
  const value = obj[key];
  if (typeof value !== 'boolean') fail(`${path}.${key} must be a boolean`);
  return value;
}

const EXCLUDE_REASONS = new Set<ExcludeReason>(['transfer', 'card-payment', 'top-up', 'other']);
const SHA256 = /^[a-fA-F0-9]{64}$/;
const HASH = /^[a-fA-F0-9]{64}$/;

export type IngestFileInput = {
  name: string;
  sourceHint?: string;
  me?: string;
  bytes: Buffer;
  sha256: string;
};

export type SplitEven = { a: string; b: string; n?: number };
export type SplitPart = { category: string; amount: number };

export type ParsedVerdict =
  | { type: 'category'; category: string }
  | { type: 'exclude'; reason: ExcludeReason }
  | { type: 'split'; parts: SplitPart[] }
  | { type: 'split'; even: SplitEven };

export type ParsedDecision = {
  txId: string;
  expectedRev: number;
  verdict: ParsedVerdict;
  note?: string;
  remember?: boolean;
};

function parseVerdict(value: unknown, path: string): ParsedVerdict {
  const obj = asObject(value, path);
  const type = requiredString(obj, 'type', path);
  if (type === 'category') {
    rejectUnknown(obj, ['type', 'category'], path);
    return { type: 'category', category: requiredString(obj, 'category', path) };
  }
  if (type === 'exclude') {
    rejectUnknown(obj, ['type', 'reason'], path);
    const reason = requiredString(obj, 'reason', path);
    if (!EXCLUDE_REASONS.has(reason as ExcludeReason)) fail(`${path}.reason is invalid`);
    return { type: 'exclude', reason: reason as ExcludeReason };
  }
  if (type === 'split') {
    rejectUnknown(obj, ['type', 'parts', 'even'], path);
    const hasParts = has(obj, 'parts');
    const hasEven = has(obj, 'even');
    if (hasParts === hasEven) fail(`${path} needs exactly one of parts, even`);
    if (hasEven) {
      const even = asObject(obj.even, `${path}.even`);
      rejectUnknown(even, ['a', 'b', 'n'], `${path}.even`);
      const parsed: SplitEven = {
        a: requiredString(even, 'a', `${path}.even`),
        b: requiredString(even, 'b', `${path}.even`)
      };
      if (has(even, 'n')) {
        const n = requiredInt(even, 'n', `${path}.even`);
        if (n < EVEN_SHARE_MIN || n > EVEN_SHARE_MAX) {
          fail(`${path}.even.n must be between ${EVEN_SHARE_MIN} and ${EVEN_SHARE_MAX}`);
        }
        parsed.n = n;
      }
      return { type: 'split', even: parsed };
    }
    if (!Array.isArray(obj.parts) || obj.parts.length < 1) {
      fail(`${path}.parts must be a non-empty array`);
    }
    return {
      type: 'split',
      parts: obj.parts.map((part, i) => {
        const row = asObject(part, `${path}.parts.${i}`);
        rejectUnknown(row, ['category', 'amount_cents'], `${path}.parts.${i}`);
        return {
          category: requiredString(row, 'category', `${path}.parts.${i}`),
          amount: requiredInt(row, 'amount_cents', `${path}.parts.${i}`)
        };
      })
    };
  }
  fail(`${path}.type is invalid`);
}

function parseDecisionFields(obj: Record<string, unknown>, path: string): ParsedDecision {
  const note = optionalString(obj, 'note', path);
  const remember = optionalBool(obj, 'remember', path);
  const parsed: ParsedDecision = {
    txId: requiredString(obj, 'tx_id', path),
    expectedRev: requiredInt(obj, 'expected_rev', path),
    verdict: parseVerdict(obj.verdict, `${path}.verdict`)
  };
  if (note !== undefined) parsed.note = note;
  if (remember !== undefined) parsed.remember = remember;
  return parsed;
}

function parseIngestFile(value: unknown, path: string): IngestFileInput {
  const obj = asObject(value, path);
  rejectUnknown(obj, ['name', 'source_hint', 'me', 'content_text', 'content_base64', 'sha256'], path);
  const name = requiredString(obj, 'name', path);
  if (name.length === 0) fail(`${path}.name is empty`);
  const sha256 = requiredString(obj, 'sha256', path);
  if (!SHA256.test(sha256)) fail(`${path}.sha256 must be 64 hex characters`);
  const hasText = has(obj, 'content_text');
  const hasB64 = has(obj, 'content_base64');
  if (hasText === hasB64) fail(`${path} needs exactly one of content_text, content_base64`);
  const bytes = hasText
    ? Buffer.from(requiredString(obj, 'content_text', path), 'utf8')
    : Buffer.from(requiredString(obj, 'content_base64', path), 'base64');
  const sourceHint = optionalString(obj, 'source_hint', path);
  const me = optionalString(obj, 'me', path);
  const file: IngestFileInput = { name, bytes, sha256 };
  if (sourceHint !== undefined) file.sourceHint = sourceHint;
  if (me !== undefined) file.me = me;
  return file;
}

export function parseIngestBody(value: unknown): IngestFileInput[] {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['files'], 'body');
  if (!Array.isArray(obj.files)) fail('body.files must be an array');
  return obj.files.map((file, i) => parseIngestFile(file, `files.${i}`));
}

export function parseManualEntryBody(value: unknown): ManualEntry {
  const obj = asObject(value, 'body');
  rejectUnknown(
    obj,
    [
      'source',
      'account',
      'booked_on',
      'merchant_raw',
      'item',
      'description',
      'amount_cents',
      'currency',
      'kind_hint',
      'category',
      'note'
    ],
    'body'
  );
  const amount = requiredInt(obj, 'amount_cents', 'body');
  if (amount <= 0) fail('body.amount_cents must be a positive integer');
  const merchantRaw = optionalString(obj, 'merchant_raw', 'body');
  const item = optionalString(obj, 'item', 'body');
  if (!merchantRaw?.trim() && !item?.trim()) fail('body needs item or merchant_raw');
  const entry: ManualEntry = {
    bookedOn: requiredString(obj, 'booked_on', 'body'),
    amount
  };
  const source = optionalString(obj, 'source', 'body');
  const account = optionalString(obj, 'account', 'body');
  const description = optionalString(obj, 'description', 'body');
  const currency = optionalString(obj, 'currency', 'body');
  const kindHint = optionalString(obj, 'kind_hint', 'body');
  const category = optionalString(obj, 'category', 'body');
  const note = optionalString(obj, 'note', 'body');
  if (source !== undefined) entry.source = source;
  if (account !== undefined) entry.account = account;
  if (merchantRaw !== undefined) entry.merchantRaw = merchantRaw;
  if (item !== undefined) entry.item = item;
  if (description !== undefined) entry.description = description;
  if (currency !== undefined) entry.currency = currency;
  if (kindHint !== undefined) entry.kindHint = kindHint;
  if (category?.trim()) entry.category = category.trim();
  if (note?.trim()) entry.note = note.trim();
  return entry;
}

export function parseDecisionBatch(value: unknown): ParsedDecision[] {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['items'], 'body');
  if (!Array.isArray(obj.items)) fail('body.items must be an array');
  return obj.items.map((item, i) => {
    const row = asObject(item, `items.${i}`);
    rejectUnknown(row, ['tx_id', 'expected_rev', 'verdict', 'note', 'remember'], `items.${i}`);
    return parseDecisionFields(row, `items.${i}`);
  });
}

export function parseUiDecision(value: unknown): ParsedDecision {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['tx_id', 'expected_rev', 'verdict', 'note', 'remember'], 'body');
  return parseDecisionFields(obj, 'body');
}

export function parseUndoBody(value: unknown): { expectedRev: number } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['expected_rev'], 'body');
  return { expectedRev: requiredInt(obj, 'expected_rev', 'body') };
}

export function parseUnlinkBody(value: unknown): { txId: string } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['tx_id'], 'body');
  return { txId: requiredString(obj, 'tx_id', 'body') };
}

export function parseCloseBody(value: unknown): { expectVersion?: number } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['expect_version'], 'body');
  const expectVersion = optionalInt(obj, 'expect_version', 'body');
  return expectVersion === undefined ? {} : { expectVersion };
}

export function parseReopenBody(value: unknown): { reason: string } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['reason'], 'body');
  return { reason: requiredString(obj, 'reason', 'body') };
}

export function parseMirrorAckBody(value: unknown): { version: number; hash: string } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['version', 'hash'], 'body');
  const hash = requiredString(obj, 'hash', 'body');
  if (!HASH.test(hash)) fail('body.hash must be 64 hex characters');
  return { version: requiredInt(obj, 'version', 'body'), hash: hash.toLowerCase() };
}

export function parseSnapshotAckBody(value: unknown): { sha256: string; driveRef: string } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['sha256', 'drive_ref'], 'body');
  const sha256 = requiredString(obj, 'sha256', 'body');
  if (!SHA256.test(sha256)) fail('body.sha256 must be 64 hex characters');
  const driveRef = requiredString(obj, 'drive_ref', 'body');
  if (driveRef.length === 0) fail('body.drive_ref is empty');
  return { sha256: sha256.toLowerCase(), driveRef };
}

export type ParsedAggregateBody = {
  categories: { [categoryId: string]: number };
  note?: string;
};

export function parseAggregateBody(value: unknown): ParsedAggregateBody {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['categories', 'note'], 'body');
  if (obj.categories === null || typeof obj.categories !== 'object' || Array.isArray(obj.categories)) {
    fail('body.categories must be an object');
  }
  const raw = obj.categories as Record<string, unknown>;
  const categories: { [categoryId: string]: number } = {};
  for (const key of Object.keys(raw)) {
    const amount = raw[key];
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) {
      fail(`body.categories.${key} must be an integer`);
    }
    categories[key] = amount;
  }
  const note = optionalString(obj, 'note', 'body');
  return note === undefined ? { categories } : { categories, note };
}

export type ParsedPaybackLink = {
  repaymentTxId: string;
  outflowTxId: string;
  outflowPart?: number;
  amountCents?: number;
};

export function parsePaybackLinkBody(value: unknown): ParsedPaybackLink {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['repayment_tx_id', 'outflow_tx_id', 'outflow_part', 'amount_cents'], 'body');
  const parsed: ParsedPaybackLink = {
    repaymentTxId: requiredString(obj, 'repayment_tx_id', 'body'),
    outflowTxId: requiredString(obj, 'outflow_tx_id', 'body')
  };
  const outflowPart = optionalInt(obj, 'outflow_part', 'body');
  const amountCents = optionalInt(obj, 'amount_cents', 'body');
  if (outflowPart !== undefined) parsed.outflowPart = outflowPart;
  if (amountCents !== undefined) parsed.amountCents = amountCents;
  return parsed;
}

export function parseGiftBody(value: unknown): { txId: string; expectedRev: number; part?: number } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['tx_id', 'expected_rev', 'part'], 'body');
  const parsed: { txId: string; expectedRev: number; part?: number } = {
    txId: requiredString(obj, 'tx_id', 'body'),
    expectedRev: requiredInt(obj, 'expected_rev', 'body')
  };
  const part = optionalInt(obj, 'part', 'body');
  if (part !== undefined) parsed.part = part;
  return parsed;
}

export function parseCreateCategoryBody(value: unknown): { group: string; leaf: string } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['group', 'leaf'], 'body');
  return {
    group: requiredString(obj, 'group', 'body'),
    leaf: requiredString(obj, 'leaf', 'body')
  };
}

const TIERS = new Set<Tier>(['need', 'want', 'gifting', 'savings']);

export type ParsedUpdateCategoryTiersBody = {
  tiers: Record<string, Tier>;
};

export function parseUpdateCategoryTiersBody(value: unknown): ParsedUpdateCategoryTiersBody {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['tiers'], 'body');
  if (obj.tiers === null || typeof obj.tiers !== 'object' || Array.isArray(obj.tiers)) {
    fail('body.tiers must be an object');
  }
  const raw = obj.tiers as Record<string, unknown>;
  const keys = Object.keys(raw);
  if (keys.length === 0) fail('body.tiers must be a non-empty object');
  const tiers: Record<string, Tier> = {};
  for (const key of keys) {
    const tier = raw[key];
    if (typeof tier !== 'string' || !TIERS.has(tier as Tier)) {
      fail(`body.tiers.${key} is invalid`);
    }
    tiers[key] = tier as Tier;
  }
  return { tiers };
}

const BILL_GROUPS = new Set(['bills', 'apps', 'commitments']);

function optionalStringArray(obj: Record<string, unknown>, key: string, path: string): string[] | undefined {
  if (!has(obj, key)) return undefined;
  const value = obj[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    fail(`${path}.${key} must be an array of strings`);
  }
  return value as string[];
}

function optionalShare(
  obj: Record<string, unknown>,
  key: string,
  path: string
): { numerator: number; denominator: number } | boolean | undefined {
  if (!has(obj, key)) return undefined;
  const value = obj[key];
  if (value === null) return false;
  if (typeof value === 'boolean') return value;
  const share = asObject(value, `${path}.${key}`);
  rejectUnknown(share, ['numerator', 'denominator'], `${path}.${key}`);
  const numerator = requiredInt(share, 'numerator', `${path}.${key}`);
  const denominator = requiredInt(share, 'denominator', `${path}.${key}`);
  return { numerator, denominator };
}

export type ParsedBillWrite = {
  billId?: string;
  effectiveFrom?: string;
  amount?: number;
  category?: string;
  label?: string;
  periodMonths?: number;
  renewalMonth?: number | null;
  nextRenewal?: string | null;
  group?: 'bills' | 'apps' | 'commitments';
  merchantPatterns?: string[];
  coverAnyAmount?: boolean;
  shareOf?: boolean | { numerator: number; denominator: number };
  paidBackCents?: number;
  cancelledOn?: string | null;
  endsOn?: string | null;
  ended?: boolean;
};

const BILL_WRITE_KEYS = [
  'bill_id',
  'effective_from',
  'amount_cents',
  'category',
  'label',
  'period_months',
  'renewal_month',
  'next_renewal',
  'group',
  'merchant_patterns',
  'cover_any_amount',
  'share_of',
  'paid_back_cents',
  'cancelled_on',
  'ends_on',
  'ended'
] as const;

function parseBillWrite(value: unknown, path: string, required: boolean): ParsedBillWrite {
  const obj = asObject(value, path);
  rejectUnknown(obj, BILL_WRITE_KEYS, path);
  const parsed: ParsedBillWrite = {};
  const billId = optionalString(obj, 'bill_id', path);
  const effectiveFrom = optionalString(obj, 'effective_from', path);
  const amount = optionalInt(obj, 'amount_cents', path);
  const category = optionalString(obj, 'category', path);
  const label = optionalString(obj, 'label', path);
  const periodMonths = optionalInt(obj, 'period_months', path);
  const nextRenewal = optionalNullableString(obj, 'next_renewal', path);
  const group = optionalString(obj, 'group', path);
  const merchantPatterns = optionalStringArray(obj, 'merchant_patterns', path);
  const coverAnyAmount = optionalBool(obj, 'cover_any_amount', path);
  const shareOf = optionalShare(obj, 'share_of', path);
  const paidBackCents = optionalInt(obj, 'paid_back_cents', path);
  const cancelledOn = optionalNullableString(obj, 'cancelled_on', path);
  const endsOn = optionalNullableString(obj, 'ends_on', path);
  const ended = optionalBool(obj, 'ended', path);
  if (billId !== undefined) parsed.billId = billId;
  if (effectiveFrom !== undefined) parsed.effectiveFrom = effectiveFrom;
  if (amount !== undefined) parsed.amount = amount;
  if (category !== undefined) parsed.category = category;
  if (label !== undefined) parsed.label = label;
  if (periodMonths !== undefined) parsed.periodMonths = periodMonths;
  if (has(obj, 'renewal_month')) {
    if (obj.renewal_month === null) parsed.renewalMonth = null;
    else parsed.renewalMonth = requiredInt(obj, 'renewal_month', path);
  }
  if (nextRenewal !== undefined) parsed.nextRenewal = nextRenewal;
  if (cancelledOn !== undefined) parsed.cancelledOn = cancelledOn;
  if (endsOn !== undefined) parsed.endsOn = endsOn;
  if (group !== undefined) {
    if (!BILL_GROUPS.has(group)) fail(`${path}.group is invalid`);
    parsed.group = group as 'bills' | 'apps' | 'commitments';
  }
  if (merchantPatterns !== undefined) parsed.merchantPatterns = merchantPatterns;
  if (coverAnyAmount !== undefined) parsed.coverAnyAmount = coverAnyAmount;
  if (shareOf !== undefined) parsed.shareOf = shareOf;
  if (paidBackCents !== undefined) {
    if (paidBackCents < 0) fail(`${path}.paid_back_cents must be >= 0`);
    parsed.paidBackCents = paidBackCents;
  }
  if (ended !== undefined) parsed.ended = ended;
  if (required) {
    if (!parsed.effectiveFrom) fail(`${path}.effective_from is required`);
    if (parsed.amount === undefined) fail(`${path}.amount_cents is required`);
    if (!parsed.category) fail(`${path}.category is required`);
    if (!parsed.label) fail(`${path}.label is required`);
  }
  return parsed;
}

export function parseCreateBillBody(value: unknown): ParsedBillWrite {
  return parseBillWrite(value, 'body', true);
}

export function parseBillVersionBody(value: unknown): ParsedBillWrite {
  const parsed = parseBillWrite(value, 'body', false);
  if (!parsed.effectiveFrom) fail('body.effective_from is required');
  return parsed;
}

export function parseCancelBillBody(value: unknown): { endsOn: string; cancelledOn?: string } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['ends_on', 'cancelled_on'], 'body');
  const parsed: { endsOn: string; cancelledOn?: string } = {
    endsOn: requiredString(obj, 'ends_on', 'body')
  };
  const cancelledOn = optionalString(obj, 'cancelled_on', 'body');
  if (cancelledOn !== undefined) parsed.cancelledOn = cancelledOn;
  return parsed;
}

export function parseEndBillBody(value: unknown): { endsOn?: string } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['ends_on'], 'body');
  const endsOn = optionalString(obj, 'ends_on', 'body');
  return endsOn === undefined ? {} : { endsOn };
}

export function parseUpdateBillFromMonthBody(value: unknown): {
  month: string;
  chargeCents?: number;
} {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['month', 'charge_cents', 'amount_cents'], 'body');
  const parsed: { month: string; chargeCents?: number } = {
    month: requiredString(obj, 'month', 'body')
  };
  const charge = optionalInt(obj, 'charge_cents', 'body') ?? optionalInt(obj, 'amount_cents', 'body');
  if (charge !== undefined) parsed.chargeCents = charge;
  return parsed;
}

export function parseAckBody(value: unknown): { month: string; billId: string; kind: 'missing' | 'fixed_changed' } {
  const obj = asObject(value, 'body');
  rejectUnknown(obj, ['month', 'bill_id', 'kind'], 'body');
  const kind = requiredString(obj, 'kind', 'body');
  if (kind !== 'missing' && kind !== 'fixed_changed') fail('body.kind is invalid');
  return {
    month: requiredString(obj, 'month', 'body'),
    billId: requiredString(obj, 'bill_id', 'body'),
    kind
  };
}
