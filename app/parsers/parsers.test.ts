import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as XLSX from 'xlsx';
import { ParseError, parseCembra, parseExport, parseNeon, parseRevolutCsv, parseRevolutXlsx, parseSbb, parseSplitwise, parseSwisscard } from './index.js';
import { ParsedRow } from './types.js';

const CEMBRA = `Account number,Credit Card,Booking date,Merchant,Description,Type,Amount (CHF)
1234567890,1111,15-10-2024,Cafe Example,Coffee,Debit,12.34
1234567890,1111,15-10-2024,Cafe Example,Coffee,Debit,12.34
1234567890,2222,16-10-2024,Shop Example,Refund,Credit,5.00`;

const SWISSCARD = `Transaction date,Description,Merchant,Card number,Currency,Amount,Debit/Credit,Status
01.10.2024,Coffee,Cafe Example,5555,CHF,12.34,Debit,Posted
02.10.2024,Hotel,Hotel Example,5555,EUR,80.00,Debit,Pending
03.10.2024,Refund,Cafe Example,5555,CHF,-4.00,Credit,Posted`;

const NEON = `"Date";"Amount";"Original amount";"Original currency";"Exchange rate";"Description";"Subject";"Category"
2024-10-15;-12.34;-12.34;CHF;1.00;Cafe Example;Coffee;Food
2024-10-16;-32.10;-28.50;EUR;1.127;Shop Example;Online purchase;Shopping
2024-10-17;50.00;50.00;CHF;1.00;Payroll Example;Monthly pay;Income`;

const REVOLUT = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Card Payment,Current,2024-10-15 10:30:00,2024-10-15 10:30:05,Cafe Example,-12.34,0.60,CHF,COMPLETED,1000.00
Card Payment,Current,2024-10-16 14:20:00,2024-10-16 14:20:10,Shop Example,-20.00,0,EUR,COMPLETED,980.00
Card Payment,Current,2024-10-16 15:00:00,,Pending Shop,-9.00,0,CHF,PENDING,971.00`;

const SBB = `+++ EasyRide purchase receipt – your journeys on 03.02.2025
Order number 100000000001

Payment method
Travelcard Example

Amount
CHF 7.40

Item

Example Day Pass
Total
CHF 7.40`;

const SPLITWISE = `Date,Description,Category,Cost,Currency,Alex Example,Friend Example
2024-10-15,Dinner Example,Food,40.00,CHF,-20.00,20.00
2024-10-16,Market Example,Food,30.00,CHF,15.00,-15.00
2024-10-17,Settle Example,Payment,20.00,CHF,-20.00,20.00`;

function cents(rows: ParsedRow[]): number[] {
  return rows.map((r) => r.originalAmountCents);
}

function revolutXlsx(): Buffer {
  const aoa = [
    ['Type', 'Product', 'Started Date', 'Completed Date', 'Description', 'Amount', 'Fee', 'Currency', 'State', 'Balance'],
    ['Card Payment', 'Current', '2024-10-15 10:30:00', '2024-10-15 10:30:05', 'Cafe Example', -12.34, 0, 'CHF', 'COMPLETED', 1000]
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Sheet1');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

function assertRejectsRow(fn: () => unknown, row: number): void {
  try {
    fn();
    assert.fail('expected ParseError');
  } catch (err) {
    assert.ok(err instanceof ParseError);
    assert.equal(err.row, row);
    assert.match(err.message, new RegExp(`row ${row}:`));
  }
}

test('Cembra synthetic file parses to expected cents', () => {
  const rows = parseCembra(CEMBRA);
  assert.deepEqual(cents(rows), [1234, 1234, -500]);
  assert.equal(rows[0]?.date, '2024-10-15');
  assert.equal(rows[0]?.source, 'cembra');
  assert.equal(rows[0]?.account, '1111');
  assert.equal(rows[0]?.merchantRaw, 'Cafe Example');
  assert.equal(rows[0]?.originalCurrency, 'CHF');
  assert.notEqual(rows[0]?.fingerprint, rows[1]?.fingerprint);
  assert.equal(parseCembra(CEMBRA)[0]?.fingerprint, rows[0]?.fingerprint);
});

test('Swisscard synthetic file parses to expected cents', () => {
  const rows = parseSwisscard(SWISSCARD);
  assert.deepEqual(cents(rows), [1234, 8000, -400]);
  assert.equal(rows[1]?.originalCurrency, 'EUR');
  assert.equal(rows[1]?.pending, true);
  assert.equal(rows[0]?.pending, false);
});

test('Neon quoted description with a newline collapses to Cafe Example', () => {
  const csv = `"Date";"Amount";"Original amount";"Original currency";"Exchange rate";"Description";"Subject";"Category"
2024-10-15;-12.34;-12.34;CHF;1.00;"Cafe
Example";Coffee;Food`;
  const rows = parseNeon(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.merchantRaw, 'Cafe Example');
  assert.equal(rows[0]?.fingerprint, parseNeon(NEON)[0]?.fingerprint);
});

