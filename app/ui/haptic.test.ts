import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { HAPTIC_MS, haptic } from './haptic.js';

const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'navigator', original);
  else Reflect.deleteProperty(globalThis, 'navigator');
});

function setNavigator(value: unknown): void {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value
  });
}

test('haptic calls vibrate with a short pulse when supported', () => {
  const patterns: Array<number | number[]> = [];
  setNavigator({
    vibrate(pattern: number | number[]) {
      patterns.push(pattern);
      return true;
    }
  });
  haptic();
  assert.deepEqual(patterns, [HAPTIC_MS]);
  assert.equal(HAPTIC_MS, 10);
});

test('haptic is a no-op when navigator is missing', () => {
  setNavigator(undefined);
  assert.doesNotThrow(() => haptic());
});

test('haptic is a no-op when vibrate is missing', () => {
  setNavigator({});
  assert.doesNotThrow(() => haptic());
});

test('haptic is a no-op when vibrate is not a function', () => {
  setNavigator({ vibrate: true });
  assert.doesNotThrow(() => haptic());
});

test('haptic does not throw when vibrate throws', () => {
  setNavigator({
    vibrate() {
      throw new Error('blocked');
    }
  });
  assert.doesNotThrow(() => haptic());
});
