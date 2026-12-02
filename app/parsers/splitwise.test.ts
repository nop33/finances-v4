import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ParseError, parseExport, parseSplitwise } from './index.js';

test('Splitwise German headers and preamble still parse', () => {
  const csv = `Note: example export with no group rows

Datum,Beschreibung,Kategorie,Kosten,Währung,Alex Example,Friend Example
2024-11-01,Festival Example,Allgemein,80.00,CHF,40.00,-40.00`;
  const rows = parseExport(csv, { me: 'Alex Example' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.source, 'splitwise');
  assert.equal(rows[0]?.originalAmountCents, -4000);
  assert.equal(rows[0]?.merchantRaw, 'Festival Example');
});

test('Splitwise quoted description with a newline collapses to Cafe Example', () => {
  const csv = `Date,Description,Category,Cost,Currency,Alex Example,Friend Example
2024-10-15,"Cafe
Example",Food,10.00,CHF,5.00,-5.00`;
  const rows = parseSplitwise(csv, 'Alex Example');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.merchantRaw, 'Cafe Example');
  assert.equal(rows[0]?.merchantRaw.includes('\n'), false);
});

test('Splitwise skips total-balance rows and quoted descriptions', () => {
  const csv = `Date,Description,Category,Cost,Currency,Alex Example,Friend Example
2024-12-07,"Cafe, Example",Food,10.00,CHF,5.00,-5.00
2026-11-01,Total balance, , ,CHF,12.00,-12.00`;
  const rows = parseSplitwise(csv, 'Alex Example');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.merchantRaw, 'Cafe, Example');
  assert.equal(rows[0]?.originalAmountCents, -500);
});

test('Splitwise same-day identical purchases keep two fingerprints', () => {
  const csv = `Date,Description,Category,Cost,Currency,Alex Example,Friend Example
2024-10-19,Coffee Example,Food,10.00,CHF,5.00,-5.00
2024-10-19,Coffee Example,Food,10.00,CHF,5.00,-5.00`;
  const rows = parseSplitwise(csv, 'Alex Example');
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0]?.fingerprint, rows[1]?.fingerprint);
});

test('Splitwise rejects a missing me column with the header row number', () => {
  const csv = `Date,Description,Category,Cost,Currency,Friend Example
2024-10-15,Dinner Example,Food,40.00,CHF,20.00`;
  try {
    parseSplitwise(csv, 'Alex Example');
    assert.fail('expected ParseError');
  } catch (err) {
    assert.ok(err instanceof ParseError);
    assert.equal(err.row, 1);
    assert.match(err.message, /Alex Example/);
  }
});
