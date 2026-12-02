import type { Cents } from './money.js';
import type { CategoryId, MerchantKey, TxId } from './ids.js';

export type ExcludeReason = 'transfer' | 'card-payment' | 'top-up' | 'other';
export type DecidedBy = 'ui' | 'agent';
export type FxStatus = 'ok' | 'fx_missing';

export type Verdict =
  | { type: 'category'; category: CategoryId }
  | { type: 'split'; parts: Array<{ category: CategoryId; amount: Cents }> }
  | { type: 'exclude'; reason: ExcludeReason };

export type SuggestionVerdict = Verdict | { type: 'none' };

export type Decision = {
  txId: TxId;
  verdict: Verdict;
  note?: string;
  rememberMerchant: boolean;
  decidedAt: string;
  decidedBy: DecidedBy;
  rev: number;
};

export type Flag =
  | 'new_merchant'
  | 'unusual_amount'
  | 'near_duplicate'
  | 'fx_missing'
  | 'fixed_changed';

export type Reason =
  | { t: 'memory'; merchantKey: MerchantKey; uses: number; category: CategoryId }
  | { t: 'memory'; merchantKey: MerchantKey; uses: number; exclude: ExcludeReason }
  | { t: 'rule'; pattern: string; category: CategoryId }
  | { t: 'exclude_rule'; label: string }
  | { t: 'fixed_bill'; billId: string; expected: Cents }
  | { t: 'splitwise_link'; txId: TxId }
  | { t: 'none' };

export type Suggestion = {
  verdict: SuggestionVerdict;
  confidence: number;
  reasons: Reason[];
  flags: Flag[];
};
