import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toggleAccordion } from './accordion.js';

test('toggleAccordion opens a closed id and closes an open one', () => {
  const opened = toggleAccordion(new Set(), 'Food');
  assert.deepEqual([...opened], ['Food']);
  const closed = toggleAccordion(opened, 'Food');
  assert.deepEqual([...closed], []);
});

test('toggleAccordion keeps other ids open', () => {
  const one = toggleAccordion(new Set(), 'Food');
  const two = toggleAccordion(one, 'Home');
  assert.equal(two.has('Food'), true);
  assert.equal(two.has('Home'), true);
  const closedFood = toggleAccordion(two, 'Food');
  assert.equal(closedFood.has('Food'), false);
  assert.equal(closedFood.has('Home'), true);
});

test('toggleAccordion does not mutate the previous set', () => {
  const start = new Set(['Food']);
  const next = toggleAccordion(start, 'Home');
  assert.equal(start.has('Home'), false);
  assert.equal(next.has('Food'), true);
  assert.equal(next.has('Home'), true);
});

test('group and leaf sets stay independent', () => {
  let groups = new Set<string>();
  let leaves = new Set<string>();
  groups = toggleAccordion(groups, 'Food');
  leaves = toggleAccordion(leaves, 'Food/Coffee');
  leaves = toggleAccordion(leaves, 'Food/Groceries');
  groups = toggleAccordion(groups, 'Home');
  assert.deepEqual([...groups].sort(), ['Food', 'Home']);
  assert.deepEqual([...leaves].sort(), ['Food/Coffee', 'Food/Groceries']);
  groups = toggleAccordion(groups, 'Food');
  assert.equal(groups.has('Food'), false);
  assert.equal(leaves.has('Food/Coffee'), true);
  assert.equal(leaves.has('Food/Groceries'), true);
});
