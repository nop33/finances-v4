import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GROUP_COLORS,
  UNKNOWN_GROUP_COLOR,
  categoryGroup,
  categoryPaint
} from './color.js';

const GROUPS = [
  'Admin/bank-fees',
  'Backups',
  'Education',
  'Exclude',
  'Food',
  'Gifts/Donations',
  'Health',
  'Hobbies',
  'Home',
  'Income',
  'Pension',
  'Recreation',
  'Security/Safety',
  'Shopping',
  'Telecommunication',
  'Transport',
  'Traveling',
  'Wellness/Beauty',
  'Work'
] as const;

function parseHsl(value: string): { h: number; s: number; l: number } {
  const match = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(value);
  assert.ok(match, value);
  return { h: Number(match[1]), s: Number(match[2]), l: Number(match[3]) };
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  s /= 100;
  l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
  };
  return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255 };
}

function channel(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function relLum(rgb: { r: number; g: number; b: number }): number {
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

function contrast(a: string, b: string): number {
  const la = relLum(hslToRgb(parseHsl(a).h, parseHsl(a).s, parseHsl(a).l));
  const lb = relLum(hslToRgb(parseHsl(b).h, parseHsl(b).s, parseHsl(b).l));
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

test('listed groups map to distinct colours and leaves inherit the group', () => {
  assert.deepEqual(Object.keys(GROUP_COLORS).sort(), [...GROUPS].sort());
  const bars = GROUPS.map((group) => categoryPaint(group).bar);
  assert.equal(new Set(bars).size, GROUPS.length);
  for (const group of GROUPS) {
    assert.equal(categoryPaint(group).bar, GROUP_COLORS[group]);
  }
  assert.equal(categoryGroup('Food/Restaurants'), 'Food');
  assert.equal(categoryGroup('Security/Safety/VPN'), 'Security/Safety');
  assert.equal(categoryGroup('Admin/bank-fees'), 'Admin/bank-fees');
  assert.equal(categoryPaint('Food/Restaurants').bar, categoryPaint('Food').bar);
  assert.equal(categoryPaint('Food/Groceries').bar, categoryPaint('Food').bar);
  assert.equal(categoryPaint('Security/Safety/VPN').bar, categoryPaint('Security/Safety').bar);
  assert.equal(categoryPaint('Gifts/Donations/Verein').bar, categoryPaint('Gifts/Donations').bar);
  assert.equal(categoryPaint('Admin/bank-fees/Wire').bar, categoryPaint('Admin/bank-fees').bar);
  assert.equal(categoryGroup('Exclude/Paid-for-someone'), 'Exclude');
  assert.equal(categoryPaint('Exclude/Paid-for-someone').bar, categoryPaint('Exclude').bar);
  assert.equal(categoryPaint('Wellness/Beauty/Haircut').bar, categoryPaint('Wellness/Beauty').bar);
  assert.equal(categoryPaint('Unknown/Thing').bar, UNKNOWN_GROUP_COLOR);
  assert.equal(categoryPaint('uncategorised').bar, UNKNOWN_GROUP_COLOR);
  assert.equal(categoryPaint('Exclude/Self-transfer').bar, '#2563EB');
  assert.equal(categoryPaint('Exclude/Ignore').bar, '#64748B');
  assert.notEqual(categoryPaint('Exclude/Self-transfer').bar, categoryPaint('Exclude').bar);
  assert.notEqual(categoryPaint('Food').bar, categoryPaint('Shopping').bar);
  assert.notEqual(categoryPaint('Education').bar, categoryPaint('Work').bar);
  assert.notEqual(categoryPaint('Health').bar, categoryPaint('Education').bar);
});

test('chip ink stays darker than the light fill with contrast at least 4.5:1', () => {
  const samples = [
    ...GROUPS,
    'Unknown/Thing',
    'Food/Restaurants',
    'Security/Safety/VPN',
    'Exclude/Self-transfer',
    'Exclude/Ignore',
    'Income',
    'Income/Salary'
  ];
  for (const id of samples) {
    const paint = categoryPaint(id);
    const bg = parseHsl(paint.bg);
    const ink = parseHsl(paint.ink);
    assert.ok(ink.l <= 32, `${id} ${paint.ink}`);
    assert.ok(bg.l >= 86, `${id} ${paint.bg}`);
    assert.ok(contrast(paint.bg, paint.ink) >= 4.5, `${id} contrast ${contrast(paint.bg, paint.ink)}`);
  }
});
