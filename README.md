# Finances v4

Personal monthly expense tracker for Zürich. Imports transactions from Swiss banks into SQLite, converts foreign currencies at historical rates, and provides a foundation for expense categorization and monthly close workflows.

## Status

This is the v4 feature set with auto-categorisation. It parses bank exports, converts currencies, stores transactions, and automatically categorises them using merchant memory and rules.

## Features

- **Parsing**: Reads bank CSV/XLSX exports, normalizes dates and amounts
- **FX conversion**: Fetches historical rates from frankfurter.app for the transaction date, caches them in SQLite
- **Stable IDs**: Includes file row index and occurrence count to keep same-day duplicate purchases distinct
- **Idempotent imports**: Re-importing the same file updates existing records by ID
- **Import coverage**: Each bank import records the file, date range, and distinct row dates so a statement spill-over does not count as the previous month
- **Category map**: Loads expense categories from your local config with group, leaf name, column letter, and tier
- **Auto-categorisation**: Assigns categories using merchant memory (learned from corrections) and user-defined rules
- **Anomaly detection**: Flags new merchants, unusual amounts, possible duplicates, and unconverted FX
- **Merchant normalisation**: Strips payment processor prefixes (SumUp, Zettle, PayPal), card numbers, and city suffixes

## Supported banks

- **Cembra** (two cards): comma CSV with columns `Account number`, `Credit Card`, `Booking date`, `Merchant`, `Description`, `Type`, `Amount (CHF)`
- **Swisscard** (two cards): comma CSV with columns `Transaction date`, `Merchant`, `Card number`, `Currency`, `Amount`, `Debit/Credit`
- **Neon**: semicolon CSV with quoted headers `"Date";"Amount";...`. Amounts are already in CHF.
- **Revolut**: comma CSV or XLSX with columns `Type`, `Started Date`, `Completed Date`, `Description`, `Amount`, `Fee`, `Currency`, `State`. A non-zero `Fee` is imported as its own row (categorised with `REVOLUT_FEE_CATEGORY` when set), not folded into the charge.

Files are auto-detected by their header format.

## Setup

### 1. Install dependencies

```bash
npm install
npm run build
```

### 2. Create category configuration

Extract your Google Sheet's header rows to a local JSON file. The file should contain the two header rows (group and leaf names) plus tier assignments.

**How to extract from Google Sheets:**

1. Export the Expences tab as CSV or use the Sheets API to read rows 1-2
2. Convert to the following JSON structure:

```json
{
  "columns": [
    {"column": "A", "header": "Year", "group": null, "role": "year"},
    {"column": "B", "header": "Date", "group": null, "role": "month_date"},
    {"column": "C", "header": "Category1", "group": "Group1", "role": "leaf_category"},
    {"column": "D", "header": "Category2", "group": "Group1", "role": "leaf_category"}
  ],
  "tierGroups": {
    "need": ["Group1", "Group2"],
    "want": ["Group3"],
    "gifting": ["Group4"],
    "savings": ["Group5"]
  }
}
```

3. Save to `./data/expences-columns.json` (or another path set via `CATEGORY_CONFIG` env var)

**Important:** This file contains your personal category names and is gitignored. Never commit it.

If the file is missing, the CLI will fail with a clear error message explaining how to create it.

## What it does

- **Parsing**: Reads bank CSV/XLSX exports, normalizes dates and amounts
- **FX conversion**: Fetches historical rates from frankfurter.app for the transaction date, caches them in SQLite. Unconverted amounts stay flagged and are never silently treated as CHF.
- **Stable IDs**: Includes file row index and occurrence count to keep same-day duplicate purchases distinct
- **Idempotent imports**: Re-importing the same file updates existing records by ID
- **Category map**: Loads expense categories from your local config with group, leaf name, column letter, and tier (need/want/gifting/savings)
- **Auto-categorisation**: Categorises transactions using:
  - **Merchant memory** (priority 1): Learned from user corrections, with smart merchant normalisation
  - **User rules** (priority 2): Pattern-based rules stored in SQLite
  - **Unknown** (priority 3): Uncategorised transactions flagged for review
- **Merchant normalisation**: Strips payment processor prefixes (SumUp*/Zettle*/PayPal*), card numbers, asterisks, and city suffixes (Zurich/ZH/CH)
- **Anomaly detection**: Each transaction is checked for:
  - **New merchant**: Never seen before
  - **Unusual amount**: More than 2 standard deviations from this merchant's history (requires ≥3 past transactions)
  - **Possible duplicate**: Same merchant and amount within 7 days (but NOT same-day identical, which are legitimate)
  - **Unconverted FX**: Foreign currency without an FX rate

