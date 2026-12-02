import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRevolutCsv } from './index.js';

test('Revolut Card Refund stays a negative expense', () => {
  const csv = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Card Payment,Current,2024-10-15 10:30:00,2024-10-15 10:30:05,Cafe Example,-12.34,0,CHF,COMPLETED,1000.00
Card Refund,Current,2024-10-17 11:00:00,2024-10-17 11:00:05,Cafe Example,4.00,0,CHF,COMPLETED,1004.00`;
  const rows = parseRevolutCsv(csv);
  assert.equal(rows[0]?.kindHint, 'expense');
  assert.equal(rows[1]?.originalAmountCents, -400);
  assert.equal(rows[1]?.kindHint, 'expense');
});

test('Revolut Topup Transfer Exchange kinds ignore case', () => {
  const csv = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Topup,Current,2024-10-15 09:00:00,2024-10-15 09:00:05,Top-up Example,100.00,0,CHF,COMPLETED,1100.00
TRANSFER,Current,2024-10-16 09:00:00,2024-10-16 09:00:15,Friend Example,-35.00,0,CHF,COMPLETED,1065.00
TRANSFER,Current,2024-10-17 09:00:00,2024-10-17 09:00:15,Friend Example,20.00,0,CHF,COMPLETED,1085.00
exchange,Current,2024-10-18 09:00:00,2024-10-18 09:00:15,Exchanged Example,-10.00,1.00,EUR,COMPLETED,1075.00`;
  const rows = parseRevolutCsv(csv);
  assert.equal(rows[0]?.kindHint, 'top-up');
  assert.equal(rows[0]?.originalAmountCents, -10000);
  assert.equal(rows[1]?.kindHint, 'expense');
  assert.equal(rows[1]?.originalAmountCents, 3500);
  assert.equal(rows[2]?.kindHint, 'transfer');
  assert.equal(rows[2]?.originalAmountCents, -2000);
  assert.equal(rows[3]?.kindHint, 'exchange');
  assert.equal(rows[4]?.merchantRaw, 'Exchanged Example fee');
  assert.equal(rows[4]?.originalAmountCents, 100);
});

test('Revolut repairs latin1-misread UTF-8 merchant text', () => {
  const merchant = Buffer.from('Café Example', 'utf8').toString('latin1');
  const csv = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Card Payment,Current,2024-10-15 10:30:00,2024-10-15 10:30:05,${merchant},-12.00,0,CHF,COMPLETED,1000.00`;
  const rows = parseRevolutCsv(csv);
  assert.equal(rows[0]?.merchantRaw, 'Café Example');
});
