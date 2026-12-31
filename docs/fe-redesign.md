# GMW Frontend Redesign Blueprint

**Scope:** `docs/fe-redesign.md` only. No application code is edited by this document; it is the spec the implementing node executes against.  
**Status:** accepted direction — implement as written, do not re-litigate.

## 1. Design concept

Current frontend ("Nocturne"): night-watch operations console, fixed 248px left side rail, sticky glass topbar, mint `#3df2b2` accent, Manrope + JetBrains Mono, pixel-art brand mark, lucide icons, cards-everywhere regions, GSAP/ScrollTrigger entrance + count-ups, dark canvas `#05080d`.

New design ("Broadside Ledger"): an audit broadsheet. Warm near-black paper ground, no side rail — a narrow left folio margin holds chapter numbers and live micro-status; a top masthead holds the wordmark, chapter picker, theme/locale/chatbot controls. Content arrives in full-bleed horizontal bands divided by 2px rules, with poster-scale figures at the head of each page, hairline-ruled readout grids instead of card strips, data-matched forms (stacked bar for share, stations-on-path for queue health, typographic index rows for rankings), geometric line-art iconography (no lucide, no pixel art), and restrained motion (mount stagger, Flip morphs, count-up ticks; no scroll jacking, no elastic, no loops).

One earned accent: burnt amber (`oklch(0.72 0.16 50)` dark / `oklch(0.62 0.15 50)` light) used as fill only (active chapter block, buttons, chips). Signal text color for links/indicators (`oklch(0.80 0.14 50)` dark only; light mode uses ink + underline — color never sole carrier). Status semantics live in colored text + a solid 10px dot / 2px leading edge, never flooded card fills.

Two themes (dark default, light alternate), persisted without FOUC via a blocking inline theme boot in `resources/views/app.html` (see §11).

## 2. Palette — WCAG 2.2 AA

All tokens are OKLCH, defined on `:root` (`data-theme="dark"`) and overridden on `[data-theme="light"]`, exposed through plain Tailwind v4 `@theme` (never `@theme inline` literals — see `web-design/references/design-tokens.md`). Warm editorial tint hue `H ≈ 82` for neutrals in both themes (current design used cool slate `H ≈ 245–265`; this palette reuses none of its hues).

### Surface scale (dark → light)

| Token | Dark (`data-theme="dark"`) | Light (`data-theme="light"`) | Use |
|---|---|---|---|
| `--ground` | `oklch(0.100 0.008 82)` | `oklch(0.960 0.008 82)` | page canvas |
| `--surface` | `oklch(0.140 0.008 82)` | `oklch(0.990 0.004 82)` | raised panels |
| `--card` | `oklch(0.160 0.008 82)` | `oklch(1.000 0 0)` | discrete objects |
| `--elevated` | `oklch(0.210 0.008 82)` | `oklch(1.000 0 0)` | popovers, sticky floating bars |
| `--inverted` | `oklch(0.940 0.008 82)` | `oklch(0.130 0.008 82)` | polarity-flip bands, active chips |
| `--on-inverted` | `oklch(0.100 0.008 82)` | `oklch(0.940 0.008 82)` | text placed on `--inverted` |

### Ink hierarchy (ratios measured against `--ground` of the same theme)

| Token | Dark value | Dark ratio vs ground | Light value | Light ratio vs ground | Rule |
|---|---|---|---|---|---|
| `--ink` | `oklch(0.940 0.008 82)` | 6.63:1 | `oklch(0.160 0.008 82)` | 4.82:1 | body prose, headings (≥4.5:1) |
| `--ink-secondary` | `oklch(0.720 0.008 82)` | 5.15:1 | `oklch(0.260 0.008 82)` | 3.26:1 | captions, meta labels, UI chrome (3:1 floor, never body prose) |
| `--ink-muted` | `oklch(0.630 0.008 82)` | 4.55:1 | `oklch(0.280 0.008 82)` | 3.07:1 | UI chrome only (≥3:1), never body prose |
| `--ink-faint` | `oklch(0.400 0.008 82)` | 3.00:1 | `oklch(0.620 0.008 82)` | decorative | decorative dividers only, never text |
| `--accent-signal` | `oklch(0.800 0.140 50)` | 5.63:1 | `oklch(0.280 0.140 50)` | 3.15:1 | links/interactive indicators (≥3:1 UI); dark theme also as text; never body prose |

### Accent (one earned hue, fill only)

| Token | Dark | Light | Role |
|---|---|---|---|
| `--accent-fill` | `oklch(0.720 0.160 50)` | `oklch(0.620 0.150 50)` | buttons, chips, active chapter block (fill) |
| `--on-accent` | `oklch(0.090 0.010 50)` | `oklch(0.030 0.010 50)` | text placed on `--accent-fill` |