test('Neon uses CHF Amount and does not double-convert Original currency', () => {
  const rows = parseNeon(NEON);
  assert.deepEqual(cents(rows), [1234, 3210, -5000]);
  assert.equal(rows[1]?.originalCurrency, 'CHF');
  assert.equal(rows[1]?.merchantRaw, 'Shop Example');
  assert.equal(rows[2]?.kindHint, 'income');
});

test('Revolut CSV and XLSX parse to expected cents', () => {
  const csv = parseRevolutCsv(REVOLUT);
  assert.deepEqual(cents(csv), [1234, 60, 2000]);
  assert.equal(csv[1]?.merchantRaw, 'Cafe Example fee');
  assert.equal(csv[1]?.description, 'Fee');
  assert.equal(csv[2]?.originalCurrency, 'EUR');
  assert.equal(csv.length, 3);

  const xlsx = parseRevolutXlsx(revolutXlsx());
  assert.deepEqual(cents(xlsx), [1234]);
  assert.equal(xlsx[0]?.merchantRaw, 'Cafe Example');
});

test('SBB receipt parses to expected cents', () => {
  const rows = parseSbb(SBB);
  assert.deepEqual(cents(rows), [740]);
  assert.equal(rows[0]?.date, '2025-02-03');
  assert.equal(rows[0]?.account, '100000000001');
  assert.equal(rows[0]?.merchantRaw, 'SBB EasyRide - Example Day Pass');
  assert.equal(rows[0]?.description, 'Travelcard Example');
});

test('Splitwise owed-by-him is expense, owed-to-him is negative, repayments ignored', () => {
  const rows = parseSplitwise(SPLITWISE, 'Alex Example');
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.merchantRaw, 'Dinner Example');
  assert.equal(rows[0]?.originalAmountCents, 2000);
  assert.equal(rows[0]?.description, 'Food');
  assert.equal(rows[1]?.merchantRaw, 'Market Example');
  assert.equal(rows[1]?.originalAmountCents, -1500);
});

test('parseExport detects each source', () => {
  assert.equal(parseExport(CEMBRA)[0]?.source, 'cembra');
  assert.equal(parseExport(SWISSCARD)[0]?.source, 'swisscard');
  assert.equal(parseExport(NEON)[0]?.source, 'neon');
  assert.equal(parseExport(REVOLUT)[0]?.source, 'revolut');
  assert.equal(parseExport(revolutXlsx(), { filename: 'example.xlsx' })[0]?.source, 'revolut');
  assert.equal(parseExport(SBB)[0]?.source, 'sbb');
  assert.equal(parseExport(SPLITWISE, { me: 'Alex Example' })[0]?.source, 'splitwise');
});

test('a malformed row rejects the whole Cembra file with its row number', () => {
  const bad = `Account number,Credit Card,Booking date,Merchant,Description,Type,Amount (CHF)
1234567890,1111,15-10-2024,Cafe Example,Coffee,Debit,12.34
1234567890,1111,16-10-2024,Shop Example,Stuff,Debit,not-a-number`;
  assertRejectsRow(() => parseCembra(bad), 3);
});

test('a malformed row rejects the whole Swisscard file with its row number', () => {
  const bad = `Transaction date,Description,Merchant,Card number,Currency,Amount,Debit/Credit,Status
01.10.2024,Coffee,Cafe Example,5555,CHF,12.34,Debit,Posted
32.13.2024,Bad,Shop Example,5555,CHF,1.00,Debit,Posted`;
  assertRejectsRow(() => parseSwisscard(bad), 3);
});

test('a malformed row rejects the whole Neon file with its row number', () => {
  const bad = `"Date";"Amount";"Original amount";"Original currency";"Exchange rate";"Description";"Subject";"Category"
2024-10-15;-12.34;-12.34;CHF;1.00;Cafe Example;Coffee;Food
2024-13-40;-1.00;-1.00;CHF;1.00;Shop Example;Bad;Food`;
  assertRejectsRow(() => parseNeon(bad), 3);
});

test('a malformed row rejects the whole Revolut file with its row number', () => {
  const bad = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Card Payment,Current,2024-10-15 10:30:00,2024-10-15 10:30:05,Cafe Example,-12.34,0,CHF,COMPLETED,1000.00
Card Payment,Current,2024-10-16 10:30:00,2024-10-16 10:30:05,Shop Example,nope,0,CHF,COMPLETED,1000.00`;
  assertRejectsRow(() => parseRevolutCsv(bad), 3);
});

test('a malformed SBB receipt rejects with a row number', () => {
  const bad = `+++ EasyRide purchase receipt – your journeys on 03.02.2025
Order number 100000000001

Amount
CHF nope`;
  assertRejectsRow(() => parseSbb(bad), 5);
});

test('a malformed row rejects the whole Splitwise file with its row number', () => {
  const bad = `Date,Description,Category,Cost,Currency,Alex Example,Friend Example
2024-10-15,Dinner Example,Food,40.00,CHF,-20.00,20.00
2024-10-16,Market Example,Food,30.00,ZZ,15.00,-15.00`;
  assertRejectsRow(() => parseSplitwise(bad, 'Alex Example'), 3);
});
