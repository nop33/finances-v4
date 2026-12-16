# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Inferred from the existing app and owner brief: one person closing a personal month of expenses on a phone browser (primary width 375px), also usable at desktop widths.

## Product Purpose

A monthly expense-close app. SQLite is the source of truth. One HTTP server on one port serves a phone review UI and an agent API. Amounts are integer CHF cents.

Success is a finished month: every transaction is categorised (saved verdict), nothing needs attention, fixed-bill flags are acknowledged, and the owner can find and understand what was spent.

## Positioning

The owner reviews a month as a list (transactions plus fixed-bill flags) with suggestions already applied from merchant memory and rules. A saved category is done; only rows that need attention matter. Category can be changed from the row; the row body opens a bottom sheet for the rest. The UI is for deciding and scanning a month — not for ingest, close, or sheet mirroring (those stay on `/agent/v1`).

## Operating Context

- Routes: `/` and `/ui/*` (static client), `/ui/v1/*` (UI JSON), `/agent/v1/*` (agent; out of scope for this UI).
- Public repository: never commit or display real personal financial data in fixtures, screenshots, or docs. Tests and demos use invented merchants and amounts only.
- Single listener, default `127.0.0.1:4321`.

## Capabilities and Constraints

- Existing UI jobs: month list (change category, split, exclude, note, undo, ack flags), manual cash/Twint entry from Review, month selector, Needs attention filter.
- Needs attention = uncategorised, listed flags (new merchant, unusual amount, missing/changed recurring, possible duplicate, unconverted FX), auto-category confidence below 70%, or an unacked recurring flag. Covered uncategorised charges are included.
- Month summary is shown in the UI from the existing queue payload.
- Trends shows change across the latest months or years: Total costs (stacked by spend tier) or Essentials, average across the visible range, income vs spending with savings rate, and expandable per-category history. Lists longer than three rows use Show more. Data comes from `GET /ui/v1/report?from&to` (the same combined report as `/agent/v1/report`). The range does not follow the Review/Month selector.
- `/agent/v1` status/months counts include `needs_attention`. Close blockers are unchanged. The removed UI route is `GET /ui/v1/months/:ym/progress`.
- Vanilla TS + CSS; no new heavy frontend framework.
- Inferred: `/ui/v1` stays the only data source the client may call.

## Brand Commitments

Owner-pinned for the web UI:

- Calm banking-app layout (Revolut as layout reference): clean cards, big clear amounts, soft neutrals, merchant initial avatars, bottom tab bar, one accent colour.
- Playful interaction patterns (Rainbow wallet as pattern reference, not its colours): chunky very-rounded pill buttons and cards, bold friendly rounded typography, generous spacing, springy press/scale on taps, smooth bouncy sheet and page transitions.
- No gradients.
- Light theme only. OS `prefers-color-scheme: dark` is ignored.
- System font stack. Amounts use tabular numerals and CHF formatting.

## Evidence on Hand

Synthetic fixtures only (see `app/http/ui.test.ts` and similar). No real ledgers, merchant names, or screenshots of live data.

## Product Principles

- Decide first: the month list is the product; the sheet is for details and the rest of the actions.
- Calm first, playful accents: motion acknowledges an action, it does not decorate the page.
- Phone-first: 44px taps, safe-area insets, one-handed tabs.
- Public-repo honesty: invented data in every demo.

## Accessibility & Inclusion

- `prefers-reduced-motion` must flatten springs and sheet motion while keeping state changes legible.
- Body text contrast ≥ 4.5:1; tap targets ≥ 44px.