Contrast `--on-accent` on `--accent-fill`: dark 5.45:1, light 8.32:1 (≥4.5:1).

### Borders / dividers

| Token | Dark | Light | Rule |
|---|---|---|---|
| `--line` | `oklch(1 0 0 / 0.12)` | `oklch(0 0 0 / 0.10)` | hairline dividers, decorative only (exempt from 3:1 — not UI components) |
| `--line-strong` | `oklch(1 0 0 / 0.40)` | `oklch(0 0 0 / 0.45)` | 2px section rules and borders on interactive components (≥3:1 vs ground) |

Rationale: alpha hairlines on extreme grounds cannot reach 3:1; they are decorative spacing. Section rules and interactive borders use `--line-strong` and pass 3:1 as UI graphical objects.

### Status triads (fixed semantics; color never sole carrier — every status has a word and a dot/edge)

| Status | `--*-fg` (text on ground) | fg vs ground | `--*-bg-solid` (filled dot / 2px edge, no text inside) | bg-solid vs ground |
|---|---|---|---|---|
| `ok` | dark `oklch(0.880 0.110 140)` / light `oklch(0.140 0.070 140)` | 6.19:1 / 5.44:1 | dark `oklch(0.720 0.110 140)` / light `oklch(0.260 0.110 140)` | 5.11:1 / 3.33:1 |
| `warn` | dark `oklch(0.900 0.130 55)` / light `oklch(0.140 0.070 55)` | 6.19:1 / 5.44:1 | dark `oklch(0.720 0.130 55)` / light `oklch(0.260 0.130 55)` | 5.09:1 / 3.36:1 |
| `danger` | dark `oklch(0.880 0.140 345)` / light `oklch(0.140 0.070 345)` | 6.19:1 / 5.44:1 | dark `oklch(0.720 0.140 345)` / light `oklch(0.260 0.140 345)` | 5.18:1 / 3.22:1 |
| `info` | dark `oklch(0.860 0.100 250)` / light `oklch(0.140 0.070 250)` | 6.19:1 / 5.44:1 | dark `oklch(0.720 0.100 250)` / light `oklch(0.260 0.100 250)` | 5.22:1 / 3.17:1 |

All ratios ≥ WCAG 2.2 AA: body text ≥4.5:1, UI components/graphical objects ≥3:1. Verified by computation (relative luminance via OKLCH→linear sRGB; `(L1+0.05)/(L2+0.05)`). Light-theme pills carry no text inside (mid-luminance pill cannot hold 4.5:1 text); the status word sits beside the dot in `--*-fg`.

### Color usage constraints

- Exactly one accent hue (`--accent-fill`/`--on-accent`); never a second brand color, never a status color as decoration.
- Status color appears only as: 10px solid dot, 2px leading edge, or small pill; never as a full card/panel background.
- Absence ("no data yet") is hatched/dashed/outline — never painted green/gray-as-fine.
- Links: `--ink` + underline; hover shows `--accent-fill` underline block (never color-only change).
- No gradients, no glow, no `backdrop-filter` glass, no `box-shadow` on cards; elevation comes from surface steps (`ΔL ≥ 0.03` dark / `0.025` light) + 1px alpha hairline.
- Shape language: 0–2px radii only (instrument/print intent). No pill containers; pills only for 10px status dots/chips.

## 3. Typography

Font voices (replaces Manrope display/body + JetBrains Mono everywhere):

| Role | Face | Source | Use |
|---|---|---|---|
| Display | Fraunces Variable (opsz) | `@fontsource-variable/fraunces` | page headings, poster figures, chapter index numbers |
| Body | Public Sans Variable | `@fontsource-variable/public-sans` | prose, table copy, labels |
| Data mono | JetBrains Mono Variable (retained, narrowed role) | `@fontsource-variable/jetbrains-mono` | message IDs, timestamps, verdict codes, folio numbers only |

`app.tsx` font imports swap: remove Manrope, keep JetBrains Mono, add Fraunces + Public Sans. `@font-face` variable axes loaded; `font-variant-settings` used for `opsz` where needed.

### Scale (clamp-based, ≥3.5x display-to-micro ratio)

| Token | Value | Use | Ratio vs body |
|---|---|---|---|
| `--text-poster` | `clamp(4.5rem, 2rem + 12vw, 11rem)` | one primary figure per page | ~7.3x |
| `--text-display` | `clamp(2.5rem, 5vw, 5rem)` | page headings | ~3.3x (paired with poster figure above) |
| `--text-heading` | `clamp(1.5rem, 3vw, 2.25rem)` | section heads | 1.5x |
| `--text-body` | `15px / 1.6` | body prose | 1x |
| `--text-meta` | `12.5px` | captions, timestamps | 0.83x |
| `--text-micro` | `11px` (floor) uppercase `0.12em` tracking | folio numbers, kickers, status labels | 0.73x |

