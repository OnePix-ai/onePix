# Renderer Task 8 report — Electron acceptance gate

## Scope and base

- Exact implementation base: `35b3d5321b4f13c77b2978238a08bd5245a0e01d`.
- Completed only the Renderer Task 8 fixture, Electron acceptance coverage, and
  the two narrow Tasks 1–7 implementation corrections exposed by the gate:
  persisted wide-panel widths and the global Files drawer label.
- Did not modify configuration libraries, Foundation, native publication,
  release policy, or controller ledgers.

## Independent takeover audit

- The inherited 15-test Electron spec was run before further edits and was
  genuinely green with local loopback permission.
- The inherited first-ten-scenario coverage was genuinely interactive but its
  folder edge cases were initially selected by project display names rather
  than by filesystem state. The strengthened gate now binds one opaque
  selection to a private test-owned root and drives actual create/restart,
  root rename/relocate, empty/200-entry/unreadable/symlink roots, exact folder
  open, sentinel preservation, and project/task rename/remove/delete behavior.
- Resource usage was the load-bearing false coverage: the test name claimed
  complete, partial, and unavailable projections, but its assertions exercised
  only partial values; every fixture task was immediately `completed`, and no
  paused/resumed or restored usage snapshot existed.

## Metrics RED to GREEN

- The replacement Electron scenario first failed exactly because `Running
  project metrics` rendered `Completed`. This established the missing runtime
  behavior before the fixture implementation.
- The fixture now persists per-task aggregate usage beside its private test
  state while projecting only strict History summaries and
  `TaskResourceUsageV1` through the page API.
- One scenario starts running and completed tasks in both project and global
  scopes and checks task title, resolving project/Other identity, and History
  status.
- Complete usage asserts exact generation requests, input/output tokens,
  first-response latency, active duration, cache percentage, and exact `6/8`
  cache evidence.
- Partial usage asserts the exact request count and active duration, an unknown
  input total, an explicit `>= 678` output lower bound, absent latency, and
  unavailable cache rate.
- Unavailable usage rejects closed at the fixture API, clears the prior task's
  values, renders all six metrics as unavailable, and exposes the bounded
  status message. A stale/unknown task ID also rejects rather than receiving a
  fabricated complete snapshot; only the fixture's explicitly known legacy
  History task retains its compatibility aggregate.
- Pausing advances the deterministic simulated wall clock by 60 seconds while
  keeping active execution at 3 seconds. Resuming adds only 2 active seconds.
  At pause and resume the test reasserts all six exact values and the `6/8`
  cache evidence, proving that active duration is the only changing aggregate.
  The selected-task subscription refreshes each projection through the existing
  closed `TaskActivity` event channel.
- Closing and relaunching Electron with the same profile restores the exact
  running global task, Other identity, and full six-metric 5-second snapshot.
- A first attempt changed the fixture task-event envelope and made all four
  real Electron layout viewports fail to receive their long status event. The
  focused root cause was the fixture-only event shape; restoring the existing
  raw `TaskActivity` channel made both the layout and metrics regressions green.

## Acceptance behavior

- Project fixture state is profile-local and contains no absolute root value.
  Main maps the opaque selection privately to `selected-project-root` or
  `relocated-project-root`, reads actual directory entries and permission bits,
  rejects unavailable roots, and filters symbolic links. Only opaque IDs,
  project summaries, relative labels, safe preview content, workspace policy,
  and strict usage aggregates cross to the Renderer.
- Folder-open, list, preview, reference, relocate, rename, remove, task start,
  task rename, and usage calls are captured behind a test-only Electron app
  symbol. Main-only diagnostics prove folder-open resolved the exact private
  root. The page receives no diagnostic hook, absolute path, or filesystem
  authority, and teardown removes the diagnostic symbol symmetrically.
- At 1280 px the test drives the panels to the combined 638 px boundary,
  asserts the logical central budget is exactly 640 px with a main region of at
  least 640 px and no overflow, restarts to restore 360/278 px, then relaunches
  at 1100 px and proves the stored widths re-clamp to 238/220 px.
- Wide panel widths use ordinary local UI storage, restore after restart, and
  are clamped by the existing reducer against the current viewport.
- Medium/compact Files drawers receive the actual project/global context label;
  the 900 px global drawer therefore announces `Global files`.

## Verification evidence

- New project workspace Electron E2E: `15/15` passed after the filesystem,
  boundary-width, and metrics changes.
- Exact brief Renderer files: `12 files / 166 tests` passed.
- Real Electron renderer layout: `2 files / 15 tests` passed at compact,
  boundary, medium, and wide viewports.
- `pnpm typecheck`: passed.
- `pnpm --filter @onepix/desktop build`: passed; Main 1,689 modules, Preload 182,
  Renderer 1,969. Only the pre-existing media dynamic/static import warning was
  emitted.
- `git diff --check`: passed.
- The brief's literal Renderer scan matched only existing `profile:` type/
  parameter text in Provider settings. A boundary-aware scan found no
  Node/Electron import, `file:` URL, `root_path`, `absolutePath`, `ipcRenderer`,
  `window.require`, or process authority in Renderer production source.

## Complete-suite boundary

The required `pnpm test` was run first in the sandbox and once again with
loopback/child-process permission. The permitted run finished with `342 files
passed / 18 failed`, `6,599 tests passed / 92 failed / 37 skipped`.

The remaining failures are outside the Task 8 mutation boundary and already
present in the base/cross-scope repository state: missing `.cache/ffmpeg`
runtime inventory, release matrix assertions that omit the current Linux
target, old M4 task-start requests without required workspace, old M7 stacked
navigation/source scans, release/private-signing lexical scan false positives,
tracked SDD process-artifact policy, clean-candidate-only M9 evidence, package
fixtures that require the missing runtime cache, and existing timeout/evidence
failures. The Renderer-localization and renderer-layout-runtime tests also
encode the removed stacked UI/source-text shape rather than navigating the
approved workspace. Per the explicit task boundary, none of Foundation,
native, release, configuration, ledger, or unrelated global gate code was
changed to mask these failures.

## Review

The first independent bounded review found no Critical issues and four
Important acceptance weaknesses: no exact 640 px boundary exercise, incomplete
pause/resume/restart metric snapshots, unknown usage failing open, and
display-name-driven folder states. All four received test-first regressions and
the fixes described above. The same reviewer then re-reviewed the current diff,
fixture boundary, Electron evidence, and report and returned `READY` with zero
Critical, Important, or Minor findings. The documented cross-scope complete-
suite failures were explicitly excluded from that bounded verdict.
