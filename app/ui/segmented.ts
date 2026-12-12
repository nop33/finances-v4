import { prefersReducedMotion } from './sheet.js';

export type ThumbGeometry = { left: number; width: number };

export type ThumbPlan = {
  start: ThumbGeometry | null;
  end: ThumbGeometry;
  animate: boolean;
};

const thumbGeometry = new Map<string, ThumbGeometry>();
const bound = new WeakSet<HTMLElement>();
const pendingAnim = new WeakSet<HTMLElement>();
const pendingRemount = new WeakSet<HTMLElement>();
const rafs = new WeakMap<HTMLElement, number>();
const animTimeouts = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

let windowResizeBound = false;
let resizeObserver: ResizeObserver | null | undefined;

export function thumbStoreKey(group: { getAttribute(name: string): string | null }): string {
  return group.getAttribute('aria-label') ?? '';
}

export function measureSegment(btn: { offsetLeft: number; offsetWidth: number }): ThumbGeometry {
  return { left: btn.offsetLeft, width: btn.offsetWidth };
}

export function sameGeometry(a: ThumbGeometry, b: ThumbGeometry, epsilon = 1): boolean {
  return Math.abs(a.left - b.left) <= epsilon && Math.abs(a.width - b.width) <= epsilon;
}

export function rememberThumbGeometry(key: string, geo: ThumbGeometry): void {
  if (geo.width > 0) thumbGeometry.set(key, geo);
}

export function recallThumbGeometry(key: string): ThumbGeometry | undefined {
  return thumbGeometry.get(key);
}

export function resetThumbGeometry(): void {
  thumbGeometry.clear();
}

export function planThumbMove(
  measured: ThumbGeometry,
  previous: ThumbGeometry | undefined,
  opts: { snap?: boolean; remount?: boolean } = {}
): ThumbPlan | null {
  if (measured.width <= 0) return null;
  if (opts.snap || !previous || sameGeometry(previous, measured)) {
    return { start: null, end: measured, animate: false };
  }
  return {
    start: opts.remount ? previous : null,
    end: measured,
    animate: true
  };
}

function writeThumb(thumb: HTMLElement, geo: ThumbGeometry): void {
  thumb.style.transform = `translateX(${geo.left}px)`;
  thumb.style.width = `${geo.width}px`;
}

function freezeThumb(thumb: HTMLElement, geo: ThumbGeometry): void {
  thumb.style.transition = 'none';
  writeThumb(thumb, geo);
  void thumb.offsetWidth;
}

function clearAnim(group: HTMLElement): void {
  const id = rafs.get(group);
  if (id != null) cancelAnimationFrame(id);
  rafs.delete(group);
  const timeout = animTimeouts.get(group);
  if (timeout != null) clearTimeout(timeout);
  animTimeouts.delete(group);
  pendingAnim.delete(group);
}

function markAnimating(group: HTMLElement): void {
  pendingAnim.add(group);
  animTimeouts.set(
    group,
    setTimeout(() => {
      animTimeouts.delete(group);
      pendingAnim.delete(group);
    }, 280)
  );
}

function applyPlan(group: HTMLElement, thumb: HTMLElement, plan: ThumbPlan): void {
  clearAnim(group);
  group.classList.add('is-ready');
  if (!plan.animate) {
    freezeThumb(thumb, plan.end);
    return;
  }
  const play = (): void => {
    thumb.style.transition = '';
    writeThumb(thumb, plan.end);
    markAnimating(group);
  };
  if (plan.start) {
    pendingAnim.add(group);
    freezeThumb(thumb, plan.start);
    const id = requestAnimationFrame(() => {
      rafs.delete(group);
      play();
    });
    rafs.set(group, id);
    return;
  }
  play();
}

function ensureThumb(group: HTMLElement): { thumb: HTMLElement; created: boolean } {
  const existing = group.querySelector<HTMLElement>(':scope > .segmented-thumb');
  if (existing) return { thumb: existing, created: false };
  const thumb = document.createElement('span');
  thumb.className = 'segmented-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  group.prepend(thumb);
  return { thumb, created: true };
}

function seedThumb(group: HTMLElement, thumb: HTMLElement): boolean {
  const previous = recallThumbGeometry(thumbStoreKey(group));
  if (!previous) return false;
  freezeThumb(thumb, previous);
  group.classList.add('is-ready');
  return true;
}

function activeButton(group: HTMLElement): HTMLElement | null {
  return group.querySelector<HTMLElement>(':scope > .segmented-btn[aria-pressed="true"]');
}

function syncFromResize(group: HTMLElement): void {
  if (!group.isConnected) {
    getResizeObserver()?.unobserve(group);
    return;
  }
  if (pendingAnim.has(group)) return;
  if (pendingRemount.has(group)) {
    syncSegmented(group, { remount: true });
    return;
  }
  syncSegmented(group, { snap: true });
}

function getResizeObserver(): ResizeObserver | null {
  if (resizeObserver !== undefined) return resizeObserver;
  if (typeof ResizeObserver === 'undefined') {
    resizeObserver = null;
    return null;
  }
  resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const group = entry.target;
      if (group instanceof HTMLElement) syncFromResize(group);
    }
  });
  return resizeObserver;
}

function ensureWindowResize(): void {
  if (windowResizeBound || typeof window === 'undefined') return;
  windowResizeBound = true;
  window.addEventListener('resize', () => {
    for (const group of document.querySelectorAll<HTMLElement>('.segmented')) {
      if (pendingAnim.has(group) || pendingRemount.has(group)) continue;
      syncSegmented(group, { snap: true });
    }
  });
}

export function syncSegmented(group: HTMLElement, opts: { snap?: boolean; remount?: boolean } = {}): void {
  if (opts.snap && pendingAnim.has(group)) return;
  const btn = activeButton(group);
  if (!btn) return;
  const { thumb, created } = ensureThumb(group);
  const measured = measureSegment(btn);
  const key = thumbStoreKey(group);
  const previous = recallThumbGeometry(key);
  const remount = Boolean(opts.remount ?? (created || pendingRemount.has(group) || thumb.offsetWidth <= 0));
  const snap = Boolean(opts.snap) || prefersReducedMotion();
  const plan = planThumbMove(measured, previous, { snap, remount });
  if (!plan) return;
  pendingRemount.delete(group);
  rememberThumbGeometry(key, plan.end);
  applyPlan(group, thumb, plan);
}

export function bindSegmented(group: HTMLElement): void {
  const { thumb, created } = ensureThumb(group);
  if (!bound.has(group)) {
    bound.add(group);
    getResizeObserver()?.observe(group);
    ensureWindowResize();
  }
  if (created) {
    seedThumb(group, thumb);
    pendingRemount.add(group);
  }
  syncSegmented(group, { remount: created || pendingRemount.has(group) });
  if (pendingRemount.has(group) && typeof queueMicrotask === 'function') {
    queueMicrotask(() => {
      if (pendingRemount.has(group)) syncSegmented(group, { remount: true });
    });
  }
}

export function bindAllSegmented(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('.segmented').forEach(bindSegmented);
}
