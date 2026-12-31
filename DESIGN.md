---
version: alpha
name: Nocturne Signal Desk
description: A night-watch operations console on a deep-navy grid, with one signal-mint accent, ruled ledgers instead of cards, and poster numbers that make the record legible before noon.
colors:
  canvas: "#05080D"
  canvas-light: "#EEF2F6"
  surface: "#0B1119"
  surface-light: "#FFFFFF"
  surface-2: "#0E1620"
  surface-2-light: "#F5F8FB"
  plate: "#05080D"
  ink: "#E9F1F8"
  ink-light: "#0C1520"
  ink-2: "#B6C5D4"
  ink-2-light: "#33465A"
  muted: "#8898AB"
  muted-light: "#586A7C"
  faint: "#7B8C9E"
  faint-light: "#56677B"
  line: "#1A2532"
  line-light: "#D8E0EA"
  line-strong: "#2B3A4B"
  line-strong-light: "#B3C1D0"
  control: "#51667C"
  control-light: "#7C8C9E"
  primary: "#3DF2B2"
  primary-light: "#0A6A52"
  brand: "#3DF2B2"
  brand-light: "#0A6A52"
  brand-hover: "#63F8C4"
  brand-hover-light: "#085A46"
  brand-soft: "#0F2A25"
  brand-soft-light: "#E2F2EC"
  on-brand: "#032018"
  on-brand-light: "#FFFFFF"
  danger: "#FF6F61"
  danger-light: "#A0362A"
  danger-soft: "#261315"
  danger-soft-light: "#FDECEA"
  error: "#B592FF"
  error-light: "#5A3FA0"
  error-soft: "#1C1630"
  error-soft-light: "#F1ECFA"
  warning: "#FFC061"
  warning-light: "#8A5A00"
  warning-soft: "#241D10"
  warning-soft-light: "#FDF4E3"
typography:
  display:
    fontFamily: Manrope Variable
    fontSize: 8.5rem
    fontWeight: 800
    lineHeight: 0.88
    letterSpacing: "-0.055em"
    fontFeature: "tnum"
  display-outline:
    fontFamily: Manrope Variable
    fontSize: 4.5rem
    fontWeight: 700
    lineHeight: 0.95
    letterSpacing: "-0.045em"
    fontFeature: "tnum"
  h1:
    fontFamily: Manrope Variable
    fontSize: 2.125rem
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.025em"
  h2:
    fontFamily: Manrope Variable
    fontSize: 1.5rem
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  h3:
    fontFamily: Manrope Variable
    fontSize: 1.0625rem
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: Manrope Variable
    fontSize: 0.875rem
    fontWeight: 450
    lineHeight: 1.55
    letterSpacing: "0em"
  body-lg:
    fontFamily: Manrope Variable
    fontSize: 1rem
    fontWeight: 450
    lineHeight: 1.6
    letterSpacing: "0em"
  message:
    fontFamily: Manrope Variable
    fontSize: 0.9375rem
    fontWeight: 450
    lineHeight: 1.6
    letterSpacing: "0em"
  number:
    fontFamily: Manrope Variable
    fontSize: 1.5rem
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  meta:
    fontFamily: Manrope Variable
    fontSize: 0.75rem
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0em"
  micro:
    fontFamily: JetBrains Mono Variable
    fontSize: 0.6875rem
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "0.08em"
    fontFeature: "tnum"
rounded:
  none: 0px
  xs: 2px
  sm: 4px
  md: 6px
  full: 999px
