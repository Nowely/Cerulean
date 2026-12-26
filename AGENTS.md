# Working on Cerulean

Read this first. The product is the client in `Client/`, a Notion-like browser app that runs offline. `Server/` is the earlier C# backend, which the client does not use now. See `Client/README.md` for the stack and commands, `Client/.agents/skills/cerulean-craft/SKILL.md` for Cerulean's UI craft rules (which override conflicting defaults in the vendored `nuxt-ui` skill), and `Client/.agents/skills/cerulean-engineering/SKILL.md` for Cerulean's engineering principles (no hidden magic or language hardcoding, explicit identity, complete state machines, persistence/sync boundaries, and seam audits).

## Product principle

**Mobile first.** Design, implement and verify the phone experience first. Then adapt the same workflow to larger screens, keeping the underlying logic shared.

Build a [«компактное инженерное чудо»](docs/decisions.md#product-principle). Keep everyday tasks as simple as a to-do list, reveal tools in context, and make the same action on the same data predictable across views. Fit useful detail into precisely aligned rows without shrinking touch targets.

## Where the design lives

- **Decisions journal (current source of truth):** [`docs/decisions.md`](docs/decisions.md). Read the entries for an area before changing how it behaves, and record behavioural changes in the same PR.
- **State report:** [`docs/ui-current-state.html`](docs/ui-current-state.html) holds the milestone visual overview (light & dark WebP sprites from `Client/scripts/shots/current-ui.mjs` via `docs/report/current-2026-12.py`) plus the historical mockup archive. Regenerate it (`pnpm shots`) only at milestones or when Josh explicitly asks.
- **Historical mockups archive (pre-PR #21, do not update retroactively):** `design/mockups/` is a static reconstruction of the earlier iteration-3 Canvas and prototype (149 `.dc.html` boards, 93 states) preserved for historical reference only — since PR #21, product design and acceptance run directly on the live client + Vercel Preview and `docs/decisions.md`. Do not treat `design/mockups/` or its `handoff/` drafts as active requirements; for future exploratory concepts, build lightweight throwaway HTML prototypes ahead of code instead.
- **External archive pointers:** the original pre-PR #21 canvas (https://claude.ai/artifact/HJnpYt6yHSTfmdGMcQM41F) and `/mnt/project-files/design/mockups/` (never run git on that mount) are historical only.

## Fast iteration & verification loop

See [docs/design-workflow.md](docs/design-workflow.md) for the broader product workflow. To keep iterations fast without losing quality (Josh, 13–14 Dec 2026):

1. **Draft PR on first green commit:** work on one branch and open a **Draft PR** as soon as the first working commit passes the core gate so Josh can inspect the live **Vercel Preview** early. Record behavioural changes in `docs/decisions.md`.
2. **Required pre-push gate (always):** run `pnpm lint`, `pnpm typecheck`, and `pnpm test` in `Client/` (this also typechecks `Client/test/` and runs `test/invariants.test.ts`).
3. **`pnpm build`:** run locally **only** when changing `nuxt.config.ts`, dependencies, PWA/service worker, or routing/dynamic imports; otherwise Vercel Preview builds the production bundle on push. Never run `pnpm build` just to run UI/CSS Playwright checks — point targeted checks at a ready `pnpm dev` server instead.
4. **Playwright checks (`Client/scripts/checks/`):** run **strictly targeted** checks (`node scripts/checks.mjs <filter>`, 1–3 checks covering the changed UI/flow, sequential — never run broad sweeps over unrelated suites or concurrent Chromium workers in the container). Skip Playwright entirely for pure logic/copy/unit-tested changes. Keep `Client/scripts/checks/` lean (`lib.mjs`, `antigravity-ux.mjs`, `notion-page.mjs`, `core-beyond-notion.mjs`, `sync.mjs`, `data.mjs`, `update-banner.mjs`) and retire superseded checks in the same PR.
5. **Screenshots & `docs/ui-current-state.html`:** do **not** run `pnpm shots` or rebuild `docs/ui-current-state.html` on routine PRs — regenerate only at major milestones or when Josh explicitly asks (via `Client/scripts/shots/current-ui.mjs` + `python3 docs/report/current-2026-12.py`).
6. **Subagent charter:** proactively launch specialized read-only `research` verifier/reviewer subagents across distinct domains (e.g., data-safety/sync/crypto, UX flows & read-only/edge invariants, UI craft/tokens/a11y, static dead-code sweeps — always excluding `.nuxt`, `.output`, `node_modules`) on substantial PRs or non-trivial changes without waiting to be asked. Do **not** spawn bulk screenshot-harvesting agents or parallel browser workers.
7. **Merging:** Josh merges PRs himself («Ready for review», then «Squash and merge»). Agents never mark a PR ready or merge it unless Josh explicitly asks.

## Constraints

- Mobile first. Light is primary, dark is equal. Desktop and phone share one logic and differ only in containers. From 900 px (`lg`, `useScreen().isDesktop`) Главная is the left column (`SideColumn.vue`, `useSide()`), 390 px from 1200 px (`xl`, `isWide`) and 320 px below; the computer's few differences (no mic, «new» as a plate and a bar, one Esc handler in `AppShell.vue`) are listed under «The computer» in `docs/decisions.md`.
- Less noise: colour only for meaning, fill rather than borders, one prominent thing per screen.
- **Tokens & Tailwind v4 discipline:** colours live only in `Client/app/assets/css/tokens.css`. Components use no raw colours (`#hex`/`rgb`/`hsl`), `:deep`, or `!important`. Because `main.css` sets `--text-*: initial`, unmapped font utilities like `text-12` are silently dropped — stick strictly to `main.css` `@theme` steps (`text-11`, `text-xs`, `text-13`, `text-sm`, `text-15`, `text-base`, `text-xl`, and semantic roles `text-title`, `text-sheet`, `text-record`, `text-row`, `text-body`, `text-meta`, `text-cap`, `text-caption`, `text-input`, `text-opt`). Prefer `border-line` over `border-default` in app components. Use `text-toned` for secondary ink and `text-dimmed` for faint metadata — never `text-muted` in components (`--ui-text-muted` maps to `--faint`, not `--muted`). Measure computed sizes and row heights before tweaking typography or spacing; never adjust by guess.
- **Sibling parity:** whenever you touch one member of a UI family, check its siblings in the same commit:
  - *Headers:* `ScreenHeader.vue`, `BackHeader.vue`, `TitleHeader.vue`, `DeskHeader.vue`, `HomeHeader.vue` (`h-10`/`h-11` phone, `h-12` desktop, `border-line`, neutral `text-toned` back controls).
  - *Hold menus:* `HomeHoldMenu.vue`, `RecordHoldMenu.vue` (matching veil, radius, row density).
  - *Search:* `FindOverlay.vue`, `FindScreen.vue` (shared `FindHitRow.vue` + `useFindRows.ts`, `h-12` header, neutral «Отмена»).
  - *Horizontal scrollers:* `TableLayout.vue`, `ViewTabs.vue`, `EditingBar.vue`, `BoardLayout.vue`, `body.css` `.body-code pre` — always pair `overflow-x-auto` (`overflow-x: auto`) with `overflow-y-hidden` (`overflow-y: hidden`) and `overscroll-x-contain` so touch vertical scrolling passes through.
  - *Shared primitives:* reuse `CheckBox.vue`, `ColorSwatches.vue`, `AddRow.vue` (every «+ …» row that turns into a line), `FlowField.vue` (Главная and pages), and `PlacesPopover.vue` (`usePlaces`, ending with «Новая страница» via `useCreatePage().list`) rather than adding a copy.
- Auto-imports are off: import explicitly from `vue` and `#imports`.
- Keep it simple: CI runs lint, types and tests only (no screenshot checks). Sync is the person's own S3 bucket only (`stores/cloud.ts`, `domain/bucket.ts`, `domain/s3.ts`): one file, last write wins per object, preserving `bucket.ts:FORMAT = 1` backwards compatibility and lossless startup migration (`domain/migrate.ts`).
- Every write of a synced object goes through the data store's `save`, `saveMany` or `drop`, which stamp `updatedAt` and tell sync; a field that is not the person's change (a visit) is saved quiet. Keys never go into the bucket, a copy, a log or a screenshot; tests and shots use made-up keys and the fake bucket of `scripts/checks/sync.mjs`.
- Code, commits and PRs are in English. UI copy is Russian (polite «вы»). Talk to Josh in Russian.
- The live site (cerulean-nine.vercel.app) is not reachable from cloud containers, so test against local `pnpm dev` (or local build when config/PWA/routing changed) only when targeted UI verification is needed.
- Without an active model, keep free-text schedule words in the title. Do not infer a deadline, route or split the line. Manual dates and dates supplied by the view still apply.
- Phone top safe-area (`env(safe-area-inset-top)`) is owned by `AppScreen.vue` via a dedicated opaque cap above its auto-hiding overlay header (`--header-h` / `--sticky-top`); full-screen overlays outside `AppScreen` (`FindScreen.vue`, `spa-loading-template.html`) keep `pt-[env(safe-area-inset-top)]`.
- Do not build from a guess. Anything listed under «Not built on purpose» in [`docs/decisions.md`](docs/decisions.md) stays unbuilt until Josh says otherwise.
