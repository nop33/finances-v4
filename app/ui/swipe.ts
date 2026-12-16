import { haptic } from './haptic.js';

/** Horizontal row reveal: negative X slides the card left over actions. */
export const REVEAL_LOCK_PX = 10;
export const REVEAL_SNAP_RATIO = 0.4;
/** px/ms. Matches the sheet flick feel. */
export const REVEAL_FLICK_VX = 0.45;

export type DragAxis = 'x' | 'y' | null;

export type DragState = {
  startX: number;
  startY: number;
  origin: number;
  axis: DragAxis;
  x: number;
  lastX: number;
  lastT: number;
  vx: number;
};

export function pointerAxis(dx: number, dy: number, lockPx = REVEAL_LOCK_PX): DragAxis {
  if (Math.abs(dx) < lockPx && Math.abs(dy) < lockPx) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
}

export function clampRevealX(x: number, actionWidth: number): number {
  if (!(actionWidth > 0)) return 0;
  return Math.min(0, Math.max(-actionWidth, x));
}

/** Snap from a settled offset with no velocity (tests / mouse without a flick). */
export function snapRevealX(x: number, actionWidth: number, ratio = REVEAL_SNAP_RATIO): number {
  return decideRevealSnap(x, actionWidth, 0, ratio);
}

/** Open if past ~40% of the action width, or flicked left; flick right always closes. */
export function decideRevealSnap(
  x: number,
  actionWidth: number,
  vx: number,
  ratio = REVEAL_SNAP_RATIO
): number {
  const width = Math.max(actionWidth, 0);
  if (width === 0) return 0;
  if (vx <= -REVEAL_FLICK_VX) return -width;
  if (vx >= REVEAL_FLICK_VX) return 0;
  return Math.abs(x) >= width * ratio ? -width : 0;
}

export function startDrag(x: number, y: number, origin: number, time: number): DragState {
  return { startX: x, startY: y, origin, axis: null, x: origin, lastX: x, lastT: time, vx: 0 };
}

export function moveDrag(state: DragState, x: number, y: number, time: number, width: number): DragState {
  const dx = x - state.startX;
  const dy = y - state.startY;
  const axis = state.axis ?? pointerAxis(dx, dy);
  if (axis !== 'x') {
    return { ...state, axis, lastX: x, lastT: time };
  }
  const dt = Math.max(time - state.lastT, 1);
  return {
    ...state,
    axis,
    x: clampRevealX(state.origin + dx, width),
    lastX: x,
    lastT: time,
    vx: (x - state.lastX) / dt
  };
}

export function endDragSnap(state: DragState, width: number): number {
  if (state.axis !== 'x') return state.origin;
  return decideRevealSnap(state.x, width, state.vx);
}

const offsets = new WeakMap<HTMLElement, number>();
let openWrap: HTMLElement | null = null;
let dismissBound = false;
let dragging = false;

function frontOf(wrap: HTMLElement): HTMLElement | null {
  return wrap.querySelector(':scope > .row');
}

function actionsOf(wrap: HTMLElement): HTMLElement | null {
  return wrap.querySelector(':scope > .row-actions');
}

function actionWidthOf(wrap: HTMLElement): number {
  return actionsOf(wrap)?.getBoundingClientRect().width ?? 0;
}

export function revealOffset(wrap: HTMLElement): number {
  return offsets.get(wrap) ?? 0;
}

export function closeOpenReveal(): void {
  if (!openWrap) return;
  applyReveal(openWrap, 0);
}

function applyReveal(wrap: HTMLElement, x: number): void {
  const front = frontOf(wrap);
  if (!front) return;
  offsets.set(wrap, x);
  front.style.transform = x === 0 ? '' : `translate3d(${x}px,0,0)`;
  wrap.classList.toggle('is-open', x !== 0);
  const actions = actionsOf(wrap);
  if (actions) {
    actions.toggleAttribute('aria-hidden', x === 0);
    for (const btn of actions.querySelectorAll('button')) {
      if (x === 0) btn.setAttribute('tabindex', '-1');
      else btn.removeAttribute('tabindex');
    }
  }
  if (x !== 0) {
    if (openWrap && openWrap !== wrap) applyReveal(openWrap, 0);
    openWrap = wrap;
  } else if (openWrap === wrap) {
    openWrap = null;
  }
}

function setDragging(wrap: HTMLElement, on: boolean): void {
  dragging = on;
  wrap.classList.toggle('is-dragging', on);
  const front = frontOf(wrap);
  if (front) {
    front.style.transition = on ? 'none' : '';
    front.style.willChange = on ? 'transform' : '';
  }
}