spacing:
  xxs: 2px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  xxl: 32px
  xxxl: 48px
  huge: 64px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-brand}"
    rounded: "{rounded.sm}"
    padding: 12
    height: 44
  button-primary-hover:
    backgroundColor: "{colors.brand-hover}"
    textColor: "{colors.on-brand}"
    rounded: "{rounded.sm}"
    padding: 12
    height: 44
  button-primary-light:
    backgroundColor: "{colors.primary-light}"
    textColor: "{colors.on-brand-light}"
    rounded: "{rounded.sm}"
    padding: 12
    height: 44
  button-primary-hover-light:
    backgroundColor: "{colors.brand-hover-light}"
    textColor: "{colors.on-brand-light}"
    rounded: "{rounded.sm}"
    padding: 12
    height: 44
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: 12
    height: 44
  button-secondary-light:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.sm}"
    padding: 12
    height: 44
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: 12
    height: 44
  input-light:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.sm}"
    padding: 12
    height: 44
  badge-neutral:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.ink-2}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-neutral-light:
    backgroundColor: "{colors.surface-2-light}"
    textColor: "{colors.ink-2-light}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-success:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.brand}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-success-light:
    backgroundColor: "{colors.brand-soft-light}"
    textColor: "{colors.brand-light}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-danger:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.danger}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-danger-light:
    backgroundColor: "{colors.danger-soft-light}"
    textColor: "{colors.danger-light}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-error:
    backgroundColor: "{colors.error-soft}"
    textColor: "{colors.error}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-error-light:
    backgroundColor: "{colors.error-soft-light}"
    textColor: "{colors.error-light}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-warning:
    backgroundColor: "{colors.warning-soft}"
    textColor: "{colors.warning}"
    rounded: "{rounded.xs}"
    padding: 6
  badge-warning-light:
    backgroundColor: "{colors.warning-soft-light}"
    textColor: "{colors.warning-light}"
    rounded: "{rounded.xs}"
    padding: 6
  tab-active:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.brand}"
    rounded: "{rounded.xs}"
    padding: 8
  tab-active-light:
    backgroundColor: "{colors.brand-soft-light}"
    textColor: "{colors.brand-light}"
    rounded: "{rounded.xs}"
    padding: 8
  sheet:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
  sheet-light:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.none}"
  page-canvas:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
  page-canvas-light:
    backgroundColor: "{colors.canvas-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.none}"
  brand-plate:
    backgroundColor: "{colors.plate}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xs}"
  section-rule:
    backgroundColor: "{colors.line}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
  section-rule-light:
    backgroundColor: "{colors.line-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.none}"
  section-boundary:
    backgroundColor: "{colors.line-strong}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
  section-boundary-light:
    backgroundColor: "{colors.line-strong-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.none}"
  control-edge:
    backgroundColor: "{colors.control}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
  control-edge-light:
    backgroundColor: "{colors.control-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.sm}"
  muted-label:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    rounded: "{rounded.none}"
  muted-label-light:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.muted-light}"
    rounded: "{rounded.none}"
  muted-mark:
    backgroundColor: "{colors.faint}"
    textColor: "{colors.plate}"
    rounded: "{rounded.full}"
  muted-mark-light:
    backgroundColor: "{colors.faint-light}"
    textColor: "{colors.canvas-light}"
    rounded: "{rounded.full}"
---

## Overview

**Nocturne Signal Desk** is the existing "night-watch operations console" identity, sharpened into a
ledger you read rather than a dashboard you admire. GMW is a public, read-only Discord moderation
watcher. Its first job is to let a reader answer two questions quickly: **is the record moving, and
what was decided?** The interface therefore leads with the live record (queue, verdicts, messages),
not with a headline or a stack of cards.

Five decisions shape every page:

1. **A band, not a box.** Structure comes from 1px rules, a margin column, numbered section headings,
   and a 1px-gap readout grid. Cards with radius, border, and shadow are not the default container.
2. **One poster number per page.** The primary readout is filled ink at poster scale; the secondary
   readout is outlined. Everything else is a ledger number or a label.
3. **One accent with a job.** Signal mint means live, current, chosen, clean, or the primary action.
   Coral is reserved for deleted/enforcement danger; lavender for analysis error; amber for
   in-flight, pending, or warning. Status is always carried by text and, where useful, shape — never
   colour alone.
4. **Absence is never health.** Zero, empty, and unrecorded values render as an em dash, a neutral
   hatch, or an explicit empty state — never a full green bar, a green zero, or a reassuring score.