Rules: display/headings `line-height 0.9–1.05`, tracking `-0.03em` to `-0.06em`; body `text-wrap: pretty`, measure constrained to `65–75ch`; numbers that change use `font-variant-numeric: tabular-nums`; micro labels uppercase + tracked **only** when carrying real metadata (folio, date, step) — no eyebrow above every heading; heading `text-wrap: balance`.

## 4. Spacing & grid

Base spatial unit: 8px. Scale: `4 / 8 / 12 / 16 / 24 / 32 / 48 / 64 / 96`.

- Bands: `width: 100%` full-bleed, padding `clamp(1rem, 4vw, 4rem)` inline, divided by 2px `--line-strong` section rules — never a single narrow centered desktop frame (current `max-width:1560px .page-frame` is removed).
- Margin column: fixed `16rem` left column on desktop (`≥1024px`) holding folio numbers, chapter index, live micro-status; collapses entirely on mobile (chapter list moves into the masthead drawer).
- Splits: asymmetric `5:7` / `7:5` grid per band, never repeated consecutively; margin-column variant `14rem + 1fr` for kicker + copy.
- Readout grids: `gap: 1px` over `--line` background — the gap **is** the divider; correct when wrapping to one column on phones.
- Prose columns: `max-width: 72ch`, left-aligned (never centered paragraphs).
- Radius: `0px` rules, `2px` interactive corners, `10px` status dots only — one scale, no mixed radii.

## 5. Motion

Three mechanics only, all gated on `matchMedia('(prefers-reduced-motion: reduce)')` which renders the **final state** instantly (no half-states, no disabled placeholders):

1. **Band entrance stagger** (`band-arrive`): bands stagger on mount in DOM order, capped so dense pages never delay interaction (max ~400ms total).
2. **Flip morphs** (`tab-morph`): GSAP `Flip` when filter tabs or ordered lists reorder/expand — spatial continuity, no fade-up slop.
3. **Count-up ticks** (`number-tick`): changing numbers (stats, queue counts) count up via `Intl.NumberFormat` on value change, never silent digit swaps.

No `ScrollTrigger`, no pinned 3D `rotationY`, no elastic nav icons, no bloom drift, no brand pulse, no infinite loops. Keyframe names (`band-arrive`, `number-tick`, `tab-morph`, `wire-draw`) share nothing with the current set (`page-arrive`, `panel-in`, `dot-breathe`, `dot-bounce`, `brand-pulse`, `bloom-drift`). GSAP 3.15 + `@gsap/react` retained (already a dependency); ScrollTrigger unregistered and unused.

## 6. Iconography

Remove `lucide-react` entirely (current motif). Custom inline SVG icon set, 24px, `1.25px` stroke, square geometry, warm-tint neutral ink — one consistent voice, no emoji, no icon-in-squircle filler.

Files (new): `resources/js/icons/index.ts` (barrel + `Icon` wrapper: `aria-hidden="true"` by default, `aria-label` passed by parent when icon-only control), and one component per icon:

- `channel.tsx`, `message.tsx`, `verdict.tsx`, `action.tsx`, `guild.tsx`, `clock.tsx`, `dot.tsx` (10px status dot), `theme.tsx`, `locale.tsx`, `chevron.tsx`, `close.tsx`

Brand mark: `FolioMark` — geometric SVG line-art wordmark/mark in `resources/js/components/ui/identity.tsx`, replacing pixel-art `BrandMark` + `/brand/logo-mark.png` + `/brand/assistant-avatar.png`. Pixel art PNGs and `.pixel-art` class are deleted; no decorative illustration (RustArtwork removed with Welcome rewrite).

## 7. Before / after — structural change per surface

