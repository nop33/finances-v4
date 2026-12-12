import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  planThumbMove,
  recallThumbGeometry,
  rememberThumbGeometry,
  resetThumbGeometry,
  sameGeometry,
  thumbStoreKey,
  type ThumbGeometry
} from './segmented.js';

const six: ThumbGeometry = { left: 4, width: 48 };
const twelve: ThumbGeometry = { left: 56, width: 56 };
const all: ThumbGeometry = { left: 116, width: 40 };

beforeEach(() => {
  resetThumbGeometry();
});

test('planThumbMove skips hidden layout (zero width)', () => {
  assert.equal(planThumbMove({ left: 0, width: 0 }, six), null);
  assert.equal(planThumbMove({ left: 0, width: 0 }, six, { snap: true }), null);
  assert.equal(planThumbMove({ left: 0, width: 0 }, undefined, { remount: true }), null);
});

test('planThumbMove snaps on first layout when there is no previous geometry', () => {
  assert.deepEqual(planThumbMove(six, undefined), {
    start: null,
    end: six,
    animate: false
  });
});

test('planThumbMove snaps when snap is requested even with previous geometry', () => {
  assert.deepEqual(planThumbMove(six, twelve, { snap: true, remount: true }), {
    start: null,
    end: six,
    animate: false
  });
});

test('planThumbMove snaps when previous and measured geometry match', () => {
  assert.deepEqual(planThumbMove(twelve, { left: 56.2, width: 55.8 }), {
    start: null,
    end: twelve,
    animate: false
  });
});

test('planThumbMove animates in place without a start snap', () => {
  assert.deepEqual(planThumbMove(twelve, six), {
    start: null,
    end: twelve,
    animate: true
  });
});

test('planThumbMove remounts from the previous option then animates to the new one', () => {
  assert.deepEqual(planThumbMove(all, six, { remount: true }), {
    start: six,
    end: all,
    animate: true
  });
  assert.deepEqual(planThumbMove(twelve, six, { remount: true }), {
    start: six,
    end: twelve,
    animate: true
  });
});

test('sameGeometry treats subpixel drift as the same layout', () => {
  assert.equal(sameGeometry(six, { left: 4.4, width: 48.4 }), true);
  assert.equal(sameGeometry(six, { left: 3, width: 49 }), true);
  assert.equal(sameGeometry(six, { left: 6, width: 48 }), false);
});

test('thumbStoreKey uses the control aria-label', () => {
  assert.equal(thumbStoreKey({ getAttribute: () => 'Range' }), 'Range');
  assert.equal(thumbStoreKey({ getAttribute: () => 'Source' }), 'Source');
  assert.equal(thumbStoreKey({ getAttribute: () => null }), '');
});

test('rememberThumbGeometry stores measurable geometry by key and ignores zero width', () => {
  rememberThumbGeometry('Range', six);
  assert.deepEqual(recallThumbGeometry('Range'), six);
  rememberThumbGeometry('Range', { left: 0, width: 0 });
  assert.deepEqual(recallThumbGeometry('Range'), six);
  rememberThumbGeometry('Range', twelve);
  assert.deepEqual(recallThumbGeometry('Range'), twelve);
  assert.equal(recallThumbGeometry('Source'), undefined);
});
