---
name: Finances
description: Phone-first monthly expense close. Calm Revolut layout, Rainbow-shaped controls, no gradients.
colors:
  bg: "#f3f4f6"
  surface: "#ffffff"
  surface-2: "#eceef2"
  ink: "#12151a"
  ink-muted: "#5c6570"
  accent: "#1d4ed8"
  accent-soft: "#e4ecff"
  accept: "#0f8a5f"
  warn: "#b45309"
typography:
  ui:
    fontFamily: "ui-rounded, SF Pro Rounded, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 650
    lineHeight: 1.4
    letterSpacing: "-0.02em"
  display:
    fontFamily: "ui-rounded, SF Pro Rounded, system-ui, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-0.04em"
rounded:
  md: "18px"
  lg: "28px"
  pill: "999px"
spacing:
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "#ffffff"
    rounded: "{rounded.pill}"
    height: "48px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "16px"
---

# Design

## Overview

Finances is a one-person monthly close on a phone. The visual world is a calm banking surface (soft neutrals, one blue accent, big tabular CHF amounts, merchant initial avatars, bottom tabs) with Rainbow-like control language: chunky pills, 28px cards, springy press. Light only; OS dark preference is ignored. No gradients.

## Colors

Restrained. `--color-bg` / `--color-surface` / `--color-ink` carry the shell. `--color-accent` (`#1d4ed8`) is for primary actions and the active tab. Uncategorised rows and the Needs attention count bubble use `--uncat-bg` (`#e9e6f4`) and `--uncat-accent` (`#5c5480`); the active toggle inverts the bubble (accent background, white text). Low-confidence % uses `--color-warn`. Each top-level category group has one saturated colour; every leaf in that group shares it. Avatars are a solid group-colour circle with a white icon. Chips use a light tint of the same hue with dark ink. Semantic red is for true problems (`fx_missing`), not for “new merchant”.

## Typography

System rounded stack (`ui-rounded`, SF Pro Rounded, then system-ui). No hosted fonts. Display is the CHF amount; everything else is the same family. Amounts use `font-variant-numeric: tabular-nums`. Type steps are fixed rem (Operate), not fluid.

## Layout

Mobile-first at 375px, centered column to 430–480px. Fixed top chrome (title, month select at content width, Needs attention toggle), scrolling main, bottom tab bar (Review, Month, Trends, Bills, Settings) with safe-area insets. Review has a + FAB above the tab bar for cash/Twint entries. Tap targets ≥ 44px. `/` is the month list; a row opens a native bottom sheet.

## Elevation & Depth

Cards use a single offset shadow (`0 10px 28px`). Sheets rise from the bottom with a heavier upward shadow. No glass, no halo shadows.

## Shapes

Pills for buttons, chips, inputs, and tabs (`999px`). Cards and sheets use 28–32px corners. Avatars are circles.

## Components

- **List:** home view. Month select and Needs attention toggle, day groups. Each row shows merchant, CHF, source, category name, anomaly flags, optional amber confidence when auto-category is below 70%, and a faint italic note. Uncategorised rows are a lavender card with a dashed accent ring around a solid “?”. Category name opens the picker; row body opens the sheet. No per-row checkmarks.
- **Month:** hero CHF total, category bars in that category’s colour, from the existing queue payload.
- **Trends:** Month / Year granularity (Year uses all history; 6M / 12M / All sit beside Month) and a Total | Essentials chart switch. Total is a stacked bar of Essentials / Life-style / Spent on others (plus Other if needed so height equals spend). Essentials is cost-of-living only. Dashed average line; tapping a column focuses that period. Hero, movers, and category rows compare against the average of the other periods (`vs avg`). Category rows keep a sparkline and expand to a full-width category chart plus leaves. Delta chips use warn for more spending and accept for less.
- **Sheets:** native `<dialog>` bottom sheets (slide-up, grabber, backdrop, pull-down dismiss). Detail holds split / change / exclude / note. Picker is searchable and colour-coded.

## Do's and Don'ts

Do: keep the palette calm; decide from the list; use springs for press and sheets.

Don't: add gradients; introduce a second accent; bring back swipe review; screenshot or commit real ledger data.