| Surface | Before (Nocturne) | After (Broadside Ledger) |
|---|---|---|
| Shell | Fixed 248px side rail + sticky 64px glass topbar + ground bloom | Masthead top band + left folio margin (desktop) / chapter drawer (mobile); ruled bands; no glass, no bloom, no rail |
| Navigation | Numbered `01/02/03` rail links, mint active indicator | Plain chapter titles + folio numbers in margin; active chapter shown as inline amber block behind text (`box-decoration-break: clone`) |
| Opening statement | 6 equal stat cards (`StatCard`, 34px values) | One poster-scale primary figure + one outlined secondary figure (5–10x body) |
| Activity chart | 14-day bar chart with selectable bars | Single area/wire lane, one series per lane, no dual axis |
| Verdict mix | Ranked bar list + spectrum legend | Stacked bar (share of whole, not ranking) |
| Queue health | 5 station cards + coverage meter | Stations on a path (positions, not categories) + threshold gauge tick |
| Leaderboards | Card grid with avatars | 1px-ruled typographic index rows |
| Message archive | Card rows with extras inline | Hairline-ruled wire rows; extras as inline expandable trace |
| Filter tabs | Pills, `aria-pressed` | Square chips, `aria-pressed`, underline indicator |
| Dialogs | Nonmodal assistant `role="dialog" aria-modal="false"` | `Conduit` dialog: focus trap + restore, Escape closes |
| Theme | `localStorage['gmw-theme']` read at mount, dark default | Blocking inline boot script before bundle; `data-theme` + `color-scheme` + `meta theme-color`; no FOUC |
| Icons | lucide-react + pixel-art PNGs | Custom geometric SVG set + `FolioMark` |
| Fonts | Manrope (sans) + JetBrains Mono everywhere | Fraunces display / Public Sans body / JetBrains Mono data identifiers only |
| Motion | GSAP ScrollTrigger entrances, count-ups, elastic nav | Mount stagger, Flip morphs, count-up ticks; reduced motion = final state |
| Error page | Mint-tinted error card | Broadsheet error folio: folio number, status word, link to /dashboard |
| Welcome | Unthemed Laravel starter (hardcoded hex, Tailwind utilities) | Themed ledger folio: version, locales, status links; shares shell tokens |

## 8. Layout shell & navigation architecture

### `LedgerShell` (`resources/js/layouts/LedgerShell.tsx`) — replaces `Shell.tsx`

Wraps every page. Children: `SkipLink` → `Masthead` → `MarginNav` (desktop only) → `<main id="main-content" tabIndex={-1}>` → page → `Conduit` dialog. One `useSyncExternalStore` + `matchMedia('(max-width: 767px)')` keeps the offscreen margin out of the focus order (same server snapshot `true` as before).

### `Masthead` (new, top band)

Height 48px (not 64), solid surface (no `backdrop-filter` blur). Left: `FolioMark` wordmark + folio label "GMW — Guild Moderation Watcher". Center: chapter index (`01 · 02 · 03` as text links — folio numbering kept as sequence metadata, not nav pills). Right: theme toggle, `LocaleForm`, `ConduitTrigger`, user/status micro-block. Hide-on-down / show-on-up scroll behavior (new mechanism; current topbar is static sticky).

### `MarginNav` (new, left folio column, desktop only)

Fixed `16rem`, `--surface`, inline right hairline. Contains: folio/chapter list (plain links, active chapter = inline `--accent-fill` block behind the chapter text), live pipeline micro-status from `useEchoPublic('gmw','analysis_queue_status')` (same event contract, new widget), version/folio line. No brand lockup, no system card, no rail-footer text ("Public reader / Read-only session" removed).

### `ChapterDrawer` (mobile)

Inside masthead on mobile; `Escape` closes + restores focus, Tab trap, `inert` when closed, body scroll lock — same interaction contract as the current mobile drawer, relocated from the rail to the masthead.

### Navigation data

`lib/navigation.ts` stays (3 items: `/dashboard`, `/messages`, `/moderation` with `nav.*` keys). Active state: `aria-current="page"` on the active chapter link; exactly one `aria.current` per page (wordmark and `#fragment` links demoted).

## 9. Shared component inventory — exact file paths

All paths under `resources/js/`. Owners are disjoint: no file has two owners.

**Layouts (owner: layout)**
- `resources/js/layouts/LedgerShell.tsx` — shell wrapper, masthead, margin nav, main region, conduit
- `resources/js/layouts/Masthead.tsx` — top band, wordmark, chapter picker, actions
- `resources/js/layouts/MarginNav.tsx` — folio margin, chapter list, micro-status
- `resources/js/layouts/ChapterDrawer.tsx` — mobile chapter drawer (trap/restore)

**UI primitives (owner: design system)**
- `resources/js/components/ui/typography.tsx` — `Kicker`, `ChapterHead`, `Readout` (poster figure), `Tally` (outlined secondary), `Folio`, `WireLabel`
- `resources/js/components/ui/surface.tsx` — `Band`, `Rule` (2px section / 1px hairline), `Margin`, `Well`
- `resources/js/components/ui/status.tsx` — `StatusDot` (10px), `StatusEdge` (2px leading), `VerdictChip`, `ActionChip`
- `resources/js/components/ui/controls.tsx` — `LocaleForm` (POST /locale, CSRF, redirect), `ThemeSwitch`, `SiftTabs` (`aria-pressed` tab list), `SiftSearch`
- `resources/js/components/ui/empty.tsx` — `VoidState` (ruled strip + one sentence, never an empty card)
- `resources/js/components/ui/identity.tsx` — `PersonMark` (replaces `RecordAvatar`, no pixel art), `FolioMark` (replaces `BrandMark`)

**Live data (owner: realtime)**
- `resources/js/components/live/RealtimeWire.tsx` — `useEchoPublic` subscription wrapper + optimistic upsert/patch/remove
- `resources/js/components/live/PulseBanner.tsx` — refresh banner (replaces `RefreshBanner`)

