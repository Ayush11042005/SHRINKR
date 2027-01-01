---
name: "SHRINKR"
description: "Dark, precise, developer-grade URL shortener design system built on an 8px grid with Space Grotesk, Inter, and JetBrains Mono."
---

## Overview

SHRINKR is a calm, developer-grade URL shortener built for speed and clarity. The interface strips away marketing clutter so students, developers, creators, marketers, and small businesses can shorten and copy a link in under 10 seconds with zero learning curve. Its visual language is dark, precise, and restrained—using deep navy surfaces, crisp 1px structural borders, and high-contrast monospace typography to visualize long URLs compressing into compact short links.

## Colors

The palette is anchored in a deep midnight canvas (`#0A0F1C`) and elevated slate-navy surfaces (`#121A2B`) separated by crisp 1px borders (`#24304A`). Interactive emphasis relies on a calm sky-blue primary (`#7FB2F0`) paired with dark ink (`#0A0F1C`) for WCAG AA contrast. Semantic green (`#4ADE80`) and coral red (`#F87171`) are reserved strictly for copy confirmation, redirect status, and error feedback.

- **Background & Surface:** `#0A0F1C` forms the app canvas; `#121A2B` defines panels, tables, and interactive cards.
- **Primary:** `#7FB2F0` with `#0A0F1C` text for primary actions (`Shrink it`, `Copy link`), active navigation states, and focus rings.
- **Semantic Status:** `#4ADE80` for success (`Copied!`, active status); `#F87171` for invalid URLs and server errors.

```yaml
colors:
  background: "#0A0F1C"
  on-background: "#F1F5F9"
  surface: "#121A2B"
  on-surface: "#F1F5F9"
  surface-elevated: "#182338"
  on-surface-elevated: "#F1F5F9"
  surface-muted: "#0F1625"
  on-surface-muted: "#94A3B8"
  border: "#24304A"
  primary: "#7FB2F0"
  on-primary: "#0A0F1C"
  primary-hover: "#A0C9FF"
  on-primary-hover: "#0A0F1C"
  success: "#4ADE80"
  on-success: "#0A0F1C"
  success-container: "#0E2B1F"
  on-success-container: "#4ADE80"
  error: "#F87171"
  on-error: "#0A0F1C"
  error-container: "#2C1219"
  on-error-container: "#F87171"
  text-primary: "#F1F5F9"
  text-secondary: "#94A3B8"
```

## Typography

Three Google Font families establish clear functional hierarchy: **Space Grotesk** for geometric, technical headings; **Inter** for clean UI labels and body copy; and **JetBrains Mono** for URLs, short codes, click counts, and compression previews. All numerical metrics and table counts use `tabular-nums`. Icons use **Material Symbols Outlined** uniformly in an outline style (`FILL 0`, `wght 400`).

```yaml
typography:
  display-lg:
    fontFamily: "Space Grotesk"
    fontSize: 48px
    fontWeight: 700
    lineHeight: 56px
    letterSpacing: -0.96px
  display-lg-mobile:
    fontFamily: "Space Grotesk"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 40px
    letterSpacing: -0.64px
  headline-lg:
    fontFamily: "Space Grotesk"
    fontSize: 32px
    fontWeight: 600
    lineHeight: 40px
    letterSpacing: -0.48px
  headline-md:
    fontFamily: "Space Grotesk"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: -0.24px
  headline-sm:
    fontFamily: "Space Grotesk"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: -0.09px
  body-lg:
    fontFamily: "Inter"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
  body-md:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
  body-sm:
    fontFamily: "Inter"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
  label-lg:
    fontFamily: "Inter"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
  label-md:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
  label-sm:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
  mono-lg:
    fontFamily: "JetBrains Mono"
    fontSize: 16px
    fontWeight: 500
    lineHeight: 24px
  mono-md:
    fontFamily: "JetBrains Mono"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
  mono-sm:
    fontFamily: "JetBrains Mono"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
```

## Layout & Spacing

SHRINKR uses a centered fixed-max-width container (`max-w-5xl` / `1024px`) on desktop with generous breathing room around the primary URL input focal point, adapting to a fluid single-column layout on mobile (`390px`) and balanced columns on tablet (`768px`). Every margin, padding, and gap adheres strictly to an 8px spacing grid (with a 4px half-step for tight icon-label pairs). All interactive controls maintain a minimum 44px touch target.

```yaml
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  2xl: 48px
  3xl: 64px
```

## Elevation & Depth

Depth is achieved through crisp 1px structural borders (`#24304A`), subtle surface-tone shifts (`#0A0F1C` canvas to `#121A2B` panels), and minimal, low-opacity shadows—never heavy gradients, glassmorphism, backdrop blur, or nested cards around every element. Keyboard focus uses a crisp 2px `#7FB2F0` ring offset by 2px from the control.

## Shapes

Corner radii are disciplined and functional: `8px` (`DEFAULT`) for inputs, buttons, and interactive rows; `12px` (`md`) for panels, result modules, and data tables; and `4px` (`sm`) for small badges or code chips.

```yaml
rounded:
  sm: 4px
  DEFAULT: 8px
  md: 12px
  full: 9999px
```

## Motion & Micro-interaction

Interactions are immediate and tactile. Button hovers, copy feedback, and focus states transition in 120ms (`ease-out`) using color, opacity, and transform only. The signature "shrinking" visual shows a long URL compressing into a compact `shrinkr.link/<code>` pill without decorative looping animations.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## Voice & Content Strategy

- **Tone:** Direct, calm, and developer-grade. No marketing buzzwords, exclamation overload, or filler copy.
- **Capitalisation:** Sentence case for headings, labels, and navigation; verb-first action labels (`Shrink it`, `Copy link`, `Shrink another`, `Retry`).
- **Terminology:** Always use `short link`, `original URL`, and `clicks`.
- **Numbers & Dates:** Tabular numerals (`tabular-nums`), comma-separated click counts (`1,420`), and concise dates (`Dec 28, 2026`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Alert** → `@components/alert.html` — `alert-info`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Table** → `@components/table.html` — `table-standard`, `table-interactive`, `table-selectable`
