const MINUS = '\u2212';

function requireCents(cents: number): void {
  if (!Number.isSafeInteger(cents)) throw new Error(`invalid cents: ${cents}`);
}

function absMajor(cents: number): string {
  const abs = Math.abs(cents);
  return `${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Accounting/total display. Positive spending has no sign; negatives keep ASCII minus. */
export function formatMoney(cents: number, currency: string): string {
  requireCents(cents);
  if (!currency) throw new Error('invalid currency');
  const sign = cents < 0 ? '-' : '';
  return `${sign}${currency} ${absMajor(cents)}`;
}

export function formatChf(cents: number): string {
  return formatMoney(cents, 'CHF');
}

export function formatAmountNumber(cents: number): string {
  requireCents(cents);
  const sign = cents < 0 ? '-' : '';
  return `${sign}${absMajor(cents)}`;
}

/** Transaction display sign: spend is U+2212 minus, received is plus. */
export function displaySign(cents: number): string {
  if (cents > 0) return MINUS;
  if (cents < 0) return '+';
  return '';
}

export function isReceived(cents: number): boolean {
  return cents < 0;
}

export function formatSignedMoney(cents: number, currency: string): string {
  requireCents(cents);
  if (!currency) throw new Error('invalid currency');
  return `${displaySign(cents)}${currency} ${absMajor(cents)}`;
}

export function formatSignedChf(cents: number): string {
  return formatSignedMoney(cents, 'CHF');
}

export function formatSignedAmountNumber(cents: number): string {
  requireCents(cents);
  return `${displaySign(cents)}${absMajor(cents)}`;
}

export function parseChfToCents(raw: string): number {
  const s = raw.trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(s)) throw new Error(`invalid amount: ${raw}`);
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const dot = body.indexOf('.');
  const whole = dot === -1 ? body : body.slice(0, dot);
  const frac = (dot === -1 ? '' : body.slice(dot + 1)).padEnd(2, '0').slice(0, 2);
  const n = Number(whole) * 100 + Number(frac);
  if (!Number.isSafeInteger(n)) throw new Error(`invalid amount: ${raw}`);
  return neg ? -n : n;
}
