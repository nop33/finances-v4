import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampRevealX, pointerAxis, snapRevealX } from './swipe.js';

test('pointerAxis waits for ~8px then locks to the dominant direction', () => {
  assert.equal(pointerAxis(0, 0), null);
  assert.equal(pointerAxis(7, 2), null);
  assert.equal(pointerAxis(8, 0), 'x');
  assert.equal(pointerAxis(-12, 4), 'x');
  assert.equal(pointerAxis(3, 10), 'y');
  assert.equal(pointerAxis(8, 8), 'y');
});

test('clampRevealX only allows a left reveal up to the action width', () => {
  assert.equal(clampRevealX(24, 80), 0);
  assert.equal(clampRevealX(-20, 80), -20);
  assert.equal(clampRevealX(-80, 80), -80);
  assert.equal(clampRevealX(-120, 80), -80);
  assert.equal(clampRevealX(-10, 0), 0);
});

test('snapRevealX opens at 40% of the action width and otherwise snaps shut', () => {
  assert.equal(snapRevealX(0, 80), 0);
  assert.equal(snapRevealX(-31, 80), 0);
  assert.equal(snapRevealX(-32, 80), -80);
  assert.equal(snapRevealX(-80, 80), -80);
  assert.equal(snapRevealX(-16, 80, 0.2), -80);
});