5. **The record is inspectable.** Every decision exposes its reason, categories, model confidence,
   attempts, actions, extras, and message ID in place. Nothing is hidden behind a novelty interaction.

The six durable rules from the rebuild:

- **Typefaces by role:** Manrope Variable for UI, numbers, and prose; JetBrains Mono Variable for
  metadata, IDs, timestamps, section indexes, and tabular counters. No third family.
- **Data before decoration:** the first operational band starts within the first viewport after a
  compact page masthead; no page-heading eyebrow and no 60px editorial title above data.
- **Sections are numbered in reading order:** `01`, `02`, `03` in the margin and kicker; the kicker
  labels the section, it does not sit above the page title.
- **One primary button per viewport:** mint fill is reserved for the page's main next action. Other
  actions are secondary, quiet, or icon-only.
- **Motion marks arrival and change only:** no looping bloom, pulsing dots, scanlines, or scroll
  theatre.
- **Both themes are the same design, not an inversion:** light is a cool paper desk with the same
  rules, same semantics, and separate contrast-verified ink and signal values.

## Colors

Dark (`:root`, default) is deep navy with a faint 56px grid and a restrained mint bloom behind the
canvas. Light (`[data-theme="light"]`) is a cool paper surface over the same grid. The frontmatter
holds the dark value under the base name and the light value under the `-light` suffix.

| Token | Dark | Light | Job | Contrast proof |
|---|---|---|---|---|
| `canvas` | `#05080D` | `#EEF2F6` | Page ground; the grid sits on it | — |
| `surface` | `#0B1119` | `#FFFFFF` | Rail, top bar, inputs, overlays | ink 16.6 / 18.4 |
| `surface-2` | `#0E1620` | `#F5F8FB` | Selected quiet row, badge ground | ink-2 10.3 / 9.1 |
| `ink` | `#E9F1F8` | `#0C1520` | Primary text and poster numbers | 17.6 / 16.3 on canvas |
| `ink-2` | `#B6C5D4` | `#33465A` | Secondary prose, intros, notes | 10.8 / 9.7 on surface |
| `muted` | `#8898AB` | `#586A7C` | Labels and supplementary UI | 6.4 / 5.6 on surface |
| `faint` | `#7B8C9E` | `#56677B` | Lowest text tier, metadata | 5.5 / 5.8 on surface |
| `line` | `#1A2532` | `#D8E0EA` | Hairline rules, row dividers | — |
| `line-strong` | `#2B3A4B` | `#B3C1D0` | Section boundary, table header rule | — |
| `control` | `#51667C` | `#7C8C9E` | Control border (non-text 3:1) | 3.2 / 3.4 on surface |
| `brand` | `#3DF2B2` | `#0A6A52` | Live/clean/active/focus/primary action | 13.1 / 6.6 on surface |
| `brand-hover` | `#63F8C4` | `#085A46` | Primary hover only | — |
| `brand-soft` | `#0F2A25` | `#E2F2EC` | Active nav/tab/badge ground | brand on soft ≥ 5.2 |
| `on-brand` | `#032018` | `#FFFFFF` | Text on a mint fill | 11.9 / 6.6 |
| `danger` | `#FF6F61` | `#A0362A` | Deleted/enforcement/negative action | 6.9 / 6.9 on surface |
| `danger-soft` | `#261315` | `#FDECEA` | Danger badge ground | 6.5 / 6.0 |
| `error` | `#B592FF` | `#5A3FA0` | Analysis error, not enforcement | 7.7 / 7.9 on surface |
| `error-soft` | `#1C1630` | `#F1ECFA` | Error badge ground | 7.1 / 6.8 |
| `warning` | `#FFC061` | `#8A5A00` | In-flight, pending, retry, warning | 11.7 / 5.9 on surface |
| `warning-soft` | `#241D10` | `#FDF4E3` | Warning badge/advisory ground | 10.3 / 5.4 |
| `plate` | `#05080D` | `#05080D` | Fixed dark stage for pixel-art logo/avatar | not text |

