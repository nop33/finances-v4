export type Source = 'cembra' | 'swisscard' | 'neon' | 'revolut' | 'sbb' | 'splitwise';

export type KindHint = 'expense' | 'transfer' | 'income' | 'card-payment' | 'top-up' | 'exchange';

export type ParsedRow = {
  date: string;
  source: Source;
  account: string;
  merchantRaw: string;
  description: string;
  originalAmountCents: number;
  originalCurrency: string;
  kindHint?: KindHint;
  pending: boolean;
  fingerprint: string;
};

export type DraftRow = {
  row: number;
  date: string;
  source: Source;
  account: string;
  merchantRaw: string;
  description: string;
  originalAmountCents: number;
  originalCurrency: string;
  kindHint?: KindHint;
  pending?: boolean;
};

export type ParseOptions = {
  filename?: string;
  me?: string;
};
