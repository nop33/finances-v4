export function formatMoney(cents: number, currency: string): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`invalid cents: ${cents}`);
  if (!currency) throw new Error('invalid currency');
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.trunc(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${currency} ${whole}.${frac}`;
}

export function formatChf(cents: number): string {
  return formatMoney(cents, 'CHF');
}

export function formatAmountNumber(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`invalid cents: ${cents}`);
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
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