## CLI

```bash
npm run build
node dist/cli.js import exports/cembra.csv exports/neon.csv
node dist/cli.js categorise --month 2024-10
node dist/cli.js list --month 2024-10
node dist/cli.js correct <txId> Meals/Snacks
node dist/cli.js ledger --month 2024-10 --out /tmp/2024-10-ledger.csv
node dist/cli.js expences-row --month 2024-10 --out /tmp/2024-10-expences.json
node dist/cli.js summary --month 2024-10
```

### Commands

- **import** `[--month YYYY-MM]`: Import one or more transaction files. Each import records the file, min/max row date, and distinct bank-row dates. Optional `--month` stores the statement month those files belong to.
- **categorise --month YYYY-MM**: Auto-categorise all unreviewed transactions for the specified month
- **list --month YYYY-MM**: List all transactions for the specified month
- **correct <txId> <category>**: Manually correct a transaction's category, teaching merchant memory for future similar transactions
- **exclude-apply --month YYYY-MM [--dry-run]**: Apply exclude-rules to a month. `--dry-run` prints every matching reason (kind and each rule) per row and does not write. The summary is `N match, already excluded: N, would newly exclude: N` so rows excluded at import are not reported as "would exclude 0". Optional rule fields: `source` (bank), `direction` (`in`/`out` by sign), `match: "exact"` (whole merchant). Existing substring rules stay the same. Own-account top-ups are excluded on the sending bank (`source` + `direction: "out"` + exact merchant), not on the receiving Revolut top-up.
- **fixed unlink <txId>** / **fixed relink <txId>**: Mark a bank charge as not a bill payment, or allow `fixed apply` to cover it again. Stored as `fixed_override` like `exclude_override`.
- **ledger --month YYYY-MM --out file.csv**: Counted (non-excluded, not covered-by-bill) transactions as CSV. Splits become one row per part. Columns: date, source, merchant, amount, category, splitwise_adjustment, reviewed. Sorted by date then id. A bank charge whose merchant tokens overlap a Splitwise row within ±31 days, with `|share| <= charge`, gets that share in `splitwise_adjustment` (each Splitwise row links at most once). Linking is display-only and does not change totals. Displayed amounts use largest-remainder rounding so they sum to the month total.
- **expences-row --month YYYY-MM --out file.json [--allow-uncategorised]**: One monthly Expences row from `CATEGORY_CONFIG` leaf columns (letters C–CL). JSON `{month, cells, unmapped, total, cellsSum}`. Every mapped column is present (0 if no spend). Categories with spend but no column are listed in `unmapped`. Cell and unmapped amounts use largest-remainder rounding so they sum to the month total. Formula columns are not written. Warns with the uncategorised total and count, and exits non-zero unless `--allow-uncategorised` is passed.
- **summary --month YYYY-MM**: Total, top 5 categories, flagged row count (`fixedChanged`, `fixedMissing`, confidence below 0.7, new merchant) with a per-flag breakdown. Excluded rows and covered bank charges are skipped; missing confidence is not treated as low. Reviewed or corrected rows are never flagged for new merchant or low confidence. `fixedChanged` / `fixedMissing` count until the row is reviewed. Month-over-month delta when some bank import covers most of the previous month: that import was passed `--month` for it, or it has bank rows on at least 5 distinct dates in it. A few statement spill-over dates (e.g. 09-30 rows inside an October file) do not count. Otherwise prints `previous month not loaded`.
- **serve [--port 4321] [--host 127.0.0.1]**: Phone-friendly review UI. Swipe or tap Keep / Change / Split / Skip, search categories, and search the full month list. `REVIEW_TOKEN` is required (at least 24 characters). Enter it once; a random session id is stored in an HttpOnly cookie (`Secure` when the request is HTTPS). `/logout` ends the session. After 5 failed logins per IP in 15 minutes, `/login` returns 429. API routes reject requests without a session. Bind host/port are configurable (`PORT`/`HOST` env vars also work); unknown paths 404 (no directory listing); URLs carry ids only. `serve --help` prints usage and does not open a database. Review mode **Whole month** (`/review?all=1`, or `mode=all` on `/api/review-queue`) shows every row in the month, including already-reviewed and fixed-bill-covered charges; each card still shows whether it is reviewed.

  ```bash
  REVIEW_TOKEN=$(openssl rand -hex 16) node dist/cli.js serve --host 127.0.0.1 --port 4321
  ```

  To use it from a phone, put the server behind a tunnel you already trust, for example Cloudflare Tunnel:

  ```bash
  cloudflared tunnel --url http://127.0.0.1:4321
  ```

  Open the printed HTTPS URL, enter the token, then review. The app does not create the tunnel.

