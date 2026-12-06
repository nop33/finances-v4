/** Horizontal row reveal: negative X slides the card left over actions. */
export const REVEAL_LOCK_PX = 8;
export const REVEAL_SNAP_RATIO = 0.4;

export function pointerAxis(dx: number, dy: number, lockPx = REVEAL_LOCK_PX): 'x' | 'y' | null {
  if (Math.abs(dx) < lockPx && Math.abs(dy) < lockPx) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
}

export function clampRevealX(x: number, actionWidth: number): number {
  if (!(actionWidth > 0)) return 0;
  return Math.min(0, Math.max(-actionWidth, x));
}

export function snapRevealX(x: number, actionWidth: number, ratio = REVEAL_SNAP_RATIO): number {
  const width = Math.max(actionWidth, 0);
  if (width === 0) return 0;
  return Math.abs(x) >= width * ratio ? -width : 0;
}

const offsets = new WeakMap<HTMLElement, number>();
let openWrap: HTMLElement | null = null;
let dismissBound = false;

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

function bindDismiss(): void {
  if (dismissBound) return;
  dismissBound = true;
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!openWrap) return;
      const target = event.target;
      if (target instanceof Node && openWrap.contains(target)) return;
      closeOpenReveal();
    },
    true
  );
  document.querySelector('.main')?.addEventListener('scroll', () => closeOpenReveal(), { passive: true });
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

  let drag: {
    id: number;
    startX: number;
    startY: number;
    origin: number;
    axis: 'x' | 'y' | null;
    x: number;
  } | null = null;
  let ignoreClick = false;

  wrap.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest('.row-actions')) return;
    drag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: revealOffset(wrap),
      axis: null,
      x: revealOffset(wrap)
    };
  });

  wrap.addEventListener(
    'pointermove',
    (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (drag.axis === null) {
        drag.axis = pointerAxis(dx, dy);
        if (drag.axis !== 'x') return;
        wrap.setPointerCapture(event.pointerId);
        wrap.classList.add('is-dragging');
        if (openWrap && openWrap !== wrap) applyReveal(openWrap, 0);
      }
      if (drag.axis !== 'x') return;
      event.preventDefault();
      drag.x = clampRevealX(drag.origin + dx, actionWidthOf(wrap));
      applyReveal(wrap, drag.x);
    },
    { passive: false }
  );

  const endDrag = (event: PointerEvent): void => {
    if (!drag || event.pointerId !== drag.id) return;
    const { axis, x, startX } = drag;
    drag = null;
    wrap.classList.remove('is-dragging');
    if (wrap.hasPointerCapture(event.pointerId)) wrap.releasePointerCapture(event.pointerId);
    if (axis !== 'x') return;
    ignoreClick = Math.abs(event.clientX - startX) >= REVEAL_LOCK_PX;
    applyReveal(wrap, snapRevealX(x, actionWidthOf(wrap)));
  };

  wrap.addEventListener('pointerup', endDrag);
  wrap.addEventListener('pointercancel', endDrag);
  wrap.addEventListener('lostpointercapture', endDrag);

  wrap.addEventListener(
    'click',
    (event) => {
      if (!ignoreClick) return;
      ignoreClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true
  );

  main.addEventListener('click', () => {
    if (revealOffset(wrap) !== 0) {
      applyReveal(wrap, 0);
      return;
    }
    opts.onTap();
  });
}
