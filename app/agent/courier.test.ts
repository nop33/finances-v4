import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { ackSnapshot, backupSnapshot, SnapshotIntegrityError } from './courier.js';

const TOKEN = 't'.repeat(32);
const BYTES = Buffer.from('synthetic-sqlite-bytes');
const SHA = createHash('sha256').update(BYTES).digest('hex');

test('backupSnapshot verifies X-Snapshot-Sha256 and does not upload on mismatch', async () => {
  let uploaded = false;
  const fetchImpl: typeof fetch = async () =>
    new Response(BYTES, {
      status: 200,
      headers: { 'x-snapshot-sha256': 'a'.repeat(64) }
    });
  await assert.rejects(
    () =>
      backupSnapshot({
        origin: 'http://127.0.0.1:1',
        token: TOKEN,
        upload: async () => {
          uploaded = true;
          return 'drive:synthetic-nope';
        },
        fetch: fetchImpl
      }),
    SnapshotIntegrityError
  );
  assert.equal(uploaded, false);
});

test('backupSnapshot uploads then acks; the same sha is a no-op', async () => {
  let acks = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/agent/v1/snapshot') && (!init || init.method === undefined || init.method === 'GET')) {
      return new Response(BYTES, {
        status: 200,
        headers: { 'x-snapshot-sha256': SHA, 'content-type': 'application/vnd.sqlite3' }
      });
    }
    if (url.endsWith('/agent/v1/snapshot/ack')) {
      acks += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { sha256: string; drive_ref: string };
      assert.equal(body.sha256, SHA);
      return Response.json({
        status: acks === 1 ? 'acked' : 'noop',
        sha256: SHA,
        drive_ref: 'drive:synthetic-fixture-abc'
      });
    }
    throw new Error(`unexpected ${url}`);
  };

  const first = await backupSnapshot({
    origin: 'http://127.0.0.1:1/',
    token: TOKEN,
    upload: async (file) => {
      assert.equal(file.sha256, SHA);
      assert.deepEqual(Buffer.from(file.bytes), BYTES);
      return 'drive:synthetic-fixture-abc';
    },
    fetch: fetchImpl
  });
  assert.equal(first.status, 'acked');
  assert.equal(first.driveRef, 'drive:synthetic-fixture-abc');

  const second = await ackSnapshot(
    { origin: 'http://127.0.0.1:1', token: TOKEN, fetch: fetchImpl },
    SHA,
    'drive:synthetic-other'
  );
  assert.equal(second.status, 'noop');
  assert.equal(second.driveRef, 'drive:synthetic-fixture-abc');
});