**Semantic mapping — do not remap.** Mint (`brand`) = clean, healthy, live, selected, focus, primary
action. Coral (`danger`) = deleted verdicts, enforcement danger, failed destructive actions. Lavender
(`error`) = analysis or process error. Amber (`warning`) = in-flight, pending, retry, or warning. A
queue entry in recovery is amber, not coral: it is unfinished process, not an enforcement result.
Counts are never tinted by themselves; the verdict word and badge carry the meaning.

`line-strong` is a grouping rule, not a control boundary. `control` is the minimum border for inputs,
selects, and secondary buttons so their boundary reaches 3:1 against the adjacent surface. Focus is a
2px `brand` perimeter with 2px offset; on a filled mint button it reads against the canvas outside
the fill. Raw values live only in `tokens.css` on `:root`/`[data-theme="light"]`; the Tailwind bridge
is `@theme inline` aliasing separate `--n-*` properties and never holds literals.

## Typography

**Manrope Variable** does the talking: h1–h3, prose, buttons, and all figures. **JetBrains Mono
Variable** does the measuring: section indexes, IDs, timestamps, count labels, units, and the 11px
metadata floor. Both are already installed through `@fontsource-variable`; no new font dependency.

- **Page masthead:** h1 at 28–34px, weight 700, `-0.025em`; a single 14–15px secondary intro line,
  maximum 70ch. No eyebrow, no terminal period, no 60px title. The poster in the first band is the
  page's display type.
- **Poster readout:** weight 800, line-height 0.88, tracking `-0.055em`, tabular lining numerals.
  Size is container-relative: `clamp(3.5rem, 17cqi, 8.5rem)` inside a `.readout-poster` container, so
  long totals scale down instead of wrapping or overflowing at 390px.
- **Outlined readout:** the same family at `clamp(2.5rem, 8cqi, 4.5rem)`, transparent fill with a
  1px ink stroke. It is always secondary to one filled poster on the page and always has a label.
- **Prose:** UI body 14px/1.55 at weight 450; message text 15px/1.6, max 72ch. Long-form Welcome
  intro 16–18px/1.6. The 11px floor applies to metadata only; no body copy below 12px, no metadata
  below 11px.
- **Kickers and indexes:** JetBrains Mono Variable, 11px, weight 500, uppercase, tracking 0.08em,
  colour `muted`. They number and label a section inside the record; they never appear above h1.
- **Numbers:** every count, percentage, confidence, timestamp, and ID uses
  `font-variant-numeric: tabular-nums lining-nums`. Changing values must not shift the layout.
- **Wrapping:** `text-wrap: balance` on h1–h3 and readout labels where short; `text-wrap: pretty` on
  prose. IDs and long tokens break with `overflow-wrap: anywhere`; body never overflows the viewport.

## Layout

The app is a 3-zone console: fixed left rail, sticky top bar, and a scrolling content frame. The rail
is 236px on screens ≥1024px and becomes an off-canvas drawer below that. The top bar is 60px desktop
and tablet, 56px mobile; below 768px a 34px sticky status strip shows the pipeline label in text with
its dot (the live indicator is no longer hidden on small screens).

- **Content frame:** fluid with `max-width: 1320px`, centred inside the main column, padding
  `clamp(20px, 3.2vw, 44px)`. At 1440px the rail leaves a 1204px column and roughly 1132px of content;
  at 390px the usable width is 350px with 20px gutters. `scrollbar-gutter: stable` prevents layout
  shift when the assistant sheet locks scroll.
- **Vertical rhythm:** page masthead bottom rule → 24px → lead band → 40–48px → ruled sections. Each
  section is separated by a `line-strong` top rule and 24–32px of padding, not a card margin. The
  spacing scale in the frontmatter is the only spacing authority (`xxs` 2px through `huge` 64px).
