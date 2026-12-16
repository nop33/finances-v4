/** Short light tap. Android Chrome supports this; iOS Safari has no Vibration API. */
export const HAPTIC_MS = 10;

/** Pulse once. Silent no-op when vibrate is missing, blocked, or throws. */
export function haptic(): void {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    navigator.vibrate(HAPTIC_MS);
  } catch {
    // Unsupported or blocked — never throw.
  }
}
