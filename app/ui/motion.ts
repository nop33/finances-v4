export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export type SwipeBind = {
  card: HTMLElement;
  handle: HTMLElement;
  onAccept: () => void;
  onSkip: () => void;
};

const THRESHOLD = 96;
const VELOCITY = 0.72;

export function bindSwipe(opts: SwipeBind): () => void {
  const { card, handle } = opts;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastT = 0;
  let vx = 0;
  let dragging = false;
  let pointerId: number | null = null;
  let raf = 0;
  let x = 0;

  const reduced = prefersReducedMotion();

  function paint(nextX: number, snapping = false): void {
    x = nextX;
    const rot = reduced ? 0 : nextX / 18;
    card.style.transform = `translate3d(${nextX}px, 0, 0) rotate(${rot}deg)`;
    const t = Math.min(1, Math.abs(nextX) / 160);
    card.style.setProperty('--swipe-t', String(t));
    card.classList.toggle('hint-right', nextX > 24);
    card.classList.toggle('hint-left', nextX < -24);
    card.classList.toggle('swiping', !snapping && dragging);
  }

  function resetPaint(): void {
    card.style.transform = '';
    card.style.removeProperty('--swipe-t');
    card.classList.remove('hint-right', 'hint-left', 'swiping');
    x = 0;
  }

  function springTo(from: number, vel: number, target: number, done?: () => void): void {
    let pos = from;
    let v = vel;
    const stiffness = 0.22;
    const damping = 0.76;
    const step = (): void => {
      const ax = (target - pos) * stiffness;
      v = (v + ax) * damping;
      pos += v;
      if (Math.abs(v) < 0.18 && Math.abs(pos - target) < 0.6) {
        if (target === 0) resetPaint();
        else paint(target, true);
        done?.();
        return;
      }
      paint(pos, true);
      raf = requestAnimationFrame(step);
    };
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(step);
  }

  function fly(dir: 1 | -1, vel: number, done: () => void): void {
    const dest = dir * (window.innerWidth + 120);
    if (reduced) {
      card.style.opacity = '0';
      resetPaint();
      done();
      return;
    }
    springTo(x, vel + dir * 18, dest, () => {
      card.style.opacity = '0';
      done();
    });
  }

  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    lastX = e.clientX;
    lastT = e.timeStamp;
    vx = 0;
    dragging = false;
    handle.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent): void {
    if (pointerId !== e.pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const dt = Math.max(1, e.timeStamp - lastT);
    vx = (e.clientX - lastX) / dt;
    lastX = e.clientX;
    lastT = e.timeStamp;
    if (!dragging) {
      if (Math.abs(dx) < 10) return;
      if (Math.abs(dx) < Math.abs(dy)) {
        pointerId = null;
        return;
      }
      dragging = true;
      card.classList.add('swiping');
    }
    e.preventDefault();
    paint(dx);
  }

  function onPointerUp(e: PointerEvent): void {
    if (pointerId !== e.pointerId) return;
    pointerId = null;
    if (!dragging) {
      resetPaint();
      return;
    }
    dragging = false;
    const dx = e.clientX - startX;
    if (dx > THRESHOLD || vx > VELOCITY) {
      fly(1, vx * 16, () => opts.onAccept());
      return;
    }
    if (dx < -THRESHOLD || vx < -VELOCITY) {
      fly(-1, vx * 16, () => opts.onSkip());
      return;
    }
    springTo(x, vx * 16, 0);
  }

  handle.addEventListener('pointerdown', onPointerDown);
  handle.addEventListener('pointermove', onPointerMove);
  handle.addEventListener('pointerup', onPointerUp);
  handle.addEventListener('pointercancel', onPointerUp);

  return () => {
    cancelAnimationFrame(raf);
    handle.removeEventListener('pointerdown', onPointerDown);
    handle.removeEventListener('pointermove', onPointerMove);
    handle.removeEventListener('pointerup', onPointerUp);
    handle.removeEventListener('pointercancel', onPointerUp);
    resetPaint();
  };
}

export function flyOff(card: HTMLElement, dir: 1 | -1): Promise<void> {
  return new Promise((resolve) => {
    if (prefersReducedMotion()) {
      card.style.opacity = '0';
      resolve();
      return;
    }
    card.classList.add('swiping');
    card.style.transition = 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms ease';
    card.style.transform = `translate3d(${dir * (window.innerWidth + 80)}px, 0, 0) rotate(${dir * 18}deg)`;
    card.style.opacity = '0';
    window.setTimeout(resolve, 320);
  });
}
