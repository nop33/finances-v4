import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ledgerHash } from '../domain/index.js';
import {
  buildMirror,
  expencesMirrorRow,
  ledgerMirrorRows,
  mirrorAckHash,
  sheetColumnOrder,
  toDomainLedgerLine,
  type ApiLedgerLine,
  type ApiMirrorView
} from './mirror.js';

function line(over: Partial<ApiLedgerLine> = {}): ApiLedgerLine {
  return {
    line_id: 'tx-cafe:0',
    month: '2026-10',
    date: '2026-10-12',
    source: 'neon',
    merchant: 'Cafe Example',
    category: 'coffee',
    amount_cents: 1250,
    tx_id: 'tx-cafe',
    reviewed: true,
    splitwise_adjustment: null,
    ...over
  };
}

test('sheetColumnOrder follows spreadsheet letters', () => {
  assert.deepEqual(sheetColumnOrder(['C', 'AA', 'B', 'C']), ['B', 'C', 'AA']);
});

test('ledger rows are date then line_id and use integer cents', () => {
  const rows = ledgerMirrorRows([
    line({ line_id: 'tx-b:0', date: '2026-10-12', merchant: 'Shop Example', amount_cents: 400 }),
    line({ line_id: 'tx-a:0', date: '2026-10-11', merchant: 'Cafe Example', amount_cents: 1250 })
  ]);
  assert.deepEqual(rows[0], ['2026-10-11', 'neon', 'Cafe Example', 1250, 'coffee', null, true]);
  assert.equal(rows[1]?.[3], 400);
  assert.ok(rows.every((row) => Number.isInteger(row[3])));
  assert.deepEqual(
    ledgerMirrorRows([
      line({ line_id: 'tx-b:0', date: '2026-10-12' }),
      line({ line_id: 'tx-a:0', date: '2026-10-11' })
    ]),
    ledgerMirrorRows([
      line({ line_id: 'tx-a:0', date: '2026-10-11' }),
      line({ line_id: 'tx-b:0', date: '2026-10-12' })
    ])
  );
});

test('expencesMirrorRow fills missing mapped columns with 0', () => {
  assert.deepEqual(expencesMirrorRow({ C: 1250, E: 400 }, ['C', 'D', 'E']), [1250, 0, 400]);
});

test('mirrorAckHash matches ledgerHash({ lines }) of the domain shape', async () => {
  const api = [
    line(),
    line({
      line_id: 'tx-dinner:0',
      date: '2026-10-18',
      merchant: 'Dinner Example',
      amount_cents: 4000,
      tx_id: 'tx-dinner',
      splitwise_adjustment: 1500
    })
  ];
  const expected = await ledgerHash({ lines: api.map(toDomainLedgerLine) });
  assert.equal(await mirrorAckHash(api), expected);
  assert.match(expected, /^[0-9a-f]{64}$/);
});

test('buildMirror is identical for the same month view', async () => {
  const view: ApiMirrorView = {
    hash: '',
    ledger_rows: {
      'tx-b:0': line({ line_id: 'tx-b:0', date: '2026-10-20', merchant: 'Shop Example', amount_cents: 400 }),
      'tx-a:0': line()
    },
    expences_row: { D: 0, C: 1250 }
  };
  const a = await buildMirror(view, ['C', 'D']);
  const b = await buildMirror(view, ['C', 'D']);
  assert.deepEqual(a, b);
  assert.deepEqual(a.expences, [1250, 0]);
  assert.equal(
    a.hash,
    await mirrorAckHash([view.ledger_rows['tx-a:0']!, view.ledger_rows['tx-b:0']!])
  );
});
