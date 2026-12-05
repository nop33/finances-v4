import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categoryPaint, hash32 } from './color.js';

function parseHsl(value: string): { h: number; s: number; l: number } {
  const match = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(value);
  assert.ok(match, value);
  return { h: Number(match[1]), s: Number(match[2]), l: Number(match[3]) };
}

function hueDist(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}

test('categoryPaint is stable for an id and differs across leaf ids', () => {
  const a = categoryPaint('coffee', 'want');
  const b = categoryPaint('coffee', 'want');
  assert.deepEqual(a, b);
  assert.equal(hash32('coffee'), hash32('coffee'));
  const snacks = categoryPaint('snacks', 'want');
  const rent = categoryPaint('living-rent', 'need');
  assert.notEqual(a.hue, snacks.hue);
  assert.notEqual(a.bg, snacks.bg);
  assert.ok(hueDist(a.hue, rent.hue) > 40);
});

test('related tiers share hue families while leaves stay distinguishable', () => {
  const wants = ['coffee', 'snacks', 'eating-out', 'fun', 'clothes'].map((id) => categoryPaint(id, 'want'));
  const needs = ['living-rent', 'health', 'transit', 'groceries'].map((id) => categoryPaint(id, 'need'));
  const gifts = ['gifts', 'charity'].map((id) => categoryPaint(id, 'gifting'));
  const saves = ['invest', 'emergency'].map((id) => categoryPaint(id, 'savings'));

  const family = (rows: typeof wants, centre: number): void => {
    for (const row of rows) assert.ok(hueDist(row.hue, centre) <= 30, `${row.hue} vs ${centre}`);
    const hues = new Set(rows.map((row) => row.hue));
    assert.equal(hues.size, rows.length);
  };

  family(wants, 22);
  family(needs, 212);
  family(gifts, 304);
  family(saves, 148);
});

test('chip ink stays darker than the light fill and lighter than the dark fill', () => {
  const paint = categoryPaint('coffee', 'want');
  const bg = parseHsl(paint.bg);
  const ink = parseHsl(paint.ink);
  const bgDark = parseHsl(paint.bgDark);
  const inkDark = parseHsl(paint.inkDark);
  assert.ok(ink.l <= 32);
  assert.ok(bg.l >= 86);
  assert.ok(inkDark.l >= 80);
  assert.ok(bgDark.l <= 28);
  assert.ok(bg.l - ink.l >= 50);
  assert.ok(inkDark.l - bgDark.l >= 50);
});