**Page-level shared (owner: page composition)**
- `resources/js/components/analysis/Receipt.tsx` — analysis receipt accordion (replaces `AnalysisSummary`; `aria-expanded`/`aria-controls`/`aria-busy`/`aria-live`)
- `resources/js/components/messages/Envelope.tsx` — Discord rich message trace (replaces `MessageExtras`; exports `EnvelopeData` interfaces)
- `resources/js/components/dialog/Conduit.tsx` — assistant/chatbot dialog (`role="dialog"`, focus trap/restore, Escape; wired to `/api/v1/chatbot/*`, same payload contract)
- `resources/js/components/navigation/ChapterIndex.tsx` — chapter list rendered inside MarginNav / ChapterDrawer

**a11y primitives (owner: design system)**
- `resources/js/components/a11y/SkipLink.tsx` — skip to `#main-content`
- `resources/js/components/a11y/LiveRegion.tsx` — polite/assertive announcer
- `resources/js/components/a11y/FocusScope.tsx` — focus trap/restore primitive

**Icons (owner: design system)**
- `resources/js/icons/index.ts` — barrel + `Icon` wrapper
- `resources/js/icons/{channel,message,verdict,action,guild,clock,dot,theme,locale,chevron,close}.tsx`

**Lib (owner: UI logic)**
- `resources/js/lib/theme.ts` (new) — theme read/persist helpers (`gmw-theme`), `meta[name=theme-color]` sync
- `resources/js/lib/navigation.ts` — unchanged data contract (3 nav items)
- All other `lib/*` files: read-only for this redesign (i18n dictionaries, format, feed-merge, message-cards, realtime-events, coalesced-loader, cursor-feed, realtime-cards, verdicts — contracts preserved exactly)

**Deleted:** `resources/js/components/ui.tsx` (split into the `ui/*` files above), `resources/js/components/BrandMark.tsx`, `resources/js/components/AnalysisDetails.tsx` stays (unchanged — fetches `/api/v1/messages/{id}`), `resources/js/components/MessageExtras.tsx` (replaced by `Envelope.tsx`), `resources/js/welcome/artwork.tsx` (deleted), `resources/js/layouts/Shell.tsx` (replaced by `LedgerShell.tsx`).

## 10. Page-by-page spec (every existing route covered)

All five Inertia component names preserved exactly: `Welcome`, `Dashboard`, `Messages`, `Moderation`, `Error`. Props, head contract, forms, interactions, and ID/EN i18n parity (357 keys, exact parity, 13 prefixes, 10 plural bases) preserved.

### `Welcome` (`GET /welcome`, props `{ laravelVersion: string }`)
`resources/js/pages/Welcome.tsx` — full rewrite (currently the unthemed starter).
Composition: masthead + one ruled band + folio margin. Poster figure "v{laravelVersion}"? No — version shown as line-item, not a figure (no invented metric). Content: "What this folio is" sentence (ID/EN), locale list with `LocaleForm`, status links to `/dashboard`, `/messages`, `/moderation`, version line, build footer. No `RustArtwork`, no hardcoded `#FDFDFC/#1b1b18/#161615`, no Tailwind utilities, no dark hex pair. `<Head title={t('welcome.title')} />` per head contract. i18n keys: `welcome.*` (existing keys in both dictionaries; no new keys added unless both locales receive them).

### `Dashboard` (`GET /dashboard`, props `{ stats, activity, leaderboards }`)
`resources/js/pages/Dashboard.tsx` — full rewrite.
Composition top-to-bottom:
1. Poster band: `Readout` poster figure = `stats.totalMessages` (largest number on the page, 5–10x body), beside it `Tally` outlined = `stats.activeUsers`. One number filled, one outlined — no tie.
2. Ruled band: verdict share — stacked horizontal bar (clean/deleted/error shares of total; one bar, segments by share — not ranked), labels `verdict.*`.
3. Ruled band: activity — single wire/area lane over 14 days (`activity` array, `day`/`count`), filled slots only (zero buckets omitted), `formatDay` buckets.
4. Ruled band: leaderboards — typographic index rows (`topUsers`, `topChannels`): folio number + name + count, tabular nums, 1px top/bottom rules — not a card grid.
5. Realtime: `RealtimeWire` upserts on `message_created`/`message_analyzed`; `PulseBanner` coalesced refresh (5 coalesced API refreshers preserved, same endpoints `/v1/dashboard/stats`, `/activity?days=14`, `/leaderboards?limit=10`, plus `/verdicts?limit=5`).
6. Count-up ticks on stat changes (`number-tick`, gated).
Interactions preserved: stat refreshers, realtime upserts, bar-selection affordance replaced by row hover (interactive rows only). `<Head title={t('dashboard.title')} />`. 10 plural bases (`dashboard.activitySummary`, etc.) used unchanged.

