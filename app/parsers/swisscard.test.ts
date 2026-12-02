import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSwisscard } from './index.js';

test('Swisscard repairs latin1-misread UTF-8 merchant text', () => {
  const merchant = Buffer.from('Café Example', 'utf8').toString('latin1');
  const csv = `Transaction date,Description,Merchant,Card number,Currency,Amount,Debit/Credit,Status
01.10.2024,Coffee,${merchant},5555,CHF,12.34,Debit,Posted`;
  const rows = parseSwisscard(csv);
  assert.equal(rows[0]?.merchantRaw, 'Café Example');
});

test('Swisscard card payment credits get a kind hint', () => {
  const csv = `Transaction date,Description,Merchant,Card number,Currency,Amount,Debit/Credit,Status
01.10.2024,Card payment,Swisscard Example,5555,CHF,100.00,Credit,Posted`;
  const rows = parseSwisscard(csv);
  assert.equal(rows[0]?.kindHint, 'card-payment');
  assert.equal(rows[0]?.originalAmountCents, -10000);
});
