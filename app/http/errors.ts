import type { ServerResponse } from 'node:http';
import {
  CloseBlockedError,
  CloseDriftError,
  EmptyReopenReasonError,
  ExpectVersionError,
  type CloseBlocker
} from '../services/close.js';
import {
  ConflictError,
  MonthClosedError,
  MonthHasTransactionsError,
  MonthIsAggregateError,
  StaleRevisionError,
  UnknownCategoryError
} from '../store/index.js';
import { SchemaError } from './schemas.js';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type ErrorEnvelope = { error: { code: string; message: string; details?: unknown } };

function envelope(code: string, message: string, details?: unknown): ErrorEnvelope {
  const error: ErrorEnvelope['error'] = { code, message };
  if (details !== undefined) error.details = details;
  return { error };
}

function blockerJson(blocker: CloseBlocker): unknown {
  if (blocker.kind === 'no_coverage') {
    return { kind: blocker.kind, source: blocker.source, account: blocker.account };
  }
  if (blocker.kind === 'fixed_flag') {
    return { kind: blocker.kind, bill_id: blocker.billId, flag_kind: blocker.flagKind };
  }
  return { kind: blocker.kind, tx_id: blocker.txId };
}

function fromMessage(message: string): { status: number; code: string } | null {
  if (message.startsWith('invalid ') || message.startsWith('invalid')) {
    return { status: 400, code: 'invalid_request' };
  }
  if (message.includes('not found')) return { status: 404, code: 'not_found' };
  if (message === 'empty merchant') return { status: 400, code: 'invalid_request' };
  if (message.includes('must sum')) return { status: 400, code: 'invalid_request' };
  if (message.startsWith('invalid ack kind')) return { status: 400, code: 'invalid_request' };
  return null;
}

export function mapError(err: unknown): { status: number; body: ErrorEnvelope } {
  if (err instanceof HttpError) {
    return { status: err.status, body: envelope(err.code, err.message, err.details) };
  }
  if (err instanceof SchemaError) {
    return {
      status: 400,
      body: envelope('invalid_body', err.message, { issues: err.issues })
    };
  }
  if (err instanceof MonthClosedError) {
    return {
      status: 409,
      body: envelope(err.code, err.message, { ym: err.ym })
    };
  }
  if (err instanceof MonthHasTransactionsError || err instanceof MonthIsAggregateError) {
    return {
      status: 409,
      body: envelope(err.code, err.message, { ym: err.ym })
    };
  }
  if (err instanceof UnknownCategoryError) {
    return {
      status: 400,
      body: envelope(err.code, err.message, { unknown: err.unknown })
    };
  }
  if (err instanceof CloseBlockedError) {
    return {
      status: 409,
      body: envelope(err.code, err.message, { blockers: err.blockers.map(blockerJson) })
    };
  }
  if (err instanceof CloseDriftError) {
    return {
      status: 409,
      body: envelope(err.code, err.message, {
        ym: err.ym,
        stored_hash: err.storedHash,
        computed_hash: err.computedHash
      })
    };
  }
  if (err instanceof ExpectVersionError) {
    return {
      status: 409,
      body: envelope(err.code, err.message, {
        ym: err.ym,
        expected: err.expected,
        actual: err.actual
      })
    };
  }
  if (err instanceof StaleRevisionError) {
    return {
      status: 409,
      body: envelope('expect_version', err.message, {
        tx_id: err.txId,
        expected_rev: err.expectedRev
      })
    };
  }
  if (err instanceof EmptyReopenReasonError) {
    return { status: 400, body: envelope(err.code, err.message) };
  }
  if (err instanceof ConflictError) {
    return { status: 409, body: envelope('conflict', err.message) };
  }
  if (err instanceof Error) {
    const mapped = fromMessage(err.message);
    if (mapped) return { status: mapped.status, body: envelope(mapped.code, err.message) };
  }
  return { status: 500, body: envelope('internal', 'internal error') };
}

export function sendError(res: ServerResponse, err: unknown): void {
  if (res.headersSent) return;
  const mapped = mapError(err);
  const payload = JSON.stringify(mapped.body);
  res.writeHead(mapped.status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload)
  });
  res.end(payload);
}