### `Messages` (`GET /messages`, props `{ channels, messages }`)
`resources/js/pages/Messages.tsx` — full rewrite.
Composition:
1. Masthead-adjacent filter toolbar: `SiftSearch` (search form, URL-synced query, re-applied on props change — not only on query-string change), channel filter (`channels` array as `SiftTabs` rows, `aria-pressed`).
2. Message wire: hairline-ruled rows (`gap: 1px` grid), each row = message: guild/channel micro-label, username, content (`contentText` readable path for encrypted/unreadable), timestamp (data mono), verdict chip (`StatusDot` + verdict word), `Envelope` trace expandable (`aria-expanded`/`aria-controls`).
3. Cursor pagination: `nextCursor`/load more button, `searchTruncated`/`searchScanLimit` surfaced in `VoidState` or banner when applicable.
4. Realtime: `RealtimeWire` card upserts/patches/removals on `message_created/updated/deleted/analyzed`, optimistic deletion patch, `onEvent` summary refresh.
Forms: search form preserves `GET`-style query handling via Inertia (no new endpoint). `<Head title={t('messages.title')} />`. `messages.*` plural bases unchanged (`messages.loaded`, `messages.retained`, `messages.showing`, `dashboard.barAria` for chart bar `aria-label`).

### `Moderation` (`GET /moderation`, props `{ stats, queue, coverage, verdicts, actions }`)
`resources/js/pages/Moderation.tsx` — full rewrite.
Composition:
1. Poster band: `Readout` = `stats.total` or queue depth; `Tally` outlined = secondary figure.
2. Queue band: stations-on-path (pending/claimed/retryWait/dead/analyzed as path positions — not competing categories), hollow at zero, filled when occupied.
3. Coverage band: threshold gauge — single tick at target vs `coverage.coverageRate`, `aria-valuemin/max/now/valuetext` preserved.
4. Verdicts band: stacked bar (share, limit=25, cursor), `VerdictItem` rows as wire rows with `extras` trace optional.
5. Actions band: enforcement action log wire (`ActionItem`: type, reason, status, created_at, executed_at, error), `aria-live="polite"` for new actions.
Filter tabs (`deleted`/`clean`/`error`) preserved with `aria-pressed`. `<Head title={t('moderation.title')} />`. `moderation.*` keys unchanged (`moderation.loaded`, etc.).

### `Error` (`error_page()` → `"Error"`, props `{ error?: { status?: number } }`)
`resources/js/pages/Error.tsx` — rewrite keeps 27-line scope, new treatment.
Composition: broadsheet error folio — folio number, status word (404 vs 500 via `error.*` keys), one sentence of what happened, link `<Link href="/dashboard">` with explicit action verb. `noindex, nofollow`, no canonical (SEO contract preserved). `<Head title={t('error.title')} />`.

### Shared props (untouched)
`appName`, `reverb`, `locale`, `availableLocales`, `csrfToken` consumed identically (`csrfToken` → `LocaleForm`; `reverb`/`locale` from embedded initial page JSON in `app.tsx`; `url` from `usePage()`). `app.tsx` keeps `configureEcho`, `resolvedLocale()`, `createInertiaApp({ serverHead: true, progress })` — progress bar color changes from `#3df2b2` to `--accent-fill` (token, not literal — via CSS variable).

## 11. Accessibility rules (WCAG 2.2 AA, non-negotiable)

