export const MONTH_CLOSED = 'month_closed';

export type QueueMode = 'full' | 'open';

export type Money = { amount_cents: number; currency: string };

export type MonthRow = {
  ym: string;
  state: 'open' | 'closed';
  kind: string | null;
  decided: number;
  total: number;
  needs_attention: number;
};

export type Category = {
  id: string;
  group: string;
  leaf: string;
  tier: string;
  active: boolean;
  sheet_column: string | null;
  user_created?: boolean;
};

export type VerdictJson =
  | { type: 'none' }
  | { type: 'category'; category: string }
  | { type: 'exclude'; reason: string }
  | { type: 'split'; parts: Array<{ category: string } & Money> };

export type DecisionJson = {
  tx_id: string;
  verdict: Exclude<VerdictJson, { type: 'none' }>;
  note: string | null;
  remember_merchant: boolean;
  decided_at: string;
  decided_by: string;
  rev: number;
};

export type TxJson = {
  id: string;
  source: string;
  account: string;
  booked_on: string;
  merchant_raw: string;
  merchant_key: string;
  description: string | null;
  original: Money;
  chf: Money & { fx: { rate: number; asOf: string } | null; status: string };
  pending: boolean;
  entered_by: string;
};

export type SuggestionJson = {
  verdict: VerdictJson;
  confidence: number;
  reasons: unknown[];
  flags: string[];
};

export type PaybackLinkJson = {
  id: string;
  repayment_tx_id: string;
  outflow_tx_id: string;
  outflow_part: number;
  amount_cents: number;
};

export type PaybackJson = {
  role: 'outflow' | 'repayment';
  status: 'paid_back' | 'waiting' | null;
  owed_cents: number;
  linked_cents: number;
  overdue: boolean;
  links: PaybackLinkJson[];
};

export type PaybackCandidateJson = {
  tx: TxJson;
  remaining_cents: number;
  outflow_part?: number;
};

export type SelfTransferJson = {
  linked: boolean;
  counterpart: {
    id: string;
    source: string;
    account: string;
    booked_on: string;
    merchant_raw: string;
    amount_cents: number;
  };
};

export type TxCardJson = {
  kind: 'tx';
  tx: TxJson;
  suggestion: SuggestionJson;
  decision: DecisionJson | null;
  needs_attention?: boolean;
  explanation: string;
  payback?: PaybackJson | null;
  self_transfer?: SelfTransferJson | null;
};

export type FlagCardJson = {
  kind: 'fixed_flag';
  month: string;
  bill_id: string;
  flag_kind: 'missing' | 'fixed_changed';
  category?: string | null;
  needs_attention?: boolean;
  ack: { month: string; bill_id: string; kind: string; decided_at: string | null } | null;
};

export type CardJson = TxCardJson | FlagCardJson;

export type DecisionBody = {
  tx_id: string;
  expected_rev: number;
  verdict:
    | { type: 'category'; category: string }
    | { type: 'exclude'; reason: 'transfer' | 'card-payment' | 'top-up' | 'other' }
    | { type: 'split'; even: { a: string; b: string } }
    | { type: 'split'; parts: Array<{ category: string; amount_cents: number }> };
  note?: string;
  remember?: boolean;
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function isMonthClosedError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === MONTH_CLOSED;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let json: unknown;
  try {
    json = text === '' ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const error =
      json && typeof json === 'object' && 'error' in json
        ? (json as { error: { code?: string; message?: string } }).error
        : undefined;
    throw new ApiError(res.status, error?.code ?? 'error', error?.message ?? (text || res.statusText));
  }
  return json as T;
}

export function listMonths(): Promise<{ months: MonthRow[] }> {
  return request('/ui/v1/months');
}

export function getQueue(ym: string, mode: QueueMode): Promise<{ cards: CardJson[] }> {
  return request(`/ui/v1/months/${encodeURIComponent(ym)}/queue?mode=${mode}`);
}

export function listCategories(): Promise<{ categories: Category[] }> {
  return request('/ui/v1/categories');
}

export function createCategory(body: { group: string; leaf: string }): Promise<{ category: Category }> {
  return request('/ui/v1/categories', { method: 'POST', body: JSON.stringify(body) });
}

export function postDecision(body: DecisionBody): Promise<{ decision: DecisionJson }> {
  return request('/ui/v1/decisions', { method: 'POST', body: JSON.stringify(body) });
}

export function undoDecision(txId: string, expectedRev: number): Promise<{ ok: true }> {
  return request(`/ui/v1/decisions/${encodeURIComponent(txId)}/undo`, {
    method: 'POST',
    body: JSON.stringify({ expected_rev: expectedRev })
  });
}

export function unlinkSelfTransfer(txId: string): Promise<{ ok: true }> {
  return request('/ui/v1/self-transfers/unlink', {
    method: 'POST',
    body: JSON.stringify({ tx_id: txId })
  });
}

export function addManualEntry(body: {
  booked_on: string;
  merchant_raw: string;
  amount_cents: number;
  source?: string;
  account?: string;
  description?: string;
  currency?: string;
  kind_hint?: string;
}): Promise<{ transaction: TxJson }> {
  return request('/ui/v1/manual-entries', { method: 'POST', body: JSON.stringify(body) });
}

export function listPaybackCandidates(
  txId: string
): Promise<{ role: 'outflow' | 'repayment'; candidates: PaybackCandidateJson[] }> {
  return request(`/ui/v1/paybacks/candidates/${encodeURIComponent(txId)}`);
}

export function postPayback(body: {
  repayment_tx_id: string;
  outflow_tx_id: string;
  outflow_part?: number;
  amount_cents?: number;
}): Promise<{ link: PaybackLinkJson }> {
  return request('/ui/v1/paybacks', { method: 'POST', body: JSON.stringify(body) });
}

export function deletePayback(id: string): Promise<{ ok: true }> {
  return request(`/ui/v1/paybacks/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function convertToGift(body: {
  tx_id: string;
  expected_rev: number;
  part?: number;
}): Promise<{ decision: DecisionJson }> {
  return request('/ui/v1/gift', { method: 'POST', body: JSON.stringify(body) });
}

export function ackFlag(body: {
  month: string;
  bill_id: string;
  kind: 'missing' | 'fixed_changed';
}): Promise<{ ack: FlagCardJson['ack'] }> {
  return request('/ui/v1/acks', { method: 'POST', body: JSON.stringify(body) });
}
