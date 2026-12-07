export type Migration = { id: number; name: string; sql: string };

export const MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: '0001_init',
    sql: `
CREATE TABLE IF NOT EXISTS category (
  id TEXT PRIMARY KEY,
  "group" TEXT NOT NULL,
  leaf TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('need', 'want', 'gifting', 'savings')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sheet_column TEXT
);

CREATE TABLE IF NOT EXISTS fx_rate (
  date TEXT NOT NULL,
  currency TEXT NOT NULL,
  rate_from_chf REAL NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (date, currency)
);

CREATE TABLE IF NOT EXISTS month (
  ym TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('transactional', 'aggregate')),
  state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
  current_version INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS import_batch (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  account TEXT NOT NULL,
  file_name TEXT NOT NULL,
  received_at TEXT NOT NULL,
  min_date TEXT,
  max_date TEXT,
  row_count INTEGER NOT NULL,
  parse_report TEXT
);

CREATE TABLE IF NOT EXISTS raw_transaction (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  account TEXT NOT NULL,
  booked_on TEXT NOT NULL,
  merchant_raw TEXT NOT NULL,
  merchant_key TEXT NOT NULL,
  merchant_key_version INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  original_amount_cents INTEGER NOT NULL,
  original_currency TEXT NOT NULL,
  chf_amount_cents INTEGER NOT NULL,
  fx_status TEXT NOT NULL CHECK (fx_status IN ('ok', 'fx_missing')),
  fx_rate REAL,
  fx_as_of TEXT,
  kind_hint TEXT,
  pending INTEGER NOT NULL DEFAULT 0 CHECK (pending IN (0, 1)),
  batch_id TEXT REFERENCES import_batch(id),
  entered_by TEXT NOT NULL CHECK (entered_by IN ('import', 'manual'))
);

CREATE TABLE IF NOT EXISTS decision (
  tx_id TEXT PRIMARY KEY REFERENCES raw_transaction(id),
  amount_cents INTEGER NOT NULL,
  verdict_type TEXT NOT NULL CHECK (verdict_type IN ('category', 'split', 'exclude')),
  category_id TEXT REFERENCES category(id),
  exclude_reason TEXT CHECK (exclude_reason IS NULL OR exclude_reason IN ('transfer', 'card-payment', 'top-up', 'other')),
  note TEXT,
  remember_merchant INTEGER NOT NULL DEFAULT 1 CHECK (remember_merchant IN (0, 1)),
  decided_at TEXT NOT NULL,
  decided_by TEXT NOT NULL CHECK (decided_by IN ('ui', 'agent')),
  rev INTEGER NOT NULL DEFAULT 0,
  CHECK (
    (verdict_type = 'category' AND category_id IS NOT NULL AND exclude_reason IS NULL)
    OR (verdict_type = 'split' AND category_id IS NULL AND exclude_reason IS NULL)
    OR (verdict_type = 'exclude' AND category_id IS NULL AND exclude_reason IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS decision_split (
  decision_id TEXT NOT NULL REFERENCES decision(tx_id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  category_id TEXT NOT NULL REFERENCES category(id),
  amount_cents INTEGER NOT NULL,
  PRIMARY KEY (decision_id, position)
);

CREATE TRIGGER IF NOT EXISTS decision_split_sum_insert
AFTER INSERT ON decision
WHEN NEW.verdict_type = 'split'
BEGIN
  SELECT RAISE(ABORT, 'decision_split sum must equal decision amount')
  WHERE COALESCE((SELECT SUM(amount_cents) FROM decision_split WHERE decision_id = NEW.tx_id), 0)
        != NEW.amount_cents;
END;

CREATE TRIGGER IF NOT EXISTS decision_split_sum_update
AFTER UPDATE ON decision
WHEN NEW.verdict_type = 'split'
BEGIN
  SELECT RAISE(ABORT, 'decision_split sum must equal decision amount')
  WHERE COALESCE((SELECT SUM(amount_cents) FROM decision_split WHERE decision_id = NEW.tx_id), 0)
        != NEW.amount_cents;
END;
`
  },
  {
    id: 2,
    name: '0002_import_batch_date',
    sql: `
CREATE TABLE IF NOT EXISTS import_batch_date (
  batch_id TEXT NOT NULL REFERENCES import_batch(id),
  date TEXT NOT NULL,
  PRIMARY KEY (batch_id, date)
);
`
  },
  {
    id: 3,
    name: '0003_rules',
    sql: `
CREATE TABLE IF NOT EXISTS exclude_rule (
  id TEXT PRIMARY KEY,
  pattern TEXT NOT NULL,
  label TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('transfer', 'card-payment', 'top-up', 'other')),
  match_mode TEXT NOT NULL DEFAULT 'contains' CHECK (match_mode IN ('contains', 'exact'))
);

CREATE TABLE IF NOT EXISTS categorisation_rule (
  id TEXT PRIMARY KEY,
  pattern TEXT NOT NULL UNIQUE,
  category_id TEXT NOT NULL REFERENCES category(id),
  description TEXT
);
`
  },
  {
    id: 4,
    name: '0004_fixed',
    sql: `
CREATE TABLE IF NOT EXISTS fixed_bill (
  bill_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  effective_from TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  category_id TEXT NOT NULL REFERENCES category(id),
  label TEXT NOT NULL,
  period_months INTEGER NOT NULL DEFAULT 1 CHECK (period_months BETWEEN 1 AND 12),
  renewal_month INTEGER CHECK (renewal_month IS NULL OR (renewal_month BETWEEN 1 AND 12)),
  merchant_patterns TEXT NOT NULL DEFAULT '[]',
  cover_any_amount INTEGER NOT NULL DEFAULT 0 CHECK (cover_any_amount IN (0, 1)),
  share_of INTEGER NOT NULL DEFAULT 0 CHECK (share_of IN (0, 1)),
  ended INTEGER NOT NULL DEFAULT 0 CHECK (ended IN (0, 1)),
  PRIMARY KEY (bill_id, version),
  CHECK (period_months = 1 OR renewal_month IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS fixed_ack (
  month TEXT NOT NULL,
  bill_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('missing', 'fixed_changed')),
  decided_at TEXT NOT NULL,
      PRIMARY KEY (month, bill_id, kind)
);
`
  },
  {
    id: 5,
    name: '0005_aggregate',
    sql: `
CREATE TABLE IF NOT EXISTS aggregate_month (
  ym TEXT NOT NULL REFERENCES month(ym),
  category_id TEXT NOT NULL REFERENCES category(id),
  amount_cents INTEGER NOT NULL,
  PRIMARY KEY (ym, category_id)
);

CREATE TRIGGER IF NOT EXISTS aggregate_month_kind_insert
BEFORE INSERT ON aggregate_month
BEGIN
  SELECT RAISE(ABORT, 'aggregate_month requires month.kind = aggregate')
  WHERE (SELECT kind FROM month WHERE ym = NEW.ym) IS NOT 'aggregate';
END;

CREATE TRIGGER IF NOT EXISTS aggregate_month_kind_update
BEFORE UPDATE ON aggregate_month
BEGIN
  SELECT RAISE(ABORT, 'aggregate_month requires month.kind = aggregate')
  WHERE (SELECT kind FROM month WHERE ym = NEW.ym) IS NOT 'aggregate';
END;

CREATE TRIGGER IF NOT EXISTS month_kind_immutable
BEFORE UPDATE OF kind ON month
BEGIN
  SELECT RAISE(ABORT, 'month kind cannot change')
  WHERE OLD.kind != NEW.kind;
END;
`
  },
  {
    id: 6,
    name: '0006_close',
    sql: `
CREATE TABLE IF NOT EXISTS month_close (
  ym TEXT NOT NULL REFERENCES month(ym),
  version INTEGER NOT NULL,
  closed_at TEXT NOT NULL,
  ledger_hash TEXT NOT NULL,
  total INTEGER NOT NULL,
  line_count INTEGER NOT NULL,
  reopened_at TEXT,
  reopen_reason TEXT,
  PRIMARY KEY (ym, version)
);
`
  },
  {
    id: 7,
    name: '0007_mirror_ack',
    sql: `
CREATE TABLE IF NOT EXISTS mirror_ack (
  ym TEXT PRIMARY KEY REFERENCES month(ym),
  version INTEGER NOT NULL,
  hash TEXT NOT NULL,
  acked_at TEXT NOT NULL
);
`
  },
  {
    id: 8,
    name: '0008_snapshot',
    sql: `
CREATE TABLE IF NOT EXISTS snapshot_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('nightly', 'agent')),
  path TEXT
);

CREATE TABLE IF NOT EXISTS snapshot_ack (
  sha256 TEXT PRIMARY KEY,
  drive_ref TEXT NOT NULL,
  acked_at TEXT NOT NULL
);
`
  },
  {
    id: 9,
    name: '0009_aggregate_meta',
    sql: `
CREATE TABLE IF NOT EXISTS aggregate_meta (
  ym TEXT PRIMARY KEY REFERENCES month(ym),
  note TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS aggregate_change (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ym TEXT NOT NULL REFERENCES month(ym),
  recorded_at TEXT NOT NULL,
  note TEXT,
  categories_json TEXT NOT NULL
);

INSERT INTO aggregate_meta (ym, note, updated_at)
SELECT ym, NULL, datetime('now')
FROM (
  SELECT DISTINCT ym FROM aggregate_month
)
WHERE ym NOT IN (SELECT ym FROM aggregate_meta);

CREATE TRIGGER IF NOT EXISTS raw_transaction_not_aggregate_insert
BEFORE INSERT ON raw_transaction
BEGIN
  SELECT RAISE(ABORT, 'month_is_aggregate')
  WHERE (SELECT kind FROM month WHERE ym = substr(NEW.booked_on, 1, 7)) IS 'aggregate';
END;

CREATE TRIGGER IF NOT EXISTS raw_transaction_not_aggregate_update
BEFORE UPDATE OF booked_on ON raw_transaction
BEGIN
  SELECT RAISE(ABORT, 'month_is_aggregate')
  WHERE (SELECT kind FROM month WHERE ym = substr(NEW.booked_on, 1, 7)) IS 'aggregate';
END;

CREATE TRIGGER IF NOT EXISTS aggregate_month_no_raw_insert
BEFORE INSERT ON aggregate_month
BEGIN
  SELECT RAISE(ABORT, 'month_has_transactions')
  WHERE EXISTS (
    SELECT 1 FROM raw_transaction WHERE substr(booked_on, 1, 7) = NEW.ym
  );
END;
`
  },
  {
    id: 10,
    name: '0010_payback',
    sql: `
INSERT OR IGNORE INTO category (id, "group", leaf, tier, active, sheet_column)
VALUES ('Exclude/Paid-for-someone', 'Exclude', 'Paid for someone', 'want', 1, NULL);

CREATE TABLE IF NOT EXISTS payback_link (
  id TEXT PRIMARY KEY,
  repayment_tx_id TEXT NOT NULL REFERENCES raw_transaction(id) ON DELETE CASCADE,
  outflow_tx_id TEXT NOT NULL REFERENCES raw_transaction(id) ON DELETE CASCADE,
  outflow_part INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  created_at TEXT NOT NULL,
  UNIQUE (repayment_tx_id, outflow_tx_id, outflow_part)
);
`
  },
  {
    id: 11,
    name: '0011_user_leaves',
    sql: `
ALTER TABLE category ADD COLUMN user_created INTEGER NOT NULL DEFAULT 0 CHECK (user_created IN (0, 1));

CREATE UNIQUE INDEX IF NOT EXISTS category_group_leaf_ci ON category ("group", lower(leaf));
`
  },
  {
    id: 12,
    name: '0012_non_spend',
    sql: `
INSERT OR IGNORE INTO category (id, "group", leaf, tier, active, sheet_column)
VALUES
  ('Exclude/Self-transfer', 'Exclude', 'Self transfer', 'want', 1, NULL),
  ('Exclude/Ignore', 'Exclude', 'Ignore', 'want', 1, NULL);

UPDATE decision
SET
  verdict_type = 'category',
  category_id = CASE
    WHEN exclude_reason IN ('transfer', 'card-payment', 'top-up') THEN 'Exclude/Self-transfer'
    ELSE 'Exclude/Ignore'
  END,
  exclude_reason = NULL
WHERE verdict_type = 'exclude';

CREATE TABLE IF NOT EXISTS self_transfer_link (
  id TEXT PRIMARY KEY,
  a TEXT NOT NULL REFERENCES raw_transaction(id),
  b TEXT NOT NULL REFERENCES raw_transaction(id),
  suppressed INTEGER NOT NULL DEFAULT 0 CHECK (suppressed IN (0, 1)),
  created_at TEXT NOT NULL,
  CHECK (a < b)
);

CREATE UNIQUE INDEX IF NOT EXISTS self_transfer_link_pair ON self_transfer_link (a, b);
`
  },
  {
    id: 13,
    name: '0013_bills_lifecycle',
    sql: `
CREATE TABLE IF NOT EXISTS fixed_bill_v13 (
  bill_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  effective_from TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  category_id TEXT NOT NULL REFERENCES category(id),
  label TEXT NOT NULL,
  period_months INTEGER NOT NULL DEFAULT 1 CHECK (period_months BETWEEN 1 AND 60),
  renewal_month INTEGER CHECK (renewal_month IS NULL OR (renewal_month BETWEEN 1 AND 12)),
  next_renewal TEXT,
  bill_group TEXT NOT NULL DEFAULT 'bills' CHECK (bill_group IN ('bills', 'apps', 'commitments')),
  merchant_patterns TEXT NOT NULL DEFAULT '[]',
  cover_any_amount INTEGER NOT NULL DEFAULT 0 CHECK (cover_any_amount IN (0, 1)),
  share_of INTEGER NOT NULL DEFAULT 0 CHECK (share_of IN (0, 1)),
  share_numerator INTEGER NOT NULL DEFAULT 1 CHECK (share_numerator >= 1),
  share_denominator INTEGER NOT NULL DEFAULT 1 CHECK (share_denominator >= 1),
  cancelled_on TEXT,
  ends_on TEXT,
  ended INTEGER NOT NULL DEFAULT 0 CHECK (ended IN (0, 1)),
  PRIMARY KEY (bill_id, version),
  CHECK (period_months = 1 OR renewal_month IS NOT NULL OR next_renewal IS NOT NULL),
  CHECK (share_numerator <= share_denominator)
);

INSERT INTO fixed_bill_v13 (
  bill_id, version, effective_from, amount_cents, category_id, label,
  period_months, renewal_month, next_renewal, bill_group, merchant_patterns,
  cover_any_amount, share_of, share_numerator, share_denominator,
  cancelled_on, ends_on, ended
)
SELECT
  bill_id, version, effective_from, amount_cents, category_id, label,
  period_months, renewal_month, NULL, 'bills', merchant_patterns,
  cover_any_amount, share_of, 1, 1,
  NULL, NULL, ended
FROM fixed_bill;

DROP TABLE fixed_bill;
ALTER TABLE fixed_bill_v13 RENAME TO fixed_bill;
`
  },
  {
    id: 14,
    name: '0014_bill_paid_back',
    sql: `
ALTER TABLE fixed_bill ADD COLUMN paid_back_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_back_cents >= 0);
`
  },
  {
    id: 15,
    name: '0015_income',
    sql: `
ALTER TABLE category ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'income'));

INSERT OR IGNORE INTO category (id, "group", leaf, tier, active, sheet_column, kind)
VALUES
  ('Income/Salary', 'Income', 'Salary', 'want', 1, NULL, 'income'),
  ('Income/Cashback-rewards', 'Income', 'Cashback/rewards', 'want', 1, NULL, 'income'),
  ('Income/Sign-up-bonuses', 'Income', 'Sign-up bonuses', 'want', 1, NULL, 'income'),
  ('Income/Other-income', 'Income', 'Other income', 'want', 1, NULL, 'income');
`
  }
];

export const SCHEMA_VERSION = MIGRATIONS.reduce((max, row) => Math.max(max, row.id), 0);