- **Bands:** `.rule-band` = top rule + optional bottom rule + section heading; no background, no
  radius, no shadow. `.split-band` = two sections sharing one horizontal rule set, separated by a
  vertical 1px rule at ≥1024px, stacking with a horizontal rule below that. `.readout-grid` uses
  `gap: 1px` with `background: var(--n-line)` so the gaps are the rules; cells stay on `canvas`
  ground, never raised white blocks.
- **Section heading:** `.section-heading` is a 3-column grid: a fixed 40px mono index (`01`), a kicker
  + h2 stack, and a right-aligned aside (selection readout, count, badge, or link). The index is
  decorative (`aria-hidden`); the h2 carries `id` and names the section. At mobile the index column
  narrows to 28px and the aside can wrap below.
- **Ledger rows:** lists are rows separated by 1px `line` rules with zero outer box. Each row has
  leading metadata in mono (rank, time, ID), a flexible main column (`min-width: 0`), and trailing
  values in tabular figures. The whole row is clickable only when it is a link; otherwise actions
  are real buttons.
- **Record rows (Messages/Moderation):** from ≥1280px, a 3-track grid: 36px avatar gutter,
  `minmax(0, 1fr)` content, and a 300px receipt aside. The receipt (analysis) is after the main
  content in DOM order; below 1280px it drops under the content and spans its full width. Expanding
  `See reasoning chain, evidence & history` breaks the row back to 2 tracks and moves the receipt
  into a full-width ledger sub-band under the main content, owned by one `line-strong` top rule;
  `.record-receipt` is an inline-size container so narrow receipts fall back to one column without
  a viewport gate. At ≥1024px the expanded `.analysis-details` flows as two columns
  (description + chain | evidence + actions + attempts) with metadata spanning full width. Discord
  extras stay in the main column and may be tall; they never overlap or push the receipt into
  horizontal scroll.
- **Sticky filter ground:** the Messages `.archive-toolbar` sits on `canvas` with a `line-strong`
  bottom rule so it stays legible while scrolling without becoming an opaque `surface` slab; its
  inputs and buttons keep `surface` with `control` borders. The masthead bottom rule is the only
  rule above the lead band; first bands do not repeat it.
- **Page count:** Dashboard = masthead + lead band (no index) + 5 numbered sections, with 2 split
  bands. Messages = masthead + lead readout pair + sticky filter bar + records toolbar + day groups.
  Moderation = masthead + pipeline (01) + enforcement audit (02) + decision ledger (03). Welcome =
  lead + flow (01) + split "palette / limits" (02/03) + closing CTA. Error = one stage, no sections.
- **Responsive gates:** 1440px full console; 1024px rail present, splits still side by side only
  where each column keeps ≥320px; below 1024px rail becomes a drawer; below 768px mobile top bar +
  status strip + stacked bands; 390px target has zero horizontal overflow. Touch targets are 44px
  on coarse pointers/mobile and 40px on desktop; inputs are at least 16px on mobile to prevent iOS
  zoom. No fixed-width pixel art larger than its content box.

## Elevation & Depth

Depth is mostly **tonal stepping and rules**: canvas → surface → surface-2, each 1–2 value steps
apart, plus the fixed grid/bloom ground at z-index 0. Panels are not elevated. There is no soft
drop shadow on cards, rows, or buttons. Hover uses background/border changes, never lift or scale.

Layered surfaces, in order: ground (0) → app content (1) → sticky top bar/strip and rail (30) →
drawer scrim (60) → drawer (70) → assistant dialog/backdrop (top layer via native `<dialog>`) →
toast/live region (90). The only shadow token is for the two overlay surfaces that physically sit
above the page: the assistant sheet and mobile drawer use
`--n-sheet-shadow` (dark `0 24px 80px rgba(0,0,0,.55)`; light `0 24px 64px rgba(12,21,32,.18)`).
Scrims are `rgba(3,6,10,.72)` dark and `rgba(12,21,32,.42)` light. Pixel-art logo and assistant
avatar sit on `plate` (`#05080D`) in both themes so the assets never melt into paper.

