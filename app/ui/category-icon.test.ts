import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CATEGORY_ICONS,
  FALLBACK_ICON,
  UNCATEGORISED_ICON,
  resolveCategoryIcon
} from './category-icon.js';
import { ICON_PATHS } from './lucide.js';

test('resolveCategoryIcon matches exact leaf, group default, nested group, unknown, uncategorised', () => {
  assert.equal(resolveCategoryIcon('Food/Groceries'), 'shopping-basket');
  assert.equal(resolveCategoryIcon('Food/Takeaway'), 'utensils');
  assert.equal(resolveCategoryIcon('Security/Safety/VPN'), 'lock');
  assert.equal(resolveCategoryIcon('Security/Safety/Cameras'), 'shield');
  assert.equal(resolveCategoryIcon('Unknown/Thing'), FALLBACK_ICON);
  assert.equal(resolveCategoryIcon(undefined), UNCATEGORISED_ICON);
  assert.equal(resolveCategoryIcon(null), UNCATEGORISED_ICON);
  assert.equal(resolveCategoryIcon(''), UNCATEGORISED_ICON);
  assert.equal(resolveCategoryIcon('uncategorised'), UNCATEGORISED_ICON);
});

test('every mapped category icon is vendored', () => {
  for (const [id, name] of Object.entries(CATEGORY_ICONS)) {
    assert.ok(name in ICON_PATHS, `${id} -> ${name}`);
  }
  assert.ok(FALLBACK_ICON in ICON_PATHS);
  assert.ok(UNCATEGORISED_ICON in ICON_PATHS);
});
