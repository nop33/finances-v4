import type { Brand } from './brand.js';

export type Cents = Brand<number, 'Cents'>;

export function cents(n: number): Cents {
  if (!Number.isSafeInteger(n)) throw new Error(`invalid cents: ${n}`);
  return (n === 0 ? 0 : n) as Cents;
}

export function add(a: Cents, b: Cents): Cents {
  return cents(a + b);
}

export function subtract(a: Cents, b: Cents): Cents {
  return cents(a - b);
}

export function negate(a: Cents): Cents {
  return cents(-a);
}

export function compare(a: Cents, b: Cents): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const MAJOR = /^-?\d+(?:\.\d+)?$/;

export function fromMajor(value: string | number): Cents {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`invalid major amount: ${value}`);
    return fromMajorString(String(value));
  }
  return fromMajorString(value);
}

function fromMajorString(s: string): Cents {
  if (!MAJOR.test(s)) throw new Error(`invalid major amount: ${s}`);
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const dot = body.indexOf('.');
  const whole = dot === -1 ? body : body.slice(0, dot);
  const frac = dot === -1 ? '' : body.slice(dot + 1);
  if (frac.slice(2).split('').some((ch) => ch !== '0')) {
    throw new Error(`not exact cents: ${s}`);
  }
  const frac2 = frac.padEnd(2, '0').slice(0, 2);
  const n = Number(whole + frac2);
  if (!Number.isSafeInteger(n)) throw new Error(`invalid major amount: ${s}`);
  return cents(neg ? -n : n);
}

export const EVEN_SHARE_MIN = 2;
export const EVEN_SHARE_MAX = 20;

/** Equal shares in cents; leftover cents all go to the first part (my share). */
export function evenShareCents(total: Cents, people: number): Cents[] {
  if (!Number.isSafeInteger(people) || people < EVEN_SHARE_MIN || people > EVEN_SHARE_MAX) {
    throw new Error(`invalid people: ${people}`);
  }
  const share = Math.trunc(total / people);
  const leftover = total - share * people;
  return Array.from({ length: people }, (_, i) => cents(share + (i === 0 ? leftover : 0)));
}

export function splitCents(total: Cents, weights: readonly number[]): Cents[] {
  if (weights.some((w) => !Number.isFinite(w))) throw new Error('invalid weights');
  if (weights.length === 0) {
    if (total !== 0) throw new Error('cannot split into 0 parts');
    return [];
  }
  const sumW = weights.reduce((s, w) => s + w, 0);
  if (!Number.isFinite(sumW)) throw new Error('invalid weights');
  if (sumW === 0) {
    if (total !== 0) throw new Error('cannot split with zero weight');
    return weights.map(() => cents(0));
  }

  const items = weights.map((w, index) => {
    const exact = (total * w) / sumW;
    const base = Math.trunc(exact);
    return { index, base, remainder: exact - base };
  });
  let leftover = total - items.reduce((s, it) => s + it.base, 0);
  if (leftover !== 0) {
    const byRemainder =
      leftover >= 0
        ? [...items].sort((a, b) => b.remainder - a.remainder || a.index - b.index)
        : [...items].sort((a, b) => a.remainder - b.remainder || a.index - b.index);
    const step = leftover > 0 ? 1 : -1;
    for (let i = 0; leftover !== 0; i++) {
      byRemainder[i % byRemainder.length]!.base += step;
      leftover -= step;
    }
  }
  return items.map((it) => cents(it.base));
}
