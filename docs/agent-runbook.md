# Agent monthly close runbook

The agent is an AI assistant that runs the monthly close against this app's `/agent/v1/*` API. The app has no Google credentials and never talks to Drive or Sheets. SQLite is the truth. The sheet is a mirror. The agent writes only the two v4-owned tabs **v4 Ledger** and **v4 Expences**. It never writes the owner's other tabs.

Base URL: `$APP_BASE` (one port). Every `/agent/v1/*` call needs `Authorization: Bearer $AGENT_TOKEN`. `/healthz` and `/ui/*` do not; do not use UI routes for this loop. History starts October 2026. Amounts are integer CHF cents.

Placeholders only: `$APP_BASE`, `$AGENT_TOKEN`, `$DRIVE_FOLDER`, `$SPLITWISE_ME`, `YYYY-MM`, `drive:ref-placeholder`.

## Never

- Close the month unless the owner says **close the month**.
- Settle, pay, or transfer anything.
- Invent a category or decide a queue card for the owner.
- Write any sheet tab except **v4 Ledger** and **v4 Expences**.
- Give the app Google credentials, or send `$AGENT_TOKEN` to Drive/Sheets.
- Encrypt snapshots. They are plain SQLite.
- Reopen a month unless the owner asks.
- Invent a subcategory. `POST /agent/v1/categories` is only for when the owner asks to add a leaf.

## Safe to re-run

- `POST /agent/v1/ingest` with the same bytes (content sha256): `duplicate_batch`, no new rows.
- `POST /agent/v1/decisions` with the same verdict and `expected_rev`. Closing a month records `month_close` and sets `state` to `closed`; writes still succeed.
- `POST /agent/v1/months/YYYY-MM/close` after a successful close: `already_closed` and the same version/hash if the ledger did not drift.
- `PUT /agent/v1/months/YYYY-MM/mirror-ack` with the same `version` and `hash`: `noop`.
- `PUT /agent/v1/snapshot/ack` with the same `sha256`: `noop`.
- `PUT /agent/v1/aggregate/YYYY-MM` with the same `{ categories, note }`: `noop`.
- All GETs except snapshot (see snapshot).

Not safe to fire blindly:

- `POST /agent/v1/manual-entries`: not content-idempotent; the same Twint body creates a new row. Look at the queue first.
- `POST /agent/v1/categories`: not idempotent; a duplicate `(group, leaf)` is 409. Only when the owner asks to add a leaf: `{ "group": "<existing group>", "leaf": "<name>" }`.
- `GET /agent/v1/snapshot`: records a `snapshot_log` row, so a later GET is a different file.

## 0. Preflight

`GET /agent/v1/status?month=YYYY-MM`

Read `state`, `current_version`, `counts` (`cards`, `decided`, `undecided`, `needs_attention`, `blockers`). Owner close-readiness is `needs_attention == 0`; `blockers` must still be empty to close. If `state` is `closed`, report `last_close`; edits, ingest, and manual entries still succeed. Re-ingest of the same bytes and re-close are still safe. A later close with a drifted ledger is 409 `drift`.

`GET /agent/v1/months/YYYY-MM/preflight`

`blockers` must be empty before close (`undecided`, `fx_missing`, `split_sum`, `fixed_flag`, `no_coverage`). Covered bill charges still appear as `undecided` until they have a verdict. `queue?mode=open` is needs-attention cards, including covered uncategorised charges. Use `mode=full` (default) when closing.

**Fail:** 401 stop (bad token). 5xx retry a few times, then report. 400 `month` missing or invalid: fix the query, do not retry the same URL.

## 1. List the Drive folder

List `$DRIVE_FOLDER`. One export file per source the owner dropped (Cembra, Swisscard, Neon, Revolut, SBB, Splitwise). Do not fetch the owner's existing sheet tabs.

**Fail:** Drive errors retry a few times, then report. Never create or delete Drive files here.

## 2. Ingest each export

For each file, `POST /agent/v1/ingest`:

```
{ "files": [{ "name": "<filename>", "content_text": "<utf8>", "sha256": "<64 hex of those bytes>", "me": "$SPLITWISE_ME" }] }
```