### Self-host with Docker (home server)

The image runs the rebuilt app HTTP server (`app/http/serve.ts`) on one port. Mount `./data` for the SQLite file and nightly snapshots. Nothing personal is baked into the image.

```bash
git pull
cp .env.example .env
# Set AGENT_TOKEN (≥32 chars). BIND_IP defaults to 127.0.0.1.
mkdir -p data
docker compose up -d
```

Open `http://<bind-ip>:4321` for the phone UI. `/` and `/ui/*` have no login. Agent routes under `/agent/v1/*` require `Authorization: Bearer $AGENT_TOKEN`.

Nightly snapshots are plain SQLite copies at `data/snapshots/finances-YYYYMMDD.sqlite` (same-day overwrite; newest 14 dated files kept). `GET /agent/v1/snapshot` streams a consistent copy with `X-Snapshot-Sha256`. After uploading that file elsewhere, `PUT /agent/v1/snapshot/ack` with `{ "sha256", "drive_ref" }` (same sha is a no-op). The server does not hold Google credentials.

Restore only when the container is stopped:

```bash
docker compose stop
docker compose run --rm finances node dist/snapshot/cli.js restore \
  --from /data/snapshots/finances-20241015.sqlite \
  --to /data/finances.sqlite
docker compose up -d
```

## Schema

### transactions

- `id`: stable hash from date, merchant, amount, row index, and occurrence
- `date`: ISO date YYYY-MM-DD
- `source`: cembra, swisscard, neon, revolut
- `source_card`: card number if applicable
- `merchant`: merchant name
- `description`: transaction description
- `original_amount`, `original_currency`: amount in the original currency
- `chf_amount`: converted amount in CHF
- `fx_rate`, `fx_rate_date`: the rate used and the date it was fetched for
- `fx_conversion_failed`: 1 if conversion failed
- `file_row_index`: row number in the source file
- `imported_at`: timestamp of import
- `category`: assigned category (group/leaf format, e.g. "Meals/Snacks")
- `confidence`: confidence score (0..1)
- `explanation`: human-readable explanation of categorisation decision
- `categorization_source`: merchant_memory, rule, or unknown
- `reviewed`: 1 if the user has reviewed/corrected this transaction
- `fixed_override`: `unlink` if this charge must never cover a bill; `relink` to allow coverage again
- `new_merchant`: 1 if this merchant was never seen before
- `unusual_amount`: 1 if amount is >2σ from this merchant's history
- `possible_duplicate`: 1 if same merchant+amount within 7 days (excluding same-day)
- `unconverted_fx`: 1 if foreign currency without FX rate

### imports

- `id`: auto-increment primary key
- `file`: path of the imported file
- `source`: bank source of the file
- `min_date`, `max_date`: first and last row dates in the file
- `statement_month`: YYYY-MM when `import --month` was passed
- `imported_at`: timestamp of the import

### import_dates

- `import_id`, `date`: distinct calendar dates of bank-source rows in that import

### fx_rates

- `date`, `currency`: composite key
- `rate_from_chf`: CHF to currency rate (e.g. 0.95 for EUR means 1 CHF = 0.95 EUR)
- `fetched_at`: timestamp

### merchant_memory

- `normalized_merchant`: primary key, the normalised merchant name
- `category`: the category learned from corrections
- `times_used`: number of times this merchant was corrected to this category
- `last_used`: timestamp of last correction

### categorization_rules

- `id`: auto-increment primary key
- `pattern`: substring pattern to match (case-insensitive)
- `category`: category to assign when pattern matches
- `description`: optional description of the rule

## Bugs fixed from v3

1. **Neon double-conversion**: v3 treated Neon's CHF amounts as foreign currency and converted them again. v4 keeps Neon amounts as CHF.
2. **Same-day duplicate loss**: v3 hashed date+merchant+amount without row context, collapsing genuine same-day duplicates. v4 includes file row index and occurrence count in the ID.
3. **FX at today's rate**: v3 used latest rates for all transactions. v4 fetches the rate for each transaction's date and caches it.

## Tests

```bash
npm test
```

