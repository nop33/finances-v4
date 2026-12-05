export type CategoryPaint = {
  hue: number;
  bg: string;
  ink: string;
  bgDark: string;
  inkDark: string;
  bar: string;
};

/** Hue family centres: need blue, want orange, gifting purple, savings green. */
const TIER_HUE: Record<string, number> = {
  need: 212,
  want: 22,
  gifting: 304,
  savings: 148
};

const TIER_SPAN = 52;

export function hash32(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hsl(h: number, s: number, l: number): string {
  return `hsl(${Math.round(h)} ${s}% ${l}%)`;
}

export function categoryPaint(id: string, tier = 'want'): CategoryPaint {
  const hash = hash32(id);
  const base = TIER_HUE[tier] ?? TIER_HUE.want!;
  const t = (hash % 1000) / 1000;
  const hue = (base + t * TIER_SPAN - TIER_SPAN / 2 + 360) % 360;
  const satShift = hash % 8;
  return {
    hue,
    bg: hsl(hue, 58 + satShift, 90),
    ink: hsl(hue, 62, 26),
    bgDark: hsl(hue, 36 + (satShift % 5), 22),
    inkDark: hsl(hue, 58, 88),
    bar: hsl(hue, 58, 46)
  };
}

export function applyCategoryPaint(el: HTMLElement, paint: CategoryPaint | null): void {
  if (!paint) {
    el.style.removeProperty('--cat-bg');
    el.style.removeProperty('--cat-ink');
    el.style.removeProperty('--cat-bg-dark');
    el.style.removeProperty('--cat-ink-dark');
    el.style.removeProperty('--cat-bar');
    return;
  }
  el.style.setProperty('--cat-bg', paint.bg);
  el.style.setProperty('--cat-ink', paint.ink);
  el.style.setProperty('--cat-bg-dark', paint.bgDark);
  el.style.setProperty('--cat-ink-dark', paint.inkDark);
  el.style.setProperty('--cat-bar', paint.bar);
}
