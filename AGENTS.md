# Working on Cerulean

Read this first. The product is the client in `Client/`, a Notion-like browser app that runs offline. `Server/` is the earlier C# backend, which the client does not use now. See `Client/README.md` for the stack and the commands.

## Where the design lives

- **Decisions journal (current source of truth):** [`docs/decisions.md`](docs/decisions.md). Read the entries for an area before changing how it behaves, and record behavioural changes in the same PR.
- **State report:** [`docs/ui-current-state.html`](docs/ui-current-state.html) holds the milestone visual overview (light & dark WebP sprites from `Client/scripts/shots/current-ui.mjs` via `docs/report/current-2026-12.py`) plus the historical mockup archive. Regenerate it (`pnpm shots`) only at milestones or when Josh explicitly asks.
- **Historical mockups archive (pre-PR #21, do not update retroactively):** `design/mockups/` is a static reconstruction of the earlier iteration-3 Canvas and prototype (149 `.dc.html` boards, 93 states) preserved for historical reference only — since PR #21, product design and acceptance run directly on the live client + Vercel Preview and `docs/decisions.md`. Do not treat `design/mockups/` or its `handoff/` drafts as active requirements; for future exploratory concepts, build lightweight throwaway HTML prototypes ahead of code instead.
- **External archive pointers:** the original pre-PR #21 canvas (https://claude.ai/artifact/HJnpYt6yHSTfmdGMcQM41F) and `/mnt/project-files/design/mockups/` (never run git on that mount) are historical only.

## Fast iteration & verification loop

See [docs/design-workflow.md](docs/design-workflow.md) for the broader product workflow. To keep iterations fast without losing quality (Josh, 13 Dec 2026):

1. Build on one branch and open a **Draft PR** early — as soon as the core verification gate passes — so Josh can inspect the live **Vercel Preview** right away. Record behavioural changes in `docs/decisions.md`.
2. **Required pre-push gate (always):** run `pnpm lint`, `pnpm typecheck`, and `pnpm test` in `Client/`.
3. **`pnpm build`:** run locally only when changing `nuxt.config.ts`, dependencies, PWA/service worker, or routing/dynamic imports; otherwise Vercel Preview builds the production bundle on push.
4. **Playwright checks (`Client/scripts/checks/`):** run **strictly targeted** checks (`node scripts/checks.mjs <filter>`, 1–3 checks covering the changed UI/flow, sequential — never run broad sweeps over unrelated suites or concurrent Chromium workers in the container). Skip Playwright entirely for pure logic/copy/unit-tested changes. Keep `Client/scripts/checks/` lean (`lib.mjs`, `antigravity-ux.mjs`, `notion-page.mjs`, `core-beyond-notion.mjs`, `sync.mjs`, `data.mjs`, `update-banner.mjs`) and retire superseded checks in the same PR.
5. **Screenshots & `docs/ui-current-state.html`:** do **not** run `pnpm shots` or rebuild `docs/ui-current-state.html` on routine PRs — regenerate only at major milestones or when Josh explicitly asks (via `Client/scripts/shots/current-ui.mjs` + `python3 docs/report/current-2026-12.py`).
6. **Merging:** Josh merges PRs himself («Ready for review», then «Squash and merge»). Agents never mark a PR ready or merge it unless Josh explicitly asks.

## Constraints

- Mobile first. Light is primary, dark is equal. Desktop and phone share one logic and differ only in containers. From 900 px (`lg`, `useScreen().isDesktop`) Главная is the left column (`SideColumn.vue`, `useSide()`), 390 px from 1200 px (`xl`, `isWide`) and 320 px below; the computer's few differences (no mic, «new» as a plate and a bar, one Esc handler in `AppShell.vue`) are listed under «The computer» in `docs/decisions.md`.
- Less noise: colour only for meaning, fill rather than borders, one prominent thing per screen.
- Colours only in `Client/app/assets/css/tokens.css`. Components use no colours, `:deep` or `!important`.
- Auto-imports are off: import from `vue` and `#imports`.
- Keep it simple: CI runs lint, types and tests only (no screenshot checks). Sync is the person's own S3 bucket only (`stores/cloud.ts`, `domain/bucket.ts`, `domain/s3.ts`): one file, last write wins per object, preserving `bucket.ts:FORMAT = 1` backwards compatibility and lossless startup migration (`domain/migrate.ts`).
- Every write of a synced object goes through the data store's `save`, `saveMany` or `drop`, which stamp `updatedAt` and tell sync; a field that is not the person's change (a visit) is saved quiet. Keys never go into the bucket, a copy, a log or a screenshot; tests and shots use made-up keys and the fake bucket of `scripts/checks/sync.mjs`.
- Before a push, run `pnpm lint`, `pnpm typecheck` and `pnpm test` in `Client/`.
- Code, commits and PRs are in English. UI copy is Russian. Talk to Josh in Russian.
- The live site (cerulean-nine.vercel.app) is not reachable from cloud containers, so test a local build only when targeted UI verification is needed.
- One add row (`AddRow.vue`) serves every «+ …» row that turns into a line, and one field (`FlowField.vue`) serves Главная, pages and Журнал; reuse them rather than adding another.
- One places list (`PlacesPopover.vue`, its pages from `usePlaces`) serves the field's chip and Входящие's move button, and ends with «Новая страница» (`useCreatePage().list`).
- Without a model nothing is sorted or split: `readLine` sorts only with `LineContext.sort`, which the field and «+ Новая запись» set from `journal.hasModel()`.
- Phone top safe-area (`env(safe-area-inset-top)`) is owned by `AppScreen.vue` via a dedicated opaque cap above its auto-hiding overlay header (`--header-h` / `--sticky-top`); full-screen overlays outside `AppScreen` (`FindScreen.vue`, `spa-loading-template.html`) keep `pt-[env(safe-area-inset-top)]`.
- Do not build from a guess. What a delta lists under «Not built» stays unbuilt until Josh says otherwise.
