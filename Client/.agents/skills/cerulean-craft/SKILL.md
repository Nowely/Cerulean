---
name: cerulean-craft
description: Cerulean client UI craft, canonical tokens, component reuse, layout invariants, and verification workflow. Always prefer these rules over conflicting defaults in the vendored nuxt-ui skill.
---

# Cerulean Craft Rules

Use this skill whenever editing UI, styles, components, or flows inside `Client/`. Where the vendored `nuxt-ui` skill conflicts (auto-imports, `useToast`, `text-muted`, `border-default`), **Cerulean rules always win**.

## 1. Imports & State
- Auto-imports are **disabled** (`imports.autoImport: false`). Import Vue APIs from `'vue'` and Nuxt composables from `'#imports'`.
- Never use `useToast()`. Use `useNotice()` (`NoticeSlot.vue`) for feedback and undo banners.
- Every mutation to synced data (`Page`, `Rec`, `Section`, `Entry`, `Settings`) must go through `useDataStore()`'s `save`, `saveMany`, or `drop`. Preserve `bucket.ts:FORMAT = 1` and lossless `domain/migrate.ts` upgrades.

## 2. Canonical Tokens & Typography
- All raw colours live exclusively in `Client/app/assets/css/tokens.css`. Never write `#hex`, `rgb()`, `hsl()`, `:deep()`, or `!important` in components.
- `main.css` sets `--text-*: initial`. **Unmapped utilities like `text-12` are silently dropped by Tailwind v4.** Use only declared tokens:
  - Fixed chrome sizes: `text-11` (11px), `text-xs` (12px), `text-13` (13px), `text-sm` (14px), `text-15` (15px), `text-base` (16px), `text-xl` (20px).
  - Semantic roles: `text-title`, `text-sheet`, `text-record`, `text-row`, `text-body`, `text-meta`, `text-cap`, `text-caption`, `text-input`, `text-opt`.
  - If you add a size/radius/shadow token in `main.css`, mirror it in `app.config.ts` (`twMergeConfig`) — `test/invariants.test.ts` enforces 1:1 parity.
- **Colour token traps:**
  - Use `text-highlighted` (ink), `text-default` (body), `text-toned` (secondary `--muted`), `text-dimmed` (faint `--faint`).
  - **Never use `text-muted` in components**: `--ui-text-muted` resolves to `--faint`, not `--muted`.
  - Prefer `border-line` over `border-default` (especially in headers and structural dividers).
- **Measure first:** check rendered font size, row height, and sibling components before changing typography or padding.

## 3. Single-Source Component Reuse
Reuse existing primitives rather than duplicating markup:
- **Checkboxes:** `components/common/CheckBox.vue` (3:1 `border-ring` + `hit-44`).
- **Colour swatches:** `components/common/ColorSwatches.vue`.
- **Add-line rows:** `components/common/AddRow.vue`.
- **Composer:** `components/composer/FlowField.vue` (Главная + pages).
- **Place picker:** `components/overlay/PlacesPopover.vue` (`usePlaces` + `useCreatePage().list`).
- **Adaptive overlays:** `components/overlay/AdaptiveOverlay.vue` (phone drawer / desktop popover).
- **Pushed headers:** `components/shell/ScreenHeader.vue` (phone 40px / desktop 48px, single action slot via `isDesktop`).
- **Search hits:** `components/overlay/FindHitRow.vue` + `composables/useFindRows.ts`.

## 4. Layout & Interaction Invariants
- **Sibling parity:** editing any header (`ScreenHeader`, `BackHeader`, `TitleHeader`, `DeskHeader`, `HomeHeader`), hold menu (`HomeHoldMenu`, `RecordHoldMenu`), or search surface (`FindOverlay`, `FindScreen`) requires checking its siblings in the same commit.
- **Touch horizontal scrollers:** every `overflow-x-auto` (`overflow-x: auto`) container **must** pair `overflow-y-hidden` (`overflow-y: hidden`) and `overscroll-x-contain` so vertical swipes pass through to `AppScreen`.
- **Top safe-area:** owned exclusively by `AppScreen.vue` (opaque `env(safe-area-inset-top)` cap). Only full-screen overlays outside `AppScreen` (`FindScreen.vue`, `spa-loading-template.html`) may use `env(safe-area-inset-top)`.
- **Zero-reflow interactions:** hover actions, swipe trays, and mobile scroll-hiding headers must never shift layout height or jump scroll position.
- **Copy:** UI strings are concise Russian using polite «вы» (never informal «ты»).

## 5. Fast Verification Checklist
1. Run `pnpm lint && pnpm typecheck && pnpm test` in `Client/` before every push.
2. Only run `pnpm build` when touching `nuxt.config.ts`, dependencies, PWA/SW, or routing/dynamic imports.
3. If UI/flow behaviour changed, run 1–3 targeted sequential Playwright checks (`node scripts/checks.mjs <filter>`) against a running `pnpm dev` server.
4. Record behavioural changes in `docs/decisions.md` in the same PR and open a **Draft PR** early for Vercel Preview.
