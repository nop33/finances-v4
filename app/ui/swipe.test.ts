import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  REVEAL_FLICK_VX,
  clampRevealX,
  decideRevealSnap,
  endDragSnap,
  moveDrag,
  pointerAxis,
  snapRevealX,
  startDrag
} from './swipe.js';

test('pointerAxis waits for ~10px then locks to the dominant direction', () => {
  assert.equal(pointerAxis(0, 0), null);
  assert.equal(pointerAxis(7, 2), null);
  assert.equal(pointerAxis(9, 2), null);
  assert.equal(pointerAxis(10, 0), 'x');
  assert.equal(pointerAxis(-12, 4), 'x');
  assert.equal(pointerAxis(3, 10), 'y');
  assert.equal(pointerAxis(10, 10), 'y');
});

test('clampRevealX only allows a left reveal up to the action width', () => {
  assert.equal(clampRevealX(24, 80), 0);
  assert.equal(clampRevealX(-20, 80), -20);
  assert.equal(clampRevealX(-80, 80), -80);
  assert.equal(clampRevealX(-120, 80), -80);
  assert.equal(clampRevealX(-10, 0), 0);
});

test('decideRevealSnap opens past 40% or a left flick, and a right flick closes', () => {
  assert.equal(decideRevealSnap(0, 80, 0), 0);
  assert.equal(decideRevealSnap(-31, 80, 0), 0);
  assert.equal(decideRevealSnap(-32, 80, 0), -80);
  assert.equal(decideRevealSnap(-20, 80, -REVEAL_FLICK_VX), -80);
  assert.equal(decideRevealSnap(-70, 80, REVEAL_FLICK_VX), 0);
  assert.equal(snapRevealX(-32, 80), -80);
});

test('moveDrag / endDragSnap: horizontal opens, vertical and jitter stay closed', () => {
  const width = 80;
  const tap = startDrag(100, 200, 0, 0);
  assert.equal(endDragSnap(moveDrag(tap, 104, 201, 30, width), width), 0);

  let horiz = startDrag(200, 200, 0, 0);
  horiz = moveDrag(horiz, 188, 201, 16, width);
  assert.equal(horiz.axis, 'x');
  horiz = moveDrag(horiz, 150, 202, 80, width);
  assert.equal(endDragSnap(horiz, width), -80);

  let vert = startDrag(200, 200, 0, 0);
  vert = moveDrag(vert, 201, 230, 40, width);
  assert.equal(vert.axis, 'y');
  assert.equal(endDragSnap(vert, width), 0);

  let flick = startDrag(200, 200, 0, 0);
  flick = moveDrag(flick, 188, 200, 10, width);
  flick = moveDrag(flick, 170, 200, 20, width);
  assert.ok(flick.vx <= -REVEAL_FLICK_VX);
  assert.equal(endDragSnap(flick, width), -80);
});
