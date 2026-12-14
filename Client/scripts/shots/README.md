// Milestone screenshot modules loaded by `../shots.mjs`.
// Each module default-exports `(helpers) => scenarios` where each scenario has `{ name, device, run, clip? }`.
// Current UI showcase lives in `current-ui.mjs`; regenerate `docs/ui-current-state.html` only at milestones
// or when Josh explicitly asks:
//   SHOTS_CHROMIUM=/usr/bin/google-chrome SHOTS_URL=http://127.0.0.1:3099 pnpm shots
//   python3 ../docs/report/current-2026-12.py
