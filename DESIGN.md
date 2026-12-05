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
  bg-dark: "#0c0f14"
  surface-dark: "#161b22"
  ink-dark: "#f2f4f7"
  accent-dark: "#6b9cff"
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

Finances is a one-person monthly close on a phone. The visual world is a calm banking surface (soft neutrals, one blue accent, big tabular CHF amounts, merchant initial avatars, bottom tabs) with Rainbow-like control language: chunky pills, 28px cards, springy press. Light and dark follow `prefers-color-scheme`. No gradients.

## Colors

Restrained. `--color-bg` / `--color-surface` / `--color-ink` carry the shell. `--color-accent` (`#1d4ed8` light, `#6b9cff` dark) is for primary actions, the active tab, and progress only. Each leaf category has a stable colour from its id, in a hue family for its tier (need / want / gifting / savings). Semantic red is for true problems (`fx_missing`), not for “new merchant”.

## Typography

System rounded stack (`ui-rounded`, SF Pro Rounded, then system-ui). No hosted fonts. Display is the CHF amount; everything else is the same family. Amounts use `font-variant-numeric: tabular-nums`. Type steps are fixed rem (Operate), not fluid.

## Layout

Mobile-first at 375px, centered column to 430–480px. Fixed top chrome (title, month, progress), scrolling main, bottom tab bar (Review, Month, Twint) with safe-area insets. Tap targets ≥ 44px. `/` is the month list; a row opens a native bottom sheet.

## Elevation & Depth

Cards use a single offset shadow (`0 10px 28px`). Sheets rise from the bottom with a heavier upward shadow. No glass, no halo shadows.

## Shapes

Pills for buttons, chips, inputs, and tabs (`999px`). Cards and sheets use 28–32px corners. Avatars are circles.

## Components

- **List:** home view. Sticky search, unreviewed/category filters, day groups. Each row shows merchant, CHF, source, coloured category chip, reviewed mark, confidence, and anomaly flags. Chip opens the picker; check confirms; row body opens the sheet.
- **Month:** hero CHF total, category bars in that category’s colour, from the existing queue payload.
- **Sheets:** native `<dialog>` bottom sheets (slide-up, grabber, backdrop, pull-down dismiss). Detail holds split / change / exclude / note / reviewed. Picker is searchable and colour-coded.

## Do's and Don'ts

Do: keep the palette calm; decide from the list; use springs for press and sheets.

Don't: add gradients; introduce a second accent; bring back swipe review; screenshot or commit real ledger data.
