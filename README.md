# Finances v4

Monthly expense close app. SQLite is the source of truth. One HTTP server on one port serves a phone review UI and an agent API. Amounts are integer CHF cents.

This repository is **public**. Never commit real financial data, merchant names, sheet or Drive ids, tokens, or host addresses.

## Layout

```
app/
  domain/     money, dates, ids, splits, ledger hash (no Node or package imports)
  store/      SQLite connection, migrations, repos
  parsers/    Cembra, Swisscard, Neon, Revolut, SBB, Splitwise
  ingest/     file ingest, FX port, stable ids
  services/   review queue, close, resolve, aggregate backfill
  http/       one-port server (`serve.ts`)
  ui/         static phone review client (see UI modules)
  snapshot/   nightly backup, agent export, restore CLI
  legacy/     one-shot import from a retired SQLite + cents parity
  agent/      mirror/courier helpers and offline rehearsal
  scripts/    domain-import lint
docs/agent-runbook.md   monthly close playbook for the agent
scripts/leak-scan.mjs   rejects tracked personal files
```

## Build and test

```bash
cd app
npm ci
npm test
npm run lint:domain
npm run rehearse
```

From the repo root (after `app/` dependencies are installed):

```bash
npm test
npm run lint:domain
npm run rehearse
npm run scan:leaks
```

`npm test` at the root delegates to `app/`. `npm run lint:domain` also forbids `app/ui/*.ts` files from importing `app.ts` and from forming import cycles.

## UI modules

```
app/ui/
  app.ts              shell: Review, Month, tabs, shared sheets
  ledger-state.ts     shared ledger snapshot + writes
  category-picker.ts  searchable category sheet (callback-based)
  bills-view.ts       Bills page + bill editor
  bills.ts            bill math (no DOM)
  trends-view.ts      Trends page
  trends.ts           trend math (no DOM)
```

View modules subscribe to `createLedger` and must not import `app.ts`.

## Run locally

```bash
cd app
npm ci
npm run build
AGENT_TOKEN=replace-with-a-long-random-token-32ch npm start
```

Default bind is `127.0.0.1:4321`. Open `http://127.0.0.1:4321`.

- `AGENT_TOKEN` (at least 32 characters) is required only on `/agent/v1/*` (`Authorization: Bearer …`).
- `/healthz`, `/version`, `/`, `/ui/*`, and `/ui/v1/*` have no login.

## Install on a phone (PWA)

The review UI is an installable web app. Browsers only offer Add to Home Screen over **HTTPS** (localhost counts for development).

Production is on a Tailscale tailnet, not the public internet. Do not enable Tailscale Funnel.