## Shapes

Nocturne is square by default. Only controls and badges earn a radius:

- `none` (0px): bands, ledgers, rows, sheets, dialogs, structural rules.
- `xs` (2px): badges, tags, avatars, active tab fills.
- `sm` (4px): buttons, inputs, selects, search fields, small controls.
- `md` (6px): message bubbles and code/embed details inside a record.
- `full` (999px): status dots only (6px circles). Badges are **not** pills.

Rules are always 1px; section boundaries use `line-strong`, row dividers use `line`. Focus outlines
are 2px with 2px offset and are never clipped by overflow containers. Segmented verdict bars are
square-ended with 1px surface gaps so segments are countable and distinct.

## Motion & Micro-interaction

**Idea: arrival, then change.** A page's bands arrive once in reading order (8px rise + fade, 360ms,
`cubic-bezier(0.22, 1, 0.36, 1)`, 50ms stagger capped at 240ms). After that, only data changes move:
changed primary numbers replay a 420ms tick from `brand` to `ink`; newly inserted rows settle with
`@starting-style`; chart bars rise once from the baseline (420ms, 18ms stagger); the assistant sheet
and drawer enter with a 220–240ms slide/fade. Nothing loops, pulses, scans, or plays on scroll.

- Tokens: `--n-duration-fast: 140ms`, `--n-duration-base: 220ms`, `--n-duration-enter: 360ms`,
  `--n-duration-slow: 420ms`; `--n-ease-out: cubic-bezier(0.22, 1, 0.36, 1)`;
  `--n-ease-standard: cubic-bezier(0.4, 0, 0.2, 1)`.
- Hover/focus colour changes: 140ms on exact colour/background/border properties only, gated by
  `@media (hover: hover)` for hover.
- GSAP is removed. All arrival and change motion is CSS on existing DOM plus a tiny value-key remount;
  no selectors queried from JS, no inline colour mutation, no `ScrollTrigger`, no counters typed via
  `textContent`. Remove `gsap` and `@gsap/react`, and delete the ScrollTrigger registrations from
  Shell, Dashboard, Messages, and Moderation.
- Reduced motion: `@media (prefers-reduced-motion: reduce)` sets `animation: none !important` and
  `transition: none !important` on all elements (and disables smooth scrolling). Pages render the
  final state immediately; dialogs/drawers still open and close without animation; `@starting-style`
  opacity never leaves content hidden because no transition runs.

## Voice & Content Strategy

Default language is Indonesian; English is a complete secondary dictionary with the same key shape.
Every visible string comes from the i18n dictionaries, and plural keys use `_one`/`_other`. Voice is
plain, procedural, and non-reassuring: name the field, state what was recorded, and separate the AI
recommendation from bot execution. Never call a `deleted` status "delete executed", never turn a
percentage into a safety score, and never describe missing data as clean or healthy. Welcome explains
only facts the pipeline actually records and contains no invented numbers.

## Components

- **Button:** primary mint fill (`{components.button-primary}`), secondary surface with a
  `{colors.control}` border, quiet text-only, and danger for destructive confirmation. Minimum 44px
  tall on touch, 40px desktop; label is always a real word or short phrase, with an icon only as
  support. Icon-only buttons carry `aria-label` and a title, and hit 44×44 on mobile.
- **Inputs and selects:** visible label above each field, 16px text on mobile, 1px `control` border,
  4px radius; focus uses the global ring. Search is a real labeled field; typing applies after a
  short debounce, Enter applies now.
- **Badge:** tone follows the semantic mapping, always dot + word, never colour alone. Neutral badges
  use `surface-2`/`ink-2`; soft tone badges use the tone's `-soft` ground and tone text. No pill
  radius.
- **Status dot:** 6px circle, decorative (`aria-hidden`); it must be adjacent to a text label.
- **Readout:** poster, outlined, or plain; label + value + optional unit/note. Values are tabular and
  keyed to replay the 420ms tick when the value changes. `role="group"` with the label included.
