import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, cents, compare, evenShareCents, fromMajor, negate, splitCents, subtract } from './money.js';

test('cents rejects non-integers', () => {
  assert.equal(cents(0), 0);
  assert.equal(cents(-12), -12);
  assert.equal(cents(1250), 1250);
  assert.throws(() => cents(1.5));
  assert.throws(() => cents(NaN));
  assert.throws(() => cents(Infinity));
  assert.throws(() => cents(Number.MAX_SAFE_INTEGER + 1));
});

test('add subtract negate compare', () => {
  const a = cents(250);
  const b = cents(40);
  assert.equal(add(a, b), 290);
  assert.equal(subtract(a, b), 210);
  assert.equal(negate(a), -250);
  assert.equal(negate(cents(0)), 0);
  assert.equal(compare(a, b), 1);
  assert.equal(compare(b, a), -1);
  assert.equal(compare(a, cents(250)), 0);
});

test('fromMajor converts exact major units only', () => {
  assert.equal(fromMajor(12.34), 1234);
  assert.equal(fromMajor('12.34'), 1234);
  assert.equal(fromMajor(1.1), 110);
  assert.equal(fromMajor('1.1'), 110);
  assert.equal(fromMajor('1.10'), 110);
  assert.equal(fromMajor('1'), 100);
  assert.equal(fromMajor(0), 0);
  assert.equal(fromMajor('-2.5'), -250);
  assert.equal(fromMajor(-0.01), -1);
  assert.equal(fromMajor('1.230'), 123);
  assert.throws(() => fromMajor(1.234));
  assert.throws(() => fromMajor('1.234'));
  assert.throws(() => fromMajor(0.1 + 0.2));
  assert.throws(() => fromMajor('1.'));
  assert.throws(() => fromMajor('.5'));
  assert.throws(() => fromMajor('1,23'));
  assert.throws(() => fromMajor(NaN));
  assert.throws(() => fromMajor(Infinity));
});

test('evenShareCents sends leftover cents to my share and N=2 matches a 50/50 split', () => {
  assert.deepEqual(evenShareCents(cents(10000), 3), [3334, 3333, 3333]);
  assert.equal(evenShareCents(cents(10000), 3).reduce((s, p) => s + p, 0), 10000);
  assert.deepEqual(evenShareCents(cents(1001), 2), splitCents(cents(1001), [1, 1]));
  assert.deepEqual(evenShareCents(cents(2000), 2), [1000, 1000]);
  assert.deepEqual(evenShareCents(cents(-10000), 3), [-3334, -3333, -3333]);
  assert.throws(() => evenShareCents(cents(100), 1));
  assert.throws(() => evenShareCents(cents(100), 21));
});

test('splitCents sends leftovers to the largest remainders', () => {
  assert.deepEqual(splitCents(cents(100), [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(splitCents(cents(10), [1, 2]), [3, 7]);
  assert.deepEqual(splitCents(cents(1), [1, 1, 1]), [1, 0, 0]);
  assert.deepEqual(splitCents(cents(-100), [1, 1, 1]), [-34, -33, -33]);
  assert.deepEqual(splitCents(cents(0), [3, 1, 2]), [0, 0, 0]);
  assert.deepEqual(splitCents(cents(50), [1]), [50]);
  assert.deepEqual(splitCents(cents(0), []), []);
  assert.throws(() => splitCents(cents(1), []));
  assert.throws(() => splitCents(cents(1), [0, 0]));
});

test('a split of n parts always sums to the total', () => {
  const totals = [0, 1, 2, 3, 7, 10, 11, 100, 101, 999, -1, -2, -7, -100, -999];
  for (let n = 1; n <= 12; n++) {
    for (const total of totals) {
      const weights = Array.from({ length: n }, (_, i) => (i % 5) + 1);
      const parts = splitCents(cents(total), weights);
      assert.equal(parts.length, n);
      assert.equal(
        parts.reduce((s, p) => s + p, 0),
        total,
        `n=${n} total=${total} parts=${parts.join(',')}`
      );
    }
  }
  for (const total of totals) {
    const equal = splitCents(cents(total), [1, 1, 1, 1]);
    assert.equal(equal.reduce((s, p) => s + p, 0), total);
    const mixed = splitCents(cents(total), [0.5, 1.5, 2]);
    assert.equal(mixed.reduce((s, p) => s + p, 0), total);
  }
});
