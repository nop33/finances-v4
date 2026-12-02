import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ParseError, parseSbb } from './index.js';

test('SBB German receipt uses Bestellnummer and Betrag', () => {
  const rows = parseSbb(`+++ EasyRide Kaufbeleg – Ihre Fahrten am 03.02.2025
Bestellnummer 100000000004

Zahlungsart
Abo Example

Betrag
CHF 15.20

Total
CHF 15.20`);
  assert.equal(rows[0]?.date, '2025-02-03');
  assert.equal(rows[0]?.account, '100000000004');
  assert.equal(rows[0]?.description, 'Abo Example');
  assert.equal(rows[0]?.originalAmountCents, 1520);
});

test('SBB falls back to Amount when Total is missing', () => {
  const rows = parseSbb(`+++ EasyRide purchase receipt – your journey on 15.03.2025
Order number 100000000002

Payment method
Travelcard Example

Amount
CHF 9.50`);
  assert.equal(rows[0]?.date, '2025-03-15');
  assert.equal(rows[0]?.merchantRaw, 'SBB EasyRide');
  assert.equal(rows[0]?.originalAmountCents, 950);
});

test('SBB missing order number rejects the file', () => {
  try {
    parseSbb(`+++ EasyRide purchase receipt – your journeys on 03.02.2025
Amount
CHF 7.40`);
    assert.fail('expected ParseError');
  } catch (err) {
    assert.ok(err instanceof ParseError);
    assert.match(err.message, /order number/);
  }
});

test('same SBB item from different orders gets different fingerprints', () => {
  const a = parseSbb(`+++ EasyRide purchase receipt – your journeys on 03.02.2025
Order number 100000000001
Amount
CHF 7.40
Item

Example Day Pass`);
  const b = parseSbb(`+++ EasyRide purchase receipt – your journeys on 03.02.2025
Order number 100000000002
Amount
CHF 7.40
Item

Example Day Pass`);
  assert.equal(a[0]?.merchantRaw, b[0]?.merchantRaw);
  assert.notEqual(a[0]?.fingerprint, b[0]?.fingerprint);
});
