import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collapseMerchantWhitespace, repairMojibake, stripBom } from './text.js';

test('stripBom removes a leading UTF-8 BOM', () => {
  assert.equal(stripBom('\uFEFFDate,Amount'), 'Date,Amount');
});

test('collapseMerchantWhitespace folds newlines, tabs, and repeated spaces', () => {
  assert.equal(collapseMerchantWhitespace('Cafe\nExample'), 'Cafe Example');
  assert.equal(collapseMerchantWhitespace('Cafe\tExample'), 'Cafe Example');
  assert.equal(collapseMerchantWhitespace('Cafe  Example'), 'Cafe Example');
  assert.equal(collapseMerchantWhitespace('  Cafe Example  '), 'Cafe Example');
  assert.equal(collapseMerchantWhitespace('Cafe Example'), 'Cafe Example');
});

test('repairMojibake restores latin1-misread UTF-8', () => {
  const garbled = Buffer.from('Café Example', 'utf8').toString('latin1');
  assert.equal(repairMojibake(garbled), 'Café Example');
  assert.equal(repairMojibake('Café Example'), 'Café Example');
});