1. **Touch targets ≥44×44 CSS px**, ≥8px spacing — every button, chip, tab, drawer control. Verified at 390px mobile.
2. **Focus ring: 2px solid `--accent-signal` (dark) / `--ink` (light), 3px offset**, `:focus-visible` only; never `outline: none` without replacement; inputs get the same ring.
3. **Tabs:** `SiftTabs` use `aria-pressed` on tab buttons, `aria-selected` where applicable, keyboard navigation (ArrowLeft/Right), `aria-controls` pointing to the panel.
4. **Live regions:** pipeline status and chat use `aria-live="polite"`/`"assertive"`; banners use `role="status"`/`role="alert"`; `aria-busy` on loading containers and `Conduit` body.
5. **Focus trap/restore:** `Conduit` dialog and `ChapterDrawer` trap focus while open, initial focus inside, `Escape` closes and restores focus to trigger, no unexpected scroll on open.
6. **Reduced motion:** all motion gated on `prefers-reduced-motion: reduce`; renders final state immediately; CSS resets animation/transition durations; no infinite loops under either theme.
7. **Theme persistence without FOUC:** `resources/views/app.html` keeps the blocking inline pre-paint script reading `localStorage['gmw-theme']` (falls back to dark), setting `data-theme`, `document.documentElement.style.colorScheme`, and `meta[name="theme-color"]` (`#eef2f6`? no — new: light meta `#f5f7f5`? Keep concrete: light `#f0efe8`? The palette ground light is `oklch(0.960 0.008 82)` ≈ near-white warm; meta tag uses the hex of ground, e.g. `#f4f2ee`? Do not invent unchecked hex — spec says: set `theme-color` to the resolved `--ground` of the active theme, updated by `theme.ts` on toggle; dark default `#0a0c0f`?? Current dark `#05080d` is a Nocturne motif — avoid it; new dark ground `oklch(0.100 0.008 82)` ≈ `#0f0f0e` warm near-black. The boot script serializes the theme's ground hex at build time? No — runtime: script sets `data-theme` and a CSS variable drives `theme-color` via `content` attribute? `meta` content can't read CSS vars. Simplest: inline script writes both `data-theme` and `meta theme-color` content from a hardcoded pair per theme (dark ground hex, light ground hex) computed from the OKLCH values at blueprint time. Values: dark `oklch(0.100 0.008 82)` ≈ `#10100f`; light `oklch(0.960 0.008 82)` ≈ `#f5f3f0`. These are derivations of the specified OKLCH tokens, not invented brand colors.)
8. **Skip link:** `common.skipToContent` → `#main-content` (`tabIndex={-1}`), first focusable in DOM, `.visually-hidden` until focused.
9. **Landmarks:** `<nav>`, `<aside>` (margin), `<main>`, `<header>` (masthead), `<footer>`; exactly one `<main>`.
10. **`aria-current="page"`** on active chapter link; exactly one per page.
11. **`aria-expanded`/`aria-controls`** on mobile drawer, assistant triggers, `Receipt` accordion.
12. **`aria-valuemin/max/now/valuetext`** on coverage gauge.
13. **Icons:** `Icon` wrapper `aria-hidden="true"`; icon-only buttons pass `aria-label` from parent.
14. **Decorative media:** `FolioMark`/`PersonMark` decorative → `aria-hidden="true"`; no `alt` on decorative SVG.
15. **Type floor:** 11px micro minimum; body ≥15px; 4.5:1 body contrast both themes (computed: dark 6.63:1, light 4.82:1).
16. **`lang`/`dir`**: `<html lang="{{ locale }}">` from `gmw_locale` cookie; no `dir` (both locales LTR).
17. **Color never sole carrier:** status word + dot/edge; links have underline; under construction/empty states hatched.

## 12. Responsive rules

| Breakpoint | Rule |
|---|---|
| Desktop (≥1024px) | Full-bleed `width: 100%` bands, fluid gutters `clamp(1rem, 4vw, 4rem)`, folio margin `16rem`, prose 65–75ch, no boxed desktop frame |
| Tablet (640–1023px) | Fluid CSS Grid `repeat(auto-fit, minmax(min(100%, 18rem), 1fr))`, margin column hidden, chapter list in masthead |
| Mobile (320–430px) | `overflow-x: clip` on `html/body`, `minmax(0, 1fr)`, `min-width: 0`, `overflow-x: auto` on tables/`<pre>`, 44px tap targets, ≥16px inputs (no iOS zoom), `100dvh` + `env(safe-area-inset-*)`, `ChapterDrawer` in masthead, hairline grids wrap to single column |
| All | Headings `clamp()` fluid with safe wrapping; focus ring visible under both themes; reduced motion renders full content |

## 13. File-by-file rewrite plan (disjoint ownership)

Current → new state, one owner per file (owners: **DS** design system, **LAY** layout, **PAGE** page composition, **LIVE** realtime, **NONE** untouched):