function bindDismiss(): void {
  if (dismissBound) return;
  dismissBound = true;
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!openWrap || dragging) return;
      const target = event.target;
      if (target instanceof Node && openWrap.contains(target)) return;
      haptic();
      closeOpenReveal();
    },
    true
  );
  document.querySelector('.main')?.addEventListener(
    'scroll',
    () => {
      if (dragging) return;
      closeOpenReveal();
    },
    { passive: true }
  );
}

export type RowTapIntent = 'picker' | 'detail' | 'none';

type ClosestTarget = { closest(selector: string): unknown };

/** Map a click inside a review row to picker / detail / ignore. */
export function rowTapIntent(target: ClosestTarget | null): RowTapIntent {
  if (!target) return 'none';
  if (target.closest('.part-chip, .row-action')) return 'none';
  if (target.closest('.row-avatar[data-open-picker], .row-cat')) return 'picker';
  if (target.closest('.row-main')) return 'detail';
  return 'none';
}

export function bindRowReveal(wrap: HTMLElement, opts: { onTap: () => void; onSplit: () => void }): void {
  bindDismiss();
  const front = frontOf(wrap);
  const main = wrap.querySelector<HTMLElement>('.row-main');
  const splitBtn = wrap.querySelector<HTMLButtonElement>('.row-action-split');
  if (!front || !main || !splitBtn) return;

  splitBtn.tabIndex = -1;
  splitBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    closeOpenReveal();
    opts.onSplit();
  });

  let drag: DragState | null = null;
  let touchId: number | null = null;
  let pointerId: number | null = null;
  let ignoreClicksUntil = 0;

  const width = (): number => actionWidthOf(wrap);

  const move = (x: number, y: number, time: number, event: Event): void => {
    if (!drag) return;
    const next = moveDrag(drag, x, y, time, width());
    if (drag.axis === null && next.axis === 'x') {
      setDragging(wrap, true);
      if (openWrap && openWrap !== wrap) applyReveal(openWrap, 0);
    }
    drag = next;
    if (drag.axis !== 'x') return;
    if (event.cancelable) event.preventDefault();
    applyReveal(wrap, drag.x);
  };

  const finish = (): void => {
    if (!drag) return;
    const origin = drag.origin;
    const snapped = endDragSnap(drag, width());
    const wasX = drag.axis === 'x';
    drag = null;
    touchId = null;
    if (pointerId !== null && wrap.hasPointerCapture(pointerId)) wrap.releasePointerCapture(pointerId);
    pointerId = null;
    setDragging(wrap, false);
    if (!wasX) return;
    ignoreClicksUntil = performance.now() + 500;
    applyReveal(wrap, snapped);
    if (snapped !== origin) haptic();
  };

  wrap.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length !== 1) {
        finish();
        return;
      }
      if ((event.target as HTMLElement | null)?.closest('.row-actions')) return;
      const touch = event.touches[0]!;
      touchId = touch.identifier;
      pointerId = null;
      drag = startDrag(touch.clientX, touch.clientY, revealOffset(wrap), event.timeStamp);
    },
    { passive: true }
  );

  wrap.addEventListener(
    'touchmove',
    (event) => {
      if (touchId === null || !drag) return;
      const touch = [...event.changedTouches].find((item) => item.identifier === touchId);
      if (!touch) return;
      move(touch.clientX, touch.clientY, event.timeStamp, event);
    },
    { passive: false }
  );

  const touchEnd = (event: TouchEvent): void => {
    if (touchId === null) return;
    if (![...event.changedTouches].some((item) => item.identifier === touchId)) return;
    if (drag?.axis === 'x' && event.cancelable) event.preventDefault();
    finish();
  };
  wrap.addEventListener('touchend', touchEnd);
  wrap.addEventListener('touchcancel', touchEnd);

  wrap.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest('.row-actions')) return;
    pointerId = event.pointerId;
    touchId = null;
    drag = startDrag(event.clientX, event.clientY, revealOffset(wrap), event.timeStamp);
  });

  wrap.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType !== 'mouse' || pointerId !== event.pointerId || !drag) return;
      const locked = drag.axis === 'x';
      move(event.clientX, event.clientY, event.timeStamp, event);
      if (!locked && drag?.axis === 'x') wrap.setPointerCapture(event.pointerId);
    },
    { passive: false }
  );

  const pointerEnd = (event: PointerEvent): void => {
    if (event.pointerType !== 'mouse' || pointerId !== event.pointerId) return;
    finish();
  };
  wrap.addEventListener('pointerup', pointerEnd);
  wrap.addEventListener('pointercancel', pointerEnd);

  wrap.addEventListener(
    'click',
    (event) => {
      if (performance.now() >= ignoreClicksUntil) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true
  );

  main.addEventListener('click', (event) => {
    if (revealOffset(wrap) !== 0) {
      applyReveal(wrap, 0);
      haptic();
      return;
    }
    const intent = rowTapIntent(event.target instanceof Element ? event.target : null);
    if (intent !== 'detail') return;
    opts.onTap();
  });
}
