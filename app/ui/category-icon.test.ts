import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CATEGORY_ICONS,
  FALLBACK_ICON,
  GROUP_ICONS,
  UNCATEGORISED_ICON,
  resolveCategoryIcon,
  resolveGroupIcon
} from './category-icon.js';
import { GROUP_COLORS, categoryGroup } from './color.js';
import { ICON_PATHS } from './lucide.js';

test('resolveCategoryIcon matches exact leaf, group default, nested group, unknown, uncategorised', () => {
  assert.equal(resolveCategoryIcon('Exclude/Self-transfer'), 'arrow-left-right');
  assert.equal(resolveCategoryIcon('Exclude/Ignore'), 'eye-off');
  assert.equal(resolveGroupIcon('Exclude/Self-transfer'), 'ban');
  assert.equal(resolveCategoryIcon('Food/Groceries'), 'shopping-basket');
  assert.equal(resolveCategoryIcon('Food/Takeaway'), 'utensils');
  assert.equal(resolveCategoryIcon('Security/Safety/VPN'), 'lock');
  assert.equal(resolveCategoryIcon('Security/Safety/Cameras'), 'shield');
  assert.equal(resolveCategoryIcon('Unknown/Thing'), FALLBACK_ICON);
  assert.equal(resolveCategoryIcon(undefined), UNCATEGORISED_ICON);
  assert.equal(resolveCategoryIcon(null), UNCATEGORISED_ICON);
  assert.equal(resolveCategoryIcon(''), UNCATEGORISED_ICON);
  assert.equal(resolveCategoryIcon('uncategorised'), UNCATEGORISED_ICON);
  assert.equal(resolveCategoryIcon('Exclude/Paid-for-someone'), 'hand-coins');
});

test('every mapped category icon is vendored', () => {
  for (const [id, name] of Object.entries(CATEGORY_ICONS)) {
    assert.ok(name in ICON_PATHS, `${id} -> ${name}`);
  }
  for (const [id, name] of Object.entries(GROUP_ICONS)) {
    assert.ok(name in ICON_PATHS, `group ${id} -> ${name}`);
  }
  assert.ok(FALLBACK_ICON in ICON_PATHS);
  assert.ok(UNCATEGORISED_ICON in ICON_PATHS);
});

test('every main group has its own icon and every leaf resolves to that group icon', () => {
  assert.deepEqual(Object.keys(GROUP_ICONS).sort(), Object.keys(GROUP_COLORS).sort());
  assert.equal(new Set(Object.values(GROUP_ICONS)).size, Object.keys(GROUP_ICONS).length);

  assert.equal(resolveGroupIcon('Food/Groceries'), 'utensils');
  assert.equal(resolveGroupIcon('Traveling/Flights/Tickets'), 'plane');
  assert.equal(resolveGroupIcon('Security/Safety/VPN'), 'shield');
  assert.equal(resolveGroupIcon('Recreation/Treats'), 'party-popper');
  assert.equal(resolveGroupIcon('uncategorised'), UNCATEGORISED_ICON);
  assert.equal(resolveGroupIcon('Unknown/Thing'), FALLBACK_ICON);

  for (const id of Object.keys(CATEGORY_ICONS)) {
    const group = categoryGroup(id);
    const icon = resolveGroupIcon(id);
    assert.equal(icon, GROUP_ICONS[group], `${id} -> ${group}`);
    assert.ok(icon in ICON_PATHS, `${id} group icon ${icon}`);
    assert.notEqual(icon, FALLBACK_ICON, id);
  }
});
