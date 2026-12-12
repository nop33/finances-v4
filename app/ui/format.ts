const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function localIsoDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatBookedOn(iso: string): string {
  const parts = iso.split('-').map(Number);
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  if (!y || !m || !d) return iso;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(date.getTime())) return iso;
  return `${WEEKDAYS[date.getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
}

export function formatDayHeading(iso: string): string {
  const parts = iso.split('-').map(Number);
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  if (!y || !m || !d) return iso;
  return `${d} ${MONTHS[m - 1] ?? iso} ${y}`;
}

export function shortGitSha(sha: string): string {
  const trimmed = sha.trim();
  if (/^[0-9a-f]{7,}$/i.test(trimmed)) return trimmed.slice(0, 7).toLowerCase();
  return trimmed || 'dev';
}

function formatBuildDate(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'dev') return '';
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Zurich',
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const month = MONTHS[Number(pick('month')) - 1]?.toLowerCase();
  if (!month) return '';
  const hh = pick('hour').padStart(2, '0');
  const mm = pick('minute').padStart(2, '0');
  return `${Number(pick('day'))} ${month} ${pick('year')} ${hh}:${mm}`;
}

export function formatBuildStamp(gitSha: string, buildDate: string): string {
  const sha = shortGitSha(gitSha);
  const when = formatBuildDate(buildDate);
  return when ? `build ${sha} · ${when}` : `build ${sha}`;
}

export function merchantInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter((part) => part.length > 0);
  if (parts.length === 0) return '?';
  if (parts.length === 1) {
    const word = parts[0]!;
    return word.slice(0, Math.min(2, word.length)).toUpperCase();
  }
  return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
}

export function avatarTone(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return hash % 8;
}

export function formatConfidence(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return 'No guess';
  return `${Math.round(value * 100)}% sure`;
}

export function formatConfidenceShort(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  return `${Math.round(value * 100)}%`;
}

export function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '';
  if (rate >= 100) return rate.toFixed(1);
  if (rate >= 10) return rate.toFixed(2);
  return rate.toFixed(3);
}

export function sourceLabel(source: string): string {
  if (!source) return source;
  if (source === 'fixed') return 'Bill';
  return source.charAt(0).toUpperCase() + source.slice(1);
}

const WARN_FLAGS = new Set([
  'fx_missing',
  'fixed_changed',
  'near_duplicate',
  'unusual_amount',
  'payback_overdue'
]);

export function isWarnFlag(flag: string): boolean {
  return WARN_FLAGS.has(flag);
}

const FLAG_LABELS: Record<string, string> = {
  new_merchant: 'New merchant',
  pending: 'Pending',
  fx_missing: 'FX missing',
  near_duplicate: 'Near duplicate',
  unusual_amount: 'Unusual amount',
  fixed_changed: 'Fixed changed',
  payback_overdue: 'Payback overdue',
  paid_back: 'Paid back',
  waiting_for_payback: 'Waiting for payback',
  splitwise: 'Splitwise'
};

export function flagLabel(flag: string): string {
  const known = FLAG_LABELS[flag];
  if (known) return known;
  const text = flag.replaceAll('_', ' ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}
