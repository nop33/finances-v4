import { haptic } from './haptic.js';

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function isDismissing(dialog: HTMLDialogElement): boolean {
  return dialog.classList.contains('sheet-closing');
}

function scrolledToTop(target: EventTarget | null, dialog: HTMLDialogElement): boolean {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    const scrolls = (overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
    if (scrolls && el.scrollTop > 0) return false;
    if (el === dialog) break;
  }
  return true;
}

const DISMISSAL = 'sheet-dismissal';

export function dismissSheet(dialog: HTMLDialogElement, from = 0, pulse = true): void {
  if (!dialog.open || isDismissing(dialog)) return;
  if (pulse) haptic();
  if (prefersReducedMotion()) {
    dialog.close();
    return;
  }
  dialog.classList.add('sheet-closing');
  const styles = getComputedStyle(dialog);
  const duration = Number.parseFloat(styles.getPropertyValue('--sheet-duration-close')) || 150;
  const easing = styles.getPropertyValue('--sheet-ease').trim() || 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  const slide = dialog.animate([{ translate: `0 ${from}px` }, { translate: '0 100%' }], {
    id: DISMISSAL,
    duration,
    easing,
    fill: 'forwards'
  });
  slide.finished.then(
    () => dialog.close(),
    () => dialog.close()
  );
}

export function openSheet(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  haptic();
  dialog.showModal();
}

/** Native <dialog> bottom sheet: pull down to close, grabber tap, backdrop tap, Esc. */
export function pullDownToClose(dialog: HTMLDialogElement): void {
  const slop = 4;
  let pull: {
    id: number;
    startX: number;
    startY: number;
    pulling: boolean | null;
    distance: number;
    y: number;
    time: number;
    speed: number;
  } | null = null;

  const closeSheet = (): void => dismissSheet(dialog);
  dialog.querySelector('.sheet-grabber')?.addEventListener('click', closeSheet);

  dialog.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined;
      pull = touch
        ? {
            id: touch.identifier,
            startX: touch.clientX,
            startY: touch.clientY,
            pulling: null,
            distance: 0,
            y: touch.clientY,
            time: event.timeStamp,
            speed: 0
          }
        : null;
    },
    { passive: true }
  );

  dialog.addEventListener(
    'touchmove',
    (event) => {
      const touch = pull && [...event.changedTouches].find(({ identifier }) => identifier === pull?.id);
      if (!pull || !touch || pull.pulling === false) return;
      const dx = touch.clientX - pull.startX;
      const dy = touch.clientY - pull.startY;
      if (pull.pulling === null) {
        if (Math.abs(dx) < slop && Math.abs(dy) < slop) return;
        pull.pulling = dy > 0 && dy >= Math.abs(dx) && scrolledToTop(event.target, dialog);
        if (!pull.pulling) return;
        dialog.style.transition = 'none';
        dialog.style.willChange = 'translate';
      }
      event.preventDefault();
      pull.speed = (touch.clientY - pull.y) / Math.max(event.timeStamp - pull.time, 1);
      pull.y = touch.clientY;
      pull.time = event.timeStamp;
      pull.distance = Math.max(dy, 0);
      dialog.style.translate = `0 ${pull.distance}px`;
    },
    { passive: false }
  );

  const release = (event: TouchEvent): void => {
    if (!pull || ![...event.changedTouches].some(({ identifier }) => identifier === pull?.id)) return;
    const { pulling, distance, speed } = pull;
    pull = null;
    if (!pulling) return;
    dialog.style.transition = '';
    dialog.style.willChange = '';
    const far = distance > Math.min(120, dialog.offsetHeight / 3) || (distance > 40 && speed > 0.5);
    if (event.type === 'touchend' && far) dismissSheet(dialog, distance);
    else dialog.style.translate = '';
  };
  dialog.addEventListener('touchend', release);
  dialog.addEventListener('touchcancel', release);

  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    const inside =
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (!inside) closeSheet();
  });

  dialog.addEventListener('cancel', (event) => {
    if (!event.cancelable) return;
    event.preventDefault();
    closeSheet();
  });

  dialog.addEventListener('close', () => {
    for (const animation of dialog.getAnimations()) if (animation.id === DISMISSAL) animation.cancel();
    dialog.classList.remove('sheet-closing');
    dialog.style.translate = '';
    dialog.style.transition = '';
    dialog.style.willChange = '';
  });
}

export function followKeyboard(): void {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement.style;
  const update = (): void => {
    const inset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
    root.setProperty('--keyboard-inset', `${inset}px`);
    root.setProperty('--visible-height', `${Math.round(viewport.height)}px`);
  };
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  update();
}
