export type CategoryPaint = {
  bg: string;
  ink: string;
  bar: string;
};

/** One saturated colour per top-level group. Leaves inherit the group. */
export const GROUP_COLORS: Record<string, string> = {
  'Admin/bank-fees': '#A16207',
  Backups: '#06B6D4',
  Education: '#4F46E5',
  Exclude: '#0F766E',
  Food: '#FF7A2F',
  'Gifts/Donations': '#84CC16',
  Health: '#22C55E',
  Hobbies: '#EF4444',
  Home: '#14B8A6',
  Income: '#15803D',
  Pension: '#D97706',
  Recreation: '#F5C518',
  'Security/Safety': '#475569',
  Shopping: '#F0449A',
  Telecommunication: '#3B82F6',
  Transport: '#7B5CF0',
  Traveling: '#2AA7F5',
  'Wellness/Beauty': '#FB7185',
  Work: '#C026D3'
};

export const UNKNOWN_GROUP_COLOR = '#6B7280';

/** Leaf colours that should not inherit the group (non-spending buckets). */
export const CATEGORY_COLORS: Record<string, string> = {
  'Exclude/Self-transfer': '#2563EB',
  'Exclude/Ignore': '#64748B'
};

/** Same parent walk as the icon resolver: last `/` segment's parent, then up. */
export function categoryGroup(id: string): string {
  let key = id;
  while (true) {
    if (Object.hasOwn(GROUP_COLORS, key)) return key;
    const slash = key.lastIndexOf('/');
    if (slash <= 0) return id;
    key = key.slice(0, slash);
  }
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const n = Number.parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h: h * 360, s, l };
}

function hsl(h: number, s: number, l: number): string {
  return `hsl(${Math.round(h)} ${Math.round(s)}% ${Math.round(l)}%)`;
}

function paintFromHex(hex: string): CategoryPaint {
  const rgb = hexToRgb(hex);
  const { h, s } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const sat = s * 100;
  return {
    bg: hsl(h, Math.min(Math.max(sat, 28), 72), 93),
    ink: hsl(h, Math.min(Math.max(sat, 45), 78), 24),
    bar: hex
  };
}

export function categoryPaint(id: string): CategoryPaint {
  const hex = CATEGORY_COLORS[id] ?? GROUP_COLORS[categoryGroup(id)] ?? UNKNOWN_GROUP_COLOR;
  return paintFromHex(hex);
}

export function applyCategoryPaint(el: HTMLElement, paint: CategoryPaint | null): void {
  if (!paint) {
    el.style.removeProperty('--cat-bg');
    el.style.removeProperty('--cat-ink');
    el.style.removeProperty('--cat-bar');
    return;
  }
  el.style.setProperty('--cat-bg', paint.bg);
  el.style.setProperty('--cat-ink', paint.ink);
  el.style.setProperty('--cat-bar', paint.bar);
}
