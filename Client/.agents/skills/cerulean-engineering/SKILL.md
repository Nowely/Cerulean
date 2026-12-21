---
name: cerulean-engineering
description: Cerulean engineering principles — explicitness over magic, zero language hardcoding, explicit identity, complete state machines, single persistence boundary, seam audits, and failure-path testing. Use alongside cerulean-craft whenever changing domain logic, stores, persistence, sync, migrations, or interactive flows inside Client/.
---

# Cerulean Engineering Principles

Use this skill alongside `cerulean-craft` whenever designing, implementing, or reviewing logic, state transitions, persistence, sync, or interactive flows inside `Client/`.

## 1. No Hidden Magic, No Language Hardcoding (Explicit > Clever)
- **Preserve the user's words verbatim.** Never parse free text with locale dictionaries, keyword lists, or regex heuristics to guess dates, recurrence, quantities, prices, departments, icons, list splitting, or routing.
- **Explicit inputs only without a model.** Without an active connected model, sending a line creates one record at the selected destination (or Inbox) keeping its full text intact. Allowed non-model signals are strictly explicit: manual picks, view defaults, a single unambiguous HTTP(S) URL for a single URL property (`domain/capture.ts`), or the user's own recorded history (`learned`, `departmentMemory`).
- **Treat model and external output as untrusted.** Validate every structured value strictly before applying it:
  - Calendar-valid ISO dates (`readDate`), never regex-only checks that admit `2026-02-31`.
  - Genuine URLs, never bare words coerced into punycode links.
  - Token-bounded text spans (`modelDateSpans`) that block mid-word Latin/Cyrillic matches while preserving unspaced CJK.
  - Never expose hidden or stock-tracked internal fields (such as stock `amountProp` or norm) in model prompts or `modelValues()`.
- **Preserve normalization parity.** Keep text folding consistent across history keys (`ё → е` in `domain/text.ts` `words()`/`stems()`) so existing `learned` and `departmentMemory` entries never silently break.

## 2. Explicit Identity Over Name or Position Heuristics
- Bind semantic roles (`quantityPropId`, stock amount/norm pairs, system pages, done/stock views, `homeOrder`, property types) via stable IDs or explicit schema flags — never infer intent from human-readable titles («Покупки», «Осталось», «Готово») or array indices.
- Isolate backwards-compatible fallbacks inside `domain/migrate.ts` or documented legacy readers. A name fallback must never hijack or override an explicitly assigned ID.

## 3. Complete State Machines (No Dead-End States)
Every blocking, error, conflict, or temporary tool state (`conflict`, `unsaved`, `switching`, `storageError`, `InboxTriage`, `CounterSteps`, `CounterStart`, `RecentDone`, `RepeatSuggestions`) must define all four transitions before shipping:
1. **Escape hatch:** a user-reachable discard, cancel, or retry action so no unretryable conflict or storage failure can permanently deadlock sync, reload, import, or navigation.
2. **Platform exit:** phone Back (`useBackLayer`) and desktop `Esc` (`AppShell.vue`) for every overlay or temporary page mode.
3. **Failure & unmount cleanup:** reset busy/switching flags in `finally`, stop dynamic watchers/listeners on `onUnmounted`, clear partial `storage` handles if `init()` fails, and drop stale recovery or draft entries when their target no longer exists.
4. **Draft & picker preservation:** never unmount stateful user-input containers (`FlowField`, open editors/pickers) behind transient `v-if` or template-ref conditions; freeze row positions (`useStockSessions`) while inline chips/pickers stay open; await async writes before closing triage/picker flows so retryable errors keep the user's selections intact.

## 4. Single Persistence Boundary, Sync Safety & Pure Domain
- **Pure domain:** `app/domain/` must stay framework-free — no Vue, Nuxt, Pinia, store, composable, or component imports.
- **Single storage boundary:** only `stores/data.ts` imports `app/db/*`. All synced writes flow through `save`, `saveMany`, or `drop` with synchronous `seq` updates, aligned memory + IndexedDB state (including committed system-page ID remaps), and uniform failure recovery for both `edit` and `create`.
- **Migrate on every ingress:** `init`, `importSnapshot`, `addSnapshot`, and `mergeBatch` must all run `migrateDataset()` and preserve `bucket.ts:FORMAT = 1` backwards compatibility.
- **Sync & multi-tab safety:** never advance `cloud.synced` past un-uploaded local changes (for example when a remote bucket reports `format > 1`); serialize full reloads (`receive({ all: true })`) against `replaceAll`; never resurrect or clobber another tab's live `RecoveryCopies`.

## 5. Sibling & Seam Audit (Same-PR Rule)
Whenever a change touches one member of an architectural family, audit every sibling in the same PR:
- **View layouts:** `ListLayout`, `BoardLayout`, `CalendarLayout`, `TableLayout` (row freeze, filters, sort/limit resets, touch targets).
- **Inline value editors:** `StockStepper`, `QuantityChip`, `InlinePropChip`, `DueButton`, `PropValue`, `TableCell`.
- **Write & ID-remap paths:** `writeEdits`, `saveMany`, `writeNewRecord`, `restoreRecovery`, `firstMerge`, `moveBranch`.
- **Dataset ingress & recovery:** `init`, `importSnapshot`, `addSnapshot`, `receive`, `RecoveryCopies`.

## 6. Focused PRs & Failure-Path Verification
- Keep PRs scoped and reviewable — avoid mixing large store rewrites with multiple unrelated product features in a single 100+ file diff.
- Pair every new state transition or bug fix with at least one regression test covering the **failure, conflict, stale-snapshot, or reload path** — not just the happy path.
- Before pushing, run `pnpm lint && pnpm typecheck && pnpm test` in `Client/` (including `test/invariants.test.ts`), and add 1–3 targeted sequential Playwright checks only when interactive UI lifecycle changed.
