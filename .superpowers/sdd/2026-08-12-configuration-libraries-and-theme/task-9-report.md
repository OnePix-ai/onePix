# Task 9 report — shared settings snapshot and themes

Status: **IMPLEMENTED / REVIEW READY**

## Scope

Added the Renderer-owned shared ordinary-settings snapshot, typed theme and
workspace-panel preferences, System/Light/Dark theme selection, semantic color
tokens, and settings-backed panel-width restore/commit behavior. Locale now
uses the shared snapshot instead of owning a second settings read/write queue.

The controller authorized the minimal width-persistence seam outside the
original file list: `WorkspaceResizeHandle`, `WorkspaceShell`, `workspace-state`,
and their direct tests. No Main/Preload/IPC, Provider settings, persistence,
Foundation, native, release, or progress-ledger implementation was changed.

## Behavior and boundaries

- `SettingsProvider` loads ordinary settings once, owns one persisted snapshot,
  one optimistic snapshot projection, and one serialized write queue. Every
  patch merges with the latest persisted state; queued language, theme, and
  width patches retain unrelated ordinary/Provider-display fields. StrictMode
  effect replay reuses the same initial read, while an explicit retry starts a
  fresh one. Port-generation fences isolate stale reads, writes, and completion
  callbacks when the settings port is replaced.
- A failed write removes only that patch, restores the last persisted values,
  exposes only the stable `save` error, and leaves the queue reusable. A failed
  load exposes only `load`, can be retried, and rejects writes from the empty
  pre-load snapshot so storage cannot be clobbered.
- `LocaleProvider` reads `ui_language` and calls the shared `patch`. Its optional
  test-compatibility boundary creates one `SettingsProvider` only when a test
  supplies a settings port directly; production `App` owns the sole provider.
- `ThemeProvider` accepts only `system`, `light`, or `dark`; invalid/missing
  values default to System. It subscribes to the dark-mode media query only
  while System is selected, derives the effective theme synchronously from the
  query's current `matches` value before the layout effect applies `data-theme`,
  and removes listeners on fixed selection or unmount.
- Settings renders the exact Chinese three-way theme control at 32 px. Light
  and Dark define the reviewed page/surface/subtle/text/muted/border/accent/
  danger token values plus accessible success/warning/notice semantic tokens.
  UI layout and status colors use those tokens; fixed media black surfaces and
  the Template preview canvas remain outside theme substitution.
- Workspace widths are read only from `workspace_sidebar_width` and
  `workspace_context_width`; malformed values default and bounded values are
  re-clamped through the existing reducer so the center remains at least
  640 px. Pointer moves remain live-only. Pointer end and each keyboard resize
  commit once, while pointer cancellation only cleans up the transient drag;
  only commits/reset patch ordinary settings. Handles are inert and removed
  from tab order until the shared settings snapshot is ready.
  Viewport re-clamping itself does not rewrite the stored preference.
- Renderer settings/theme code imports no Node, Electron, filesystem, provider
  secret, path, or arbitrary IPC authority.

## TDD evidence

- Initial RED: two new suites failed import resolution because Settings and
  Theme providers were absent; the settings contract was undefined; and two
  resize tests proved `onCommit` was never called. Existing adjacent assertions
  remained 16/16 green.
- Initial GREEN: the exact four-file suite reached 25/25.
- A semantic-token RED proved the Dark token rule was absent before the exact
  Dark values were added.
- A load-error no-clobber RED reproduced one unintended `settings.update` with
  only `{ ui_theme: "dark" }`; the ready-state guard then passed 3/3 and protects
  unrecovered disk settings.
- Invalid/non-finite/restored-width, center-budget, OS-event, fixed-theme,
  listener-cleanup, rollback, retry, and queued ordinary-field preservation
  regressions are included in the final focused suites.
- Review RED reproduced five failures: duplicate StrictMode initial reads, stale
  old-port write pollution, absent accessible Dark status tokens, active resize
  handles before settings readiness, and pointer-cancel persistence. A sixth
  System-transition regression was covered while changing the implementation
  from passive state correction to synchronous media-query derivation. All
  review regressions pass after their bounded fixes.

## Verification

- Requested `pnpm vitest` was attempted first. Workspace supply-chain
  verification retried registry access and was blocked by offline DNS
  (`ENOTFOUND`), so the established absolute tool entries were used.
- Review-focused Settings/Theme/resize suites: 3 files, 25/25 passed.
- Settings/Theme/Locale/App/workspace adjacency: 8 files, 127/127 passed.
- Broad desktop suite excluding the two Task 8 independently documented
  environment/stale files: 117 files, 1,611/1,611 passed with one worker.
- Full workspace TypeScript through the established absolute compiler: exit 0.
- Renderer layout first hit sandbox `listen EPERM 127.0.0.1:5173`; the approved
  sandbox-external rerun passed 2 files, 15/15 tests.
- `git diff --check`: exit 0. Static authority/secret scan returned no matches
  in the new Settings, Theme, ThemePreference, or typed settings-contract files.

## Review

Independent specification bounded re-review: **READY**.

Independent quality/accessibility/security bounded re-review: **READY**.

This ignored report does not modify the controller-owned `progress.md`.