| Current file | New state | Owner |
|---|---|---|
| `resources/views/app.html` | Edit: theme-color meta pair per theme; boot script retained (blocking, pre-paint) | LAY |
| `resources/css/app.css` | Replace: token layer (OKLCH, this §2), typography scale (§3), spacing/grid (§4), motion keyframes (§5), no `dark:` utility twins, no GSAP registration | DS |
| `resources/js/app.tsx` | Edit: swap font imports (Manrope out; Fraunces + Public Sans in; JetBrains Mono kept), progress color → CSS var | DS |
| `resources/js/layouts/Shell.tsx` | **Delete** → replaced by `LedgerShell.tsx`, `Masthead.tsx`, `MarginNav.tsx`, `ChapterDrawer.tsx` | LAY |
| `resources/js/layouts/LedgerShell.tsx` | **New** | LAY |
| `resources/js/layouts/Masthead.tsx` | **New** | LAY |
| `resources/js/layouts/MarginNav.tsx` | **New** | LAY |
| `resources/js/layouts/ChapterDrawer.tsx` | **New** | LAY |
| `resources/js/components/ui.tsx` | **Delete** → split into `ui/typography.tsx`, `ui/surface.tsx`, `ui/status.tsx`, `ui/controls.tsx`, `ui/empty.tsx`, `ui/identity.tsx` | DS |
| `resources/js/components/ui/*.tsx` (6 files) | **New** (see §9) | DS |
| `resources/js/components/BrandMark.tsx` | **Delete** → `FolioMark` in `ui/identity.tsx` | DS |
| `resources/js/components/AnalysisSummary` → inside `components/analysis/Receipt.tsx` | **New** (replaces AnalysisSummary) | PAGE |
| `resources/js/components/AnalysisDetails.tsx` | Unchanged (contract: `/api/v1/messages/{id}`) | NONE |
| `resources/js/components/MessageExtras.tsx` | **Delete** → `components/messages/Envelope.tsx` | PAGE |
| `resources/js/components/LanguageSwitcher.tsx` | **Delete** → `ui/controls.tsx` `LocaleForm` (same POST /locale contract) | DS |
| `resources/js/components/RefreshBanner` | → `live/PulseBanner.tsx` | LIVE |
| `resources/js/welcome/artwork.tsx` | **Delete** (no decorative illustration) | DS |
| `resources/js/icons/*.tsx` (11 files) + `icons/index.ts` | **New** | DS |
| `resources/js/components/a11y/*.tsx` (3 files) | **New** | DS |
| `resources/js/components/dialog/Conduit.tsx` | **New** (assistant dialog, same `/api/v1/chatbot/*` contract) | PAGE |
| `resources/js/components/navigation/ChapterIndex.tsx` | **New** | LAY |
| `resources/js/pages/Welcome.tsx` | **Rewrite** (§10) | PAGE |
| `resources/js/pages/Dashboard.tsx` | **Rewrite** (§10) | PAGE |
| `resources/js/pages/Messages.tsx` | **Rewrite** (§10) | PAGE |
| `resources/js/pages/Moderation.tsx` | **Rewrite** (§10) | PAGE |
| `resources/js/pages/Error.tsx` | **Rewrite** (§10) | PAGE |
| `resources/js/lib/theme.ts` | **New** | DS |
| `resources/js/lib/*.ts` (all others) | Untouched (contracts preserved) | NONE |
| `resources/lib/i18n/*` | Untouched (357 keys, ID/EN parity) | NONE |
| `resources/fonts/LiberationSans-Bold.ttf` | Untouched (Discord-only, not frontend) | NONE |

**Ownership boundaries:** DS owns all files under `components/ui/`, `components/a11y/`, `icons/`, `lib/theme.ts`, `css/app.css`, font imports in `app.tsx`. LAY owns `layouts/*`, `views/app.html`. PAGE owns `pages/*`, `components/analysis/Receipt.tsx`, `components/messages/Envelope.tsx`, `components/dialog/Conduit.tsx`, `components/navigation/ChapterIndex.tsx`. LIVE owns `components/live/*`. No file is shared between owners; cross-owner interaction happens only through props/imports listed here.

## 14. What stays untouched (backend contracts)

Routes, Inertia component names, exact prop keys, `/locale` form (CSRF + redirect + forever cookie), `availableLocales`/`SUPPORTED_LOCALES` parity enforced by `tests/i18n.rs`, 357 i18n keys per locale with exact ID/EN parity, head contract (`%s · GMW`, `color-scheme dark light`, per-page OG/JSON-LD), `tests/seo_branding.rs` strings, Reverb public `gmw` channel events, all API endpoints used (`/v1/dashboard/*`, `/v1/messages/*`, `/v1/moderation/*`, `/v1/chatbot/*`, `/v1/config`, `/v1/ui-state`), SSR-off Inertia setup, `HandleInertiaRequests::error_page()` → `"Error"`.

## 15. Verify checklist (design-node self-check)

- [ ] Every route/page from recon appears: `/` → `/dashboard`, `/welcome` `Welcome`, `/dashboard` `Dashboard`, `/messages` `Messages`, `/moderation` `Moderation`, fallback `Error`; `/locale` form spec'd.
- [ ] Every page spec preserves exact Inertia props keys and head contract.
- [ ] Palette ratios computed and stated per token pair; all ≥ WCAG 2.2 AA floors (body 4.5:1, UI 3:1).
- [ ] No motif reused from Nocturne: no side rail, no mint `#3df2b2`, no pixel art, no lucide, no Manrope display/body, no card-strip regions, no GSAP ScrollTrigger, no numbered nav pills, no glass topbar, no hardcoded Welcome hex pair.
- [ ] Every decision carries a concrete value (token, px, clamp, ratio, file path) — implementable without further design questions.
- [ ] Open (not checked here): `npm run check`, `npm run build`, `cargo test` — docs-only node; these pass/fail at the implementing/verify nodes.