- **Section heading, page header, date label:** rule-based, no containers. Page header carries only
  h1, intro, meta, and actions; section headings carry index, kicker, h2, aside.
- **Record:** square avatar tile (`plate`/tone), author + channel + time, verdict badge, message
  body, Discord extras, ID/footer flags, and the analysis receipt. The receipt's expand/collapse is
  the only disclosure inside a normal record; all of it keeps its existing data-test hooks.
- **Refresh / error banners:** full-width ruled banners, not floating toasts. Refresh banner uses
  `role="status"` + `aria-live="polite"`; error banner uses `role="alert"`. Refresh never reorders
  the reader's current list; the banner offers the reload.
- **Filter tabs:** `role="group"` with `aria-pressed` buttons, each 44px tall on touch, showing
  label + tabular count. The selected tab uses `brand-soft` ground and a 2px brand underline; it is
  not a pill.
- **Assistant sheet:** a native `<dialog>` on desktop from the right (440px wide, full height, square
  corners) and a full-screen sheet on mobile; native focus containment, Escape close, restore focus
  to trigger, scroll lock while open. Never a floating card. Empty state carries three suggestion
  buttons; clear history is a two-step inline confirmation.
- **Mobile navigation drawer:** off-canvas panel from the left, overlay scrim, close button, Escape
  and route-change close, focus trap, scroll lock, `inert` when closed. On desktop the same markup is
  the static rail landmark. Language switch lives in the drawer below 768px.
- **Standalone frame (Welcome/Error):** a slim top bar with brand, theme toggle, and language
  switcher; no rail, no assistant, no workspace chrome. Error actions are a single primary recovery
  link to `/dashboard`.

## Do's and Don'ts

**Do**

- Do start every page with the compact page header, then the first operational band; let a poster
  number or pipeline carry the first impression.
- Do use rules, margin columns, section indexes, and 1px-gap readout grids before reaching for a
  container. Use `surface` only for the rail, sticky top bar, inputs, overlays, and genuinely raised
  chrome; page-ground bands and sticky in-page filter bars stay on `canvas`.
- Do keep the five semantic mappings intact in both themes; test every badge/word pair, not only the
  colour.
- Do show absence as `—`, neutral hatch, or explicit empty copy. A zero queue is not a green win.
- Do keep all real features reachable: URL filters, cursor pagination, realtime refresh banner,
  analysis receipts, Discord extras, assistant history/send/delete/suggestions, locale switch, theme
  toggle, reduced motion, `aria-pressed` tabs, live regions.
- Do reference tokens in components (`{colors.brand}`, `{rounded.sm}`); keep raw values only in the
  `:root`/`[data-theme="light"]` blocks of `tokens.css`.
- Do keep target sizes, visible focus, textual status, and 16px mobile inputs in every new control.
- Do test 390 and 1440 in both themes, keyboard-only, reduced motion, and with long content/long
  counts before calling a page done.

**Don't**

- Don't add an eyebrow, terminal period, or large editorial heading above every page; don't repeat
  the same counts in a hero, a card row, a legend, and a footnote.
- Don't use rounded cards with uniform padding, icon-in-tinted-squircle filler, hover lift, gradient
  text, glassmorphism, badges as pills, or a shadow on non-overlay surfaces.
- Don't use mint for zero/empty data, coral for queue recovery, lavender for enforcement, or amber
  for a completed clean result. Don't use colour as the only status signal.
- Don't add new animations, looping ambience, scroll-triggered reveals, or GSAP selectors; don't
  animate `all` or layout properties.
- Don't use raw literals inside `@theme inline`; alias the theme-switching `--n-*` properties.
- Don't use the unrelated `.playwright-mcp/nous-redesign` warm-paper/NOUS concept or any external
  template as a visual source. This system is a code study for this repo only.
- Don't invent statistics, endpoints, verdict types, or guarantees. Welcome describes only the
  recorded pipeline; unverified backend shapes stay unused.