Use `content_text` for CSV/text, `content_base64` for xlsx. `sha256` is of the raw bytes, not of the JSON. `me` is required for Splitwise (the owner's column name). Omit `me` on other sources. `source_hint` is accepted and unused; the parser detects the format.

Same file twice is `duplicate_batch` and changes nothing. `accepted` reports `new` / `unchanged` / `updated` / `rejected_closed_month` (always 0; closed months are ingested like any other).

**Fail:** 400 `sha256_mismatch`: recompute the digest, do not retry the same body. `rejected`: show `error.row` / `error.message`, do not edit the file. 5xx retry.

## 3. Twint / manual entries

Read the queue first. If the Twint or cash row is already there, skip.

Otherwise `POST /agent/v1/manual-entries`:

```
{ "booked_on": "YYYY-MM-DD", "item": "<what>", "amount_cents": 350, "currency": "CHF", "source": "twint" }
```

`source` is `twint` or `cash`. `merchant_raw` is optional; if omitted, `item` is the display title. Optional `category` applies that category without writing merchant memory. Optional `note` is stored on the decision when `category` is set.

**Fail:** 400 invalid body: fix fields. Never POST the same body again just because the loop restarted. Closed months still accept the write.

## 4. Review queue (owner decides)

`GET /agent/v1/months/YYYY-MM/queue` (optional `?mode=full|open`).

Tell the owner every card that still needs attention: merchant, amount_cents, suggestion, flags, fixed-bill cards. `mode=open` is that set (including covered uncategorised charges). Do not pick a category. Do not skip blockers.

When the owner answers, `POST /agent/v1/decisions`:

```
{ "items": [{ "tx_id": "<id>", "expected_rev": 0, "verdict": { "type": "category", "category": "<id>" } }] }
```

`expected_rev` is `0` if `decision` is null, else `decision.rev`. Verdicts: `category`, `exclude` (`transfer` | `card-payment` | `top-up` | `other`), `split` with `parts` (`amount_cents`) or `even`.

**Fail:** 409 `expect_version` stale: re-GET the queue. 404 unknown tx. Never decide a leftover card yourself to unblock close. Closed months still accept the write.

## 5. Close (only when the owner says so)

1. `GET /agent/v1/months/YYYY-MM/preflight` - if `blockers` is not empty, report them and stop.
2. `POST /agent/v1/months/YYYY-MM/close` with `{}` or `{ "expect_version": <current_version> }`.
3. Read the closed month:
   - `GET /agent/v1/status?month=YYYY-MM` - `state` is `closed`, `last_close.ledger_hash`.
   - `GET /agent/v1/months/YYYY-MM/ledger?format=json` - `ledger_hash` and `lines`.
   - `GET /agent/v1/months/YYYY-MM/mirror` - `hash`, `ledger_rows`, `expences_row`, `unmapped`.

`already_closed` with the same hash is success. Drift is 409: stop and report `stored_hash` vs `computed_hash`.

**Fail:** 409 `blocked` - show blockers, do not retry close. 409 `expect_version` - re-GET status. Never `POST /agent/v1/months/YYYY-MM/reopen` unless the owner asks, with a non-empty `reason`.

## 6. Write the mirror

From `GET /agent/v1/months/YYYY-MM/mirror` (and the category-to-column mapping the app already stored):

- **v4 Ledger**: one row per clean transaction, stable order by date then `line_id`: date, source, merchant, CHF amount (integer cents), category, Splitwise adjustment, reviewed. Replace the month's rows. Same month in -> identical rows out.
- **v4 Expences**: one monthly row, values in the mapping's column order (spreadsheet letters). User-created leaves append extra columns after the existing C–CL layout (header = leaf name). Never shift or overwrite C–CL. Unmapped categories: stop and tell the owner; do not drop them.

Ack hash is `ledgerHash({ lines })`, the same 64-hex `hash` / `ledger_hash` the API returns. Do not hash the sheet cells instead.

`PUT /agent/v1/months/YYYY-MM/mirror-ack` `{ "version": <close version>, "hash": "<64 hex>" }`. Same body is `noop`.

**Fail:** hash mismatch vs GET: do not ack, do not write a second guess. Sheets errors retry, then report; never write other tabs as a fallback.

## 7. Snapshot backup

1. `GET /agent/v1/snapshot` - body is a plain SQLite file. Verify `X-Snapshot-Sha256` against the bytes. On mismatch: do not upload, do not ack, report.
2. Upload the bytes to Drive. Keep the Drive ref (`drive:ref-placeholder`).
3. `PUT /agent/v1/snapshot/ack` `{ "sha256": "<header digest>", "drive_ref": "<Drive ref>" }`. Same sha256 is `noop` and keeps the first ref.

**Fail:** 401 stop. 5xx retry GET. Ack 400 invalid sha/ref: fix the body. Never ack a digest you did not verify. Never ask the app to talk to Drive.

## History backfill (pre-October)

Months before October 2026 are stored as monthly per-category totals, not as transactions. The agent reads the owner's existing month row from the sheet and pushes numbers. The app never calls Google. The agent never writes the owner's existing sheet tabs (only **v4 Ledger** and **v4 Expences**, and not for these history months).

1. `GET /agent/v1/categories` - app-owned list. Map each sheet column letter to a `category` id via `sheet_column`. Do not invent ids.
2. Read the owner's month row for `YYYY-MM`. Convert each cell to integer CHF cents.
3. `PUT /agent/v1/aggregate/YYYY-MM`

```
{ "categories": { "<id>": 0 }, "note": "<optional>" }
```

Every key must be an id from that category list. An unknown id is 400 `unknown_category` with `details.unknown`; fix the mapping, do not drop the id. A category with spend and no `sheet_column` comes back in `unmapped` (do not drop it). Same body twice is `noop`. A different body `replaced` that month and records the change.

A month that already has transactions, or is closed as transactional, is 409 `month_has_transactions`. A month with an aggregate rejects `POST /agent/v1/ingest` and `POST /agent/v1/manual-entries` with 409 `month_is_aggregate`. A month is never both. Nothing is written on those 409s.

`GET /agent/v1/aggregate` lists aggregate months (`ym`, `total_cents`, `updated_at`, category totals, `unmapped`). No transaction rows.

`GET /agent/v1/report?from=YYYY-MM&to=YYYY-MM` is one per-category series across that range. Each month has `origin` `aggregate` or `transactions` (from `resolveMonth`; a closed month uses that closed ledger) or `gap` when missing. Gaps are listed and are not zeros. Totals are integer cents. `unmapped` is present when an aggregate or a transaction has a category with no column. Income is `income_cents` plus `income` (per-category received-positive cents) and is never mixed into `categories` or `total_cents`.

**Fail:** 401 stop. 400 unknown id or non-integer cents: fix the body. 409 `month_has_transactions` / `month_is_aggregate`: stop and tell the owner.

## Errors (all steps)

JSON errors look like `{ "error": { "code": "<code>", "message": "<text>", "details": ... } }`. Report `code` and `details`. Retry only network and 5xx. Never retry 400/401/409 with the same body except the idempotent cases listed above.