Tests cover:
- Each parser on synthetic fixtures
- Same-day duplicates kept distinct
- Neon not double-converted
- Historical FX rates (mocked in tests)
- Idempotent re-import
- Category loading from config file
- **Merchant normalisation**: Payment processor prefix stripping, card number removal, city suffix removal
- **Categorisation sources**: Merchant memory, rules, unknown
- **Confidence progression**: Confidence rises with repeated corrections
- **Anomaly detection**: New merchant, unusual amount, possible duplicate (excluding same-day identical), unconverted FX
- **Correction workflow**: Manual correction updates merchant memory and re-categorises similar transactions
- **Human-readable explanations**: Each categorisation includes a meaningful explanation

## Configuration

Set environment variables to override defaults:

- `DB_PATH`: Database location (default: `./data/finances.sqlite`)
- `CATEGORY_CONFIG`: Category configuration file (default: `./data/expences-columns.json`)
- `FIXED_BILLS_CONFIG`: Fixed bills JSON (default: `./data/fixed-bills.json`)
- `REVOLUT_FEE_CATEGORY`: Category for Revolut `Fee` rows (optional, e.g. `Banking/Fees`)
- `SBB_TICKET_CATEGORY`: Category for `sbb` rows with no merchant memory (default: `Movement/SBB tickets`)
- `OWN_ACCOUNTS_CONFIG`: JSON list of own-account names (default: `./.own-accounts.json`). A Revolut `Transfer` is an own-account transfer only when the counterparty matches a name (after stripping a leading `To`/`From`). Outgoing transfers to anyone else stay as expenses for review. Incoming person transfers stay `transfer` (auto-excluded).
- `REVIEW_TOKEN`: Required for the legacy `src/` `serve` command, at least 24 characters.
- `AGENT_TOKEN`: Required for `app/http/serve.ts` and the Docker image, at least 32 characters. Used only on `/agent/v1/*`.
- `HOST`: Bind address for the app HTTP server (default `127.0.0.1`; the image sets `0.0.0.0`).
- `BIND_IP`: Host address compose publishes on (default `127.0.0.1`).
- `SNAPSHOT_DIR`: Nightly and agent snapshot directory (default `<dir of DB_PATH>/snapshots`).

## Fixed bills

`finances fixed apply --month YYYY-MM` inserts one synthetic row per bill (the listed `monthlyAmount`) and may mark a bank charge as covered so it does not also count. Re-applying deletes a synthetic row whose bill was removed from the config or is no longer active for that month. Coverage is recomputed each run: a charge that no longer matches (for example `coverAnyAmount` turned off) is unmarked and counts on its own again.

Coverage needs a merchant pattern match **and** an amount within 10% of the expected charge (`monthlyAmount * periodMonths`). `periodMonths` defaults to 1 (monthly) or to 12 when `renewalMonth` is set (existing yearly). `renewalMonth` is the anchor: a quarterly bill with `periodMonths: 3` and `renewalMonth: 1` is due in January, April, July, and October. `fixedMissing` is set only in a due month when the charge is missing. Among several in-band matches, the closest amount wins. Other pattern matches stay as normal expenses.

A match outside that 10% band is treated as a possible extra purchase from the same merchant. It still counts and is flagged `fixedChanged` for review (possible price change). The synthetic bill still counts and, in a month the bill is due, is flagged `fixedMissing` so the review UI can show that the annual/monthly charge was not seen. Nothing is dropped or double-counted by covering the extra.

Set `"coverAnyAmount": true` on a bill when a charge of any amount should cover it, for example rent paid in full and later partly repaid. That flag applies to one match or many. With several off-band matches it covers the closest.

Set `"shareOf": true` when the bill is a share of a larger charge (a family plan: bill 10, card charge 60). A matching charge at least the bill amount is covered, the bill amount counts, and `fixedChanged` is not set. A smaller matching charge is not covered.

`fixed unlink <txId>` stores `fixed_override=unlink` so a matching charge never covers a bill. `fixed relink <txId>` clears that so the next apply can cover it again.

```json
{
  "bills": [
    {
      "id": "rent",
      "label": "Rent",
      "category": "Living/Rent",
      "monthlyAmount": 1000,
      "merchantPatterns": ["landlord"],
      "coverAnyAmount": true
    }
  ]
}
```

## Repository rules

This is a **PUBLIC** repository. Never commit real financial data. The `.gitignore` covers `data/`, `*.sqlite*`, `*.db`, `uploads/`, `exports/`, `.env*`, category config files, and CSV/XLSX files.

Tests use small synthetic fixtures with invented merchants and amounts only.
