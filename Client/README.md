# Cerulean client

Notion-like notes, lists and pages that run entirely in the browser: data lives in IndexedDB,
the app works offline as a PWA, and quick entry keeps one record until a model responds.
«Авто» uses the user's own connection to OpenAI, Anthropic, OpenRouter (key or «Войти через
OpenRouter») or any OpenAI-compatible API. The prompt lives in `app/domain/prompt.ts`, the calls in `app/domain/model.ts`.

## Stack

- Nuxt 4 as a SPA (`ssr: false`), Vue 3.5, auto-imports off: every file imports what it uses
- Nuxt UI 4 and Tailwind CSS 4, themed from `app/assets/css/tokens.css` → `main.css` → `app.config.ts`
- Pinia, IndexedDB (`idb`), OpenAI SDK (loaded only when Авто calls a model), `@vite-pwa/nuxt`
- Vitest with `fake-indexeddb`

## Commands

```bash
pnpm install
pnpm dev                  # http://localhost:3000, demo data at /?demo
pnpm test                 # domain, store and static invariant tests
EVAL_KEY=sk-… pnpm eval   # Авто on 51 lines against a real model, see eval/README.md
pnpm typecheck            # Nuxt app + Client/test/ typecheck
pnpm lint                 # ESLint (including Vue dead-API rules)
pnpm checks [filter]      # targeted Playwright checks (see AGENTS.md)
pnpm generate             # static build in .output/public, deployable to any static host
pnpm shots [filter]       # milestone visual overview shots (only when requested)
```

CI (`.github/workflows/client.yml`) runs `pnpm lint`, `pnpm typecheck` and `pnpm test` on every pull request that touches `Client/`.

The separate [Mobile Chromium](../.github/workflows/chromium.yml) workflow runs only on request.
Once the workflow is on the default branch, open **Actions → Mobile Chromium → Run workflow**
and select the branch to check. It runs three phone scenarios in sequence with no screenshots.
They cover moving a record whose subitems changed in another tab, undoing Inbox triage
across batches and clearing local data without changing the fake sync bucket.

To repeat the checks locally, run `pnpm exec playwright install chromium` once in `Client/`
and start `pnpm dev`. When the app is ready at `http://localhost:3000`, run the following
command in a second terminal from `Client/`.

```bash
node scripts/checks.mjs move-picker-branch,inbox-triage-more-51,s3-16-tabs
```

`pnpm shots` captures the milestone overview screens in light and dark on phone and desktop viewports
with demo data and a fixed clock (`SHOTS_URL`, `SHOTS_OUT` and `SHOTS_CHROMIUM` override defaults).
The milestone visual overview (and historical pre-PR #21 mockup archive) lives in
[`docs/ui-current-state.html`](../docs/ui-current-state.html).

## Layout

- `app/domain`: logic without Vue (record capture, model responses, dates, summaries, search, export, S3 bucket/sharing, templates, quick-start, migrations, seed data)
- `app/stores`: `data` (pages, records, sections, settings), `cloud` (S3 sync), `journal` (Авто routing & undo), `ui`
- `app/components`: `shell`, `home`, `composer`, `body`, `page` (+ list, board, table, calendar layouts), `record`, `overlay`, `settings`, `common`
- `app/pages`: `/`, `/p/:id`, `/r/:id`, `/t/:id`, `/settings`, `/settings/descriptions`, `/settings/trash` (plus legacy redirects `/journal` and `/chat` → `/`)

## First load

The first download is only what the first screen shows: about 205 KB of JS (gzip) for Главная, against
304 KB before the split. Everything else loads after the first paint:

- screens are route chunks; the sidebar, search and pickers are async components in `AppShell`
- menus, sheets, popovers and dialogs (Reka, Floating UI, vaul) come in with `useLater` once the browser is
  idle; until then their buttons render on their own, and a tap opens the menu as soon as its code is in
- board, table and calendar views, view settings and the new-page setup load when a page needs them
- no `<link rel="prefetch">` for lazy chunks (`build:manifest` hook): the service worker caches the rest
