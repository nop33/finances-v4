export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function isoDateFromParts(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function parseIsoDate(value: string): string | null {
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return isoDateFromParts(Number(m[1]), Number(m[2]), Number(m[3]));
}

export function parseDmyDate(value: string, separator: '-' | '.'): string | null {
  const parts = value.trim().split(separator);
  if (parts.length !== 3) return null;
  if (!parts.every((p) => /^\d+$/.test(p))) return null;
  const day = Number(parts[0]);
  const month = Number(parts[1]);
  const year = Number(parts[2]);
  return isoDateFromParts(year, month, day);
}

export function parseCurrency(value: string): string | null {
  const c = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : null;
}

export function parseCents(value: string | number): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Math.round(value * 100);
  }
  const t = value.trim().replace(/'/g, '').replace(/ /g, '');
  if (t === '') return null;
  const m = t.match(/^([+-])?(\d+)(?:\.(\d+))?$/);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const whole = Number(m[2]);
  const fracRaw = m[3] ?? '';
  if (fracRaw.length <= 2) {
    return sign * (whole * 100 + Number(fracRaw.padEnd(2, '0')));
  }
  const scaled = Number(`${m[1] ?? ''}${m[2]}.${fracRaw}`);
  if (!Number.isFinite(scaled)) return null;
  return Math.round(scaled * 100);
}
