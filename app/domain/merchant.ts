import { merchantKey, type MerchantKey, type TxId } from './ids.js';
import type { Verdict } from './types.js';

const PROCESSOR_PREFIXES = [
  'sumup\\*',
  'zettle\\*',
  'paypal\\s*\\*',
  'sq\\s*\\*',
  'square\\*',
  'stripe\\*',
  'twint\\*'
];

const CARD_NOISE = [/\d{4,}/g, /\*{4,}/g, /card\s*\d+/gi, /\bcard\b/gi];

const CITY_SUFFIXES = [
  /\s+zurich$/i,
  /\s+zürich$/i,
  /\s+zuerich$/i,
  /\s+zh$/i,
  /\s+switzerland$/i,
  /\s+ch$/i,
  /\s+geneva$/i,
  /\s+bern$/i,
  /\s+basel$/i
];

function stripBranchNoise(normalized: string): string {
  let stripped = false;
  let text = normalized.replace(/\bfiliale\.?\s+\d+\b/g, () => {
    stripped = true;
    return ' ';
  });
  text = text.replace(/\bfil\.?\s+\d+\b/g, () => {
    stripped = true;
    return ' ';
  });
  text = text.replace(/-\d{4}\b/g, () => {
    stripped = true;
    return ' ';
  });

  const kept: string[] = [];
  for (const token of text.split(/\s+/).filter(Boolean)) {
    if (stripped && kept.length > 0) continue;
    if (/^\d+$/.test(token)) {
      stripped = true;
      continue;
    }
    if (kept.length > 0 && /^[a-z]$/.test(token)) {
      stripped = true;
      continue;
    }
    kept.push(token);
  }
  return kept.join(' ');
}

export function normalizeMerchant(merchant: string): string {
  let normalized = merchant.toLowerCase().replace(/[\u0000-\u001F\u007F]/g, ' ').trim();

  for (const prefix of PROCESSOR_PREFIXES) {
    normalized = normalized.replace(new RegExp(`^${prefix}\\s*`, 'i'), '');
  }

  normalized = stripBranchNoise(normalized);

  for (const pattern of CARD_NOISE) {
    normalized = normalized.replace(pattern, ' ');
  }

  for (const pattern of CITY_SUFFIXES) {
    normalized = normalized.replace(pattern, '');
  }

  normalized = normalized.replace(/\s+/g, ' ').trim();
  normalized = normalized.replace(/\s+\d{1,2}[./]\d{1,2}(?:[./]\d{0,4})?\.?$/, '');
  normalized = normalized.replace(/\s+/g, ' ').trim();

  return normalized || merchant.toLowerCase().trim() || 'unknown';
}

export function merchantKeyFromRaw(raw: string): MerchantKey {
  return merchantKey(normalizeMerchant(raw));
}

export type MerchantMemory = {
  merchantKey: MerchantKey;
  verdict: Verdict;
  uses: number;
  decidedAt: string;
};

export type MemoryInput = {
  merchantRaw: string;
  verdict: Verdict;
  rememberMerchant: boolean;
  decidedAt: string;
  txId: TxId;
};

export function sameLesson(a: Verdict, b: Verdict): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'category' && b.type === 'category') return a.category === b.category;
  if (a.type === 'exclude' && b.type === 'exclude') return a.reason === b.reason;
  if (a.type === 'split' && b.type === 'split') {
    return JSON.stringify(a.parts) === JSON.stringify(b.parts);
  }
  return false;
}

export function projectMerchantMemory(inputs: readonly MemoryInput[]): MerchantMemory[] {
  const groups = new Map<string, MemoryInput[]>();
  for (const item of inputs) {
    if (!item.rememberMerchant) continue;
    const key = normalizeMerchant(item.merchantRaw);
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }

  const out: MerchantMemory[] = [];
  for (const [key, items] of groups) {
    const latest = [...items].sort(compareMemoryInput)[0]!;
    const uses = items.filter((item) => sameLesson(item.verdict, latest.verdict)).length;
    out.push({
      merchantKey: merchantKey(key),
      verdict: latest.verdict,
      uses,
      decidedAt: latest.decidedAt
    });
  }
  out.sort((a, b) => (a.merchantKey < b.merchantKey ? -1 : a.merchantKey > b.merchantKey ? 1 : 0));
  return out;
}

function compareMemoryInput(a: MemoryInput, b: MemoryInput): number {
  if (a.decidedAt !== b.decidedAt) return a.decidedAt < b.decidedAt ? 1 : -1;
  if (a.txId !== b.txId) return a.txId < b.txId ? 1 : -1;
  return 0;
}
