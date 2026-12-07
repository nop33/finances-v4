import type { IsoDate, YearMonth } from './dates.js';
import type { CategoryId, MerchantKey, TxId } from './ids.js';
import type { Cents } from './money.js';

export type ExcludeReason = 'transfer' | 'card-payment' | 'top-up' | 'other';
export type DecidedBy = 'ui' | 'agent';
export type FxStatus = 'ok' | 'fx_missing';
export type Tier = 'need' | 'want' | 'gifting' | 'savings';
export type CategoryKind = 'expense' | 'income';

export type Category = {
  id: CategoryId;
  group: string;
  leaf: string;
  tier: Tier;
  active: boolean;
  kind?: CategoryKind;
};

export type RawTransaction = {
  id: TxId;
  source: string;
  account: string;
  bookedOn: IsoDate;
  merchantRaw: string;
  merchantKey: MerchantKey;
  merchantKeyVersion: number;
  description?: string;
  original: { amount: Cents; currency: string };
  chf: { amount: Cents; fx: { rate: number; asOf: string } | null; status: FxStatus };
  kindHint?: string;
  pending: boolean;
};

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
  | 'fixed_changed'
  | 'payback_overdue';

export type Reason =
  | { t: 'memory'; merchantKey: MerchantKey; uses: number; category: CategoryId }
  | { t: 'memory'; merchantKey: MerchantKey; uses: number; exclude: ExcludeReason }
  | { t: 'rule'; pattern: string; category: CategoryId }
  | { t: 'exclude_rule'; label: string }
  | { t: 'own_account'; payee: string }
  | {
      t: 'self_transfer_pair';
      counterpartId: TxId;
      source: string;
      date: string;
      amount: Cents;
    }
  | { t: 'fixed_bill'; billId: string; expected: Cents; coversMonth?: YearMonth; paidLate?: boolean }
  | { t: 'splitwise_link'; txId: TxId }
  | { t: 'none' };

export type Suggestion = {
  verdict: SuggestionVerdict;
  confidence: number;
  reasons: Reason[];
  flags: Flag[];
};