1. In the [Tailscale admin console](https://login.tailscale.com/admin/dns), enable **MagicDNS** and **HTTPS certificates**.
2. On the server, publish port `4321` to the tailnet:

```bash
sudo tailscale serve --bg 4321
```

The app is then at `https://production-docker.tail3f32ff.ts.net` for tailnet peers only.

Regenerate icons after editing `app/ui/icon.svg` with `npm run icons` from `app/`.

### iOS (Safari)

1. Open the HTTPS URL in Safari (not Chrome).
2. Tap Share → Add to Home Screen.
3. Confirm the name and tap Add.

### Android (Chrome)

1. Open the HTTPS URL in Chrome.
2. Tap the menu → Add to Home screen / Install app.
3. Confirm.

## Docker

The image builds `app/` and runs `dist/http/serve.js` on one port. Mount `./data` for the SQLite file and nightly snapshots. Nothing personal is baked into the image.

To keep that host folder on a network or persistent disk, set `DATA_DIR` in `.env` (for example `DATA_DIR=/dionysus/finances-v4`). Create it first with `mkdir -p`; the bind mount needs the directory to exist. The app creates `finances.sqlite` and `snapshots/` under the mount on first start.

```bash
cp .env.example .env
# Set AGENT_TOKEN (≥32 chars). BIND_IP defaults to 127.0.0.1.
mkdir -p data
docker compose up -d
```

Open `http://127.0.0.1:4321` for the phone UI.

## Snapshots

Nightly snapshots are plain SQLite copies at `data/snapshots/finances-YYYYMMDD.sqlite` (same-day overwrite; newest 14 dated files kept). `GET /agent/v1/snapshot` streams a consistent copy with `X-Snapshot-Sha256`. After uploading that file elsewhere, `PUT /agent/v1/snapshot/ack` with `{ "sha256", "drive_ref" }` (same sha is a no-op). The server does not hold Google credentials.

Restore only when the container is stopped:

```bash
docker compose stop
docker compose run --rm finances node dist/snapshot/cli.js restore \
  --from /data/snapshots/finances-20241015.sqlite \
  --to /data/finances.sqlite
docker compose up -d
```

Or from `app/` after a local build: `npm run restore -- --from <snapshot.sqlite> [--to <dest.sqlite>]`. Restore refuses a live `serve.pid` and a non-SQLite file.

`HISTORY_START` (YYYY-MM, default 2026-10) is the first transactional month. Ingest skips earlier rows (all sources, including Splitwise) and reports `skipped_before_history`. Manual entries are not filtered. To drop leftover pre-start import rows:

```bash
docker compose exec finances node dist/snapshot/cli.js prune --before 2026-10
docker compose exec finances node dist/snapshot/cli.js prune --before 2026-10 --apply
```

Dry run prints per-year counts. `--apply` snapshots first, then deletes undecided `raw_transaction` rows (and `import_batch_date` for those dates). Refuse if any target row has a decision unless `--include-decided`.

## Agent close

The monthly close loop is `docs/agent-runbook.md`. The app never talks to Drive or Sheets. History months before October 2026 are stored as per-category totals via `PUT /agent/v1/aggregate/YYYY-MM`.

## Legacy import

One-shot CLI in `app/legacy/` copies learned state (categories, rules, memory, exclude rules, bills, Twint, decisions) from an old SQLite into the new store **after** bank exports have been re-ingested. It does not copy the old transaction table. Example config shapes (synthetic names only): `.exclude-rules.example.json`, `.own-accounts.example.json`, `data/fixed-bills.example.json`.

```bash
cd app
npm run build
node dist/legacy/cli.js legacy-import --old <old.sqlite> --new <new.sqlite> --categories <config.json>
node dist/legacy/cli.js parity --old <old.sqlite> --new <new.sqlite> --month YYYY-MM
```

Stdout is counts and unmatched old row ids only. Parity is 0 cents of difference or FAIL.

## Environment

| Variable | Role |
| --- | --- |
| `AGENT_TOKEN` | Bearer token for `/agent/v1/*` only (≥32 characters). Required to start the server. |
| `HOST` | Bind address (default `127.0.0.1`; the image sets `0.0.0.0`). |
| `PORT` | Listen port (default `4321`). |
| `BIND_IP` | Host address compose publishes on (default `127.0.0.1`). |
| `DB_PATH` | SQLite path (default `./data/finances.sqlite`; image uses `/data/finances.sqlite`). |
| `SNAPSHOT_DIR` | Nightly and agent snapshot directory (default `<dir of DB_PATH>/snapshots`). |
| `HISTORY_START` | First transactional month `YYYY-MM` (default `2026-10`). Ingest skips earlier booked rows. |

Copy `.env.example` to `.env` for compose. `.env` is gitignored.

## Public repo rules

Never commit real financial data. `.gitignore` covers `data/`, `*.sqlite*`, `*.db`, `uploads/`, `exports/`, `.env*`, category config files, and CSV/XLSX files.

Tests use small synthetic fixtures with invented merchants and amounts only.

## Deployment

The home server pulls `ghcr.io/nop33/finances-v4:main`. GitHub Actions builds that image (linux/amd64) on every push to `main` and tags it `main` plus the short commit SHA. Watchtower polls GHCR every five minutes and recreates the app container when the running tag's digest changes. The image is built in CI; the server does not run `docker build`.

containrrr/watchtower is archived. Compose uses the maintained fork [nicholas-fedor/watchtower](https://github.com/nicholas-fedor/watchtower) image `nickfedor/watchtower:1.24.3` (Docker API 1.43+, autonegotiates). Only containers with `com.centurylinklabs.watchtower.enable=true` are updated. Old images are removed after a successful update.

`.env`, `data/`, and `*.sqlite` are listed in `.dockerignore` and are not baked into the image. Secrets stay in `.env`; the SQLite file stays on the `DATA_DIR` bind mount.

### First time on the server

1. After the first successful `publish` job, GitHub → Packages → `finances-v4` → Package settings → Change visibility to **Public**.
   Or keep the package private and log in with a PAT that has `read:packages`:

   ```bash
   echo "$GHCR_PAT" | docker login ghcr.io -u nop33 --password-stdin
   ```

   For a private package, Watchtower also needs those credentials. Mount the Docker config into the Watchtower service (`$HOME/.docker/config.json:/config.json:ro`) and recreate it.

2. Env and data are already on the host. Then:

   ```bash
   git pull
   mkdir -p "${DATA_DIR:-./data}"
   docker compose pull
   docker compose up -d
   ```

Later image updates do not need `git pull`. Pull compose/config changes (Watchtower service, labels, env) with `git pull` and `docker compose up -d` once.

### Rollback

Every build is also tagged with the short SHA (seven hex chars). Pin it in `.env`:

```
IMAGE_TAG=a414907
```

Then:

```bash
docker compose pull
docker compose up -d
```

Watchtower tracks the running tag, so a SHA pin will not roll forward. Delete `IMAGE_TAG` (or set it back to `main`) and repeat pull/up to resume auto-updates.

### Watchtower logs

```bash
docker compose logs -f --tail=100 watchtower
```

### Local image build

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build finances
```
