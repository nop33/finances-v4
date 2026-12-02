import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCembra } from './index.js';

test('Cembra cashback and card-payment credits are negative', () => {
  const csv = `Account number,Credit Card,Booking date,Merchant,Description,Type,Amount (CHF)
1234567890,1111,15-10-2024,Cafe Example,Coffee,Debit,12.34
1234567890,1111,16-10-2024,Issuer Example,Cashback reward,Debit,5.00
1234567890,1111,17-10-2024,Cembra,Bill payment,Credit,80.00`;
  const rows = parseCembra(csv);
  assert.equal(rows[1]?.originalAmountCents, -500);
  assert.equal(rows[1]?.kindHint, 'expense');
  assert.equal(rows[2]?.originalAmountCents, -8000);
  assert.equal(rows[2]?.kindHint, 'card-payment');
});
