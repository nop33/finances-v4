import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ledgerHash } from './hash.js';

test('ledgerHash is stable across object key order', async () => {
  const a = { merchant: 'Corner Shop', cents: 1250, date: '2024-10-03' };
  const b = { date: '2024-10-03', cents: 1250, merchant: 'Corner Shop' };
  const ha = await ledgerHash(a);
  const hb = await ledgerHash(b);
  assert.equal(ha, hb);
  assert.equal(ha, await ledgerHash(a));
  assert.match(ha, /^[0-9a-f]{64}$/);

  const nestedA = { outer: { city: 'Zurich', shop: 'Corner Shop' }, n: 1 };
  const nestedB = { n: 1, outer: { shop: 'Corner Shop', city: 'Zurich' } };
  assert.equal(await ledgerHash(nestedA), await ledgerHash(nestedB));
});

test('ledgerHash matches SHA-256 of canonical JSON', async () => {
  const canonical = '{"cents":1250,"date":"2024-10-03","merchant":"Corner Shop"}';
  const expected = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const hex = [...new Uint8Array(expected)].map((b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(
    await ledgerHash({ merchant: 'Corner Shop', cents: 1250, date: '2024-10-03' }),
    hex
  );
  assert.equal(await ledgerHash({}), await ledgerHash({}));
  assert.notEqual(await ledgerHash({ n: 1 }), await ledgerHash({ n: 2 }));
});
