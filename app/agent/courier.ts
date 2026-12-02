import { createHash } from 'node:crypto';

export type SnapshotBytes = {
  bytes: Uint8Array;
  sha256: string;
};

export type UploadFn = (file: SnapshotBytes) => Promise<string>;

export type CourierOpts = {
  origin: string;
  token: string;
  upload: UploadFn;
  fetch?: typeof fetch;
};

export type SnapshotAckResult = {
  sha256: string;
  driveRef: string;
  status: 'acked' | 'noop';
};

export class SnapshotIntegrityError extends Error {
  readonly header: string | null;
  readonly computed: string;

  constructor(header: string | null, computed: string) {
    super('snapshot sha256 mismatch');
    this.name = 'SnapshotIntegrityError';
    this.header = header;
    this.computed = computed;
  }
}

export class CourierHttpError extends Error {
  readonly status: number;
  readonly path: string;

  constructor(status: number, path: string, message: string) {
    super(message);
    this.name = 'CourierHttpError';
    this.status = status;
    this.path = path;
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function originOf(origin: string): string {
  return origin.replace(/\/+$/, '');
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export async function backupSnapshot(opts: CourierOpts): Promise<SnapshotAckResult> {
  const origin = originOf(opts.origin);
  const fetchFn = opts.fetch ?? fetch;
  const headers = {
    authorization: `Bearer ${opts.token}`,
    connection: 'close'
  };

  const snap = await fetchFn(`${origin}/agent/v1/snapshot`, { headers });
  if (!snap.ok) {
    throw new CourierHttpError(snap.status, '/agent/v1/snapshot', `GET snapshot HTTP ${snap.status}`);
  }
  const bytes = new Uint8Array(await snap.arrayBuffer());
  const computed = sha256Hex(bytes);
  const header = snap.headers.get('x-snapshot-sha256');
  if (!header || header.toLowerCase() !== computed) {
    throw new SnapshotIntegrityError(header, computed);
  }

  const file: SnapshotBytes = { bytes, sha256: computed };
  const driveRef = await opts.upload(file);
  return ackSnapshot({ ...opts, origin, fetch: fetchFn }, computed, driveRef);
}

export async function ackSnapshot(
  opts: Pick<CourierOpts, 'origin' | 'token' | 'fetch'>,
  sha256: string,
  driveRef: string
): Promise<SnapshotAckResult> {
  const fetchFn = opts.fetch ?? fetch;
  const res = await fetchFn(`${originOf(opts.origin)}/agent/v1/snapshot/ack`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${opts.token}`,
      'content-type': 'application/json',
      connection: 'close'
    },
    body: JSON.stringify({ sha256, drive_ref: driveRef })
  });
  if (!res.ok) {
    throw new CourierHttpError(res.status, '/agent/v1/snapshot/ack', `PUT snapshot ack HTTP ${res.status}`);
  }
  const json = (await readJson(res)) as { status?: string; sha256?: string; drive_ref?: string };
  return {
    sha256: json.sha256 ?? sha256,
    driveRef: json.drive_ref ?? driveRef,
    status: json.status === 'noop' ? 'noop' : 'acked'
  };
}
