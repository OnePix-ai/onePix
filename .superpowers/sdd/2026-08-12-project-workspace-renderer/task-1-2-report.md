# Renderer Tasks 1–2 report — adaptive workspace state and resizable shell

## Baseline and scope

- Base: `6de84798d88838bd8a29920e8f0383f097dfa8d4`.
- Scope: Renderer workspace state, semantic shell/top bar, two wide-mode resize borders, narrow localization additions, and directly affected Renderer/layout tests.
- Existing task, Agent, Template, History, Settings, health, and localization components remain mounted and their focused regression suites pass.
- No Foundation, Main, preload, native, release, configuration, or controller-ledger file was changed.
- No second settings authority was introduced. The state initializer accepts restored numeric widths and clamps them before rendering; App exposes one narrow resize/reset dispatch boundary until configuration Task 9 supplies the shared no-clobber preference adapter.

## TDD evidence

### State RED / GREEN

1. The initial state test failed because `features/workspace/workspace-state.ts` did not exist.
2. The first GREEN covered viewport thresholds, the exhaustive reducer, mutually exclusive allowed drawers, project removal and draft locks, invalid/stale restores, reset, resize, and viewport shrink: 19/19 tests plus TypeScript passed.
3. Self-review added a combined stale-opposite/explicit-resize test at 1100 px. RED was exact: 19 passed / 1 failed because `{ sidebar: 184, context: 480 }` violated the center budget. The implementation now clamps the changed panel first and, only when a stale opposite value makes that impossible, also clamps the opposite. Fresh GREEN: 20/20 plus TypeScript.

### Shell RED / GREEN

1. The initial shell tests failed because `WorkspaceShell`, `WorkspaceTopBar`, and `WorkspaceResizeHandle` did not exist; the App preservation assertion also failed against the old stacked document.
2. Focused shell GREEN: 11/11.
3. The first App/localization integration run exposed two real regressions:
   - the compact top-bar Utility text duplicated the existing visible `SystemStatus` text;
   - the existing History toolbar clipped at the new 800 px central width in the 1280 px Electron viewport.
4. The top bar now uses an icon with an accessible status label, while the existing detailed SystemStatus remains mounted. A bounded 1100–1399 px History toolbar rule preserves all controls without clipping. Fresh shell/App/localization GREEN: 3 files, 73/73.

## Clamp math and invariants

- Viewports: wide `>=1100`, medium `760–1099`, compact `<760`.
- Defaults: sidebar/context `220/260`.
- Bounds: sidebar `184–360`; context `220–480`.
- Wide budget: `viewport - 640 center - 2 one-pixel borders`.
- At 1100, defaults clamp to `220/238`: `1100 - 220 - 238 - 2 = 640`.
- At 1280, an oversized restore clamps to `360/278`: `1280 - 360 - 278 - 2 = 640`.
- Shrinking that state to 1100 clamps to `238/220`: `1100 - 238 - 220 - 2 = 640`.
- A stale `360/480` pair explicitly resizing the sidebar at 1100 becomes `184/274`; explicitly resizing the context becomes `238/220`. Both leave exactly 640 after the two borders.
- Live `aria-valuemax` uses the opposite width and the same budget. Medium/compact retain clamped width state but render no separator.

## Pointer, touch, keyboard, and accessibility

- Each visible border handle is a focusable named `role="separator"` with vertical orientation and exact live `aria-valuemin`, `aria-valuemax`, and `aria-valuenow`.
- A 9 px transparent hit target is centered on each one-pixel visual region border; the layout does not add a decorative separator column.
- Primary mouse and touch pointers request capture, continue through window-level move events outside the element, suppress selection, and release capture/listeners/body state on pointer up, pointer cancel, or unmount.
- ArrowLeft/ArrowRight moves the visual border by 8 px; Shift changes the step to 32 px. Context width arithmetic is deliberately reversed so the right border still moves in the pressed visual direction.
- Home/End reaches the currently valid visual extreme, Enter/Space and double-click reset to the jointly clamped 220/260 defaults, and React preserves focus on the same separator node.
- Top-bar Projects appears only in compact; Files appears below wide; no invisible or focusable separators exist in medium/compact.

## Layout and compatibility

- The root is `48px minmax(0, 1fr)` at `100dvh` with page overflow contained.
- Wide uses the two numeric CSS variables around `minmax(640px, 1fr)`; medium keeps the 220 px project navigation plus central region; compact renders only the central region and both future drawer triggers.
- Sidebar, main, context, and future project-scroll region each own their scroll; the document does not own horizontal scroll.
- Existing App hash links and task/template/history/settings component order remain intact in a temporary project-navigation group plus central/context projection. The nested-navigation landmark was corrected to a labeled group inside the shell's single project-navigation landmark.
- The affected Electron fixture retains all zero-geometry, clipping, overlap, overflow, sandbox, and secret checks while measuring the new top bar and central band width contract.

## Security

- Renderer additions import no Node.js, Electron, provider SDK, or filesystem API and receive no root or absolute path.
- The required broad scan's `file:` alternative reports only pre-existing `profile:` type annotations in `ProviderSettings.tsx`; a refined `file://`/Node/Electron/root/path/IPC scan has no findings.
- CSS custom properties are produced only from bounded numeric reducer values with a fixed `px` suffix.

## Independent review

- Final independent bounded read-only review: `READY`, with zero Critical and zero Important findings.
- The reviewer explicitly confirmed that `aria-orientation="vertical"` is the correct WAI-ARIA value because each visual separator is a vertical line between left/right regions. The brief's “horizontal orientation” describes the width-adjustment axis; setting the separator itself to horizontal would be incorrect.
- The review verified joint clamp behavior, pointer/touch lifecycle, right-border direction, keyboard/reset/focus behavior, all three viewport structures, scrolling/overflow, existing App/Utility/localization reachability, Renderer security, and scope/ledger hygiene.

## Fresh final verification

- After the final review, `pnpm vitest run apps/desktop/test/renderer/workspace-state.test.ts --reporter=dot` — 1 file, 20/20 passed.
- After the final review, `pnpm vitest run apps/desktop/test/renderer/workspace-shell.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx --reporter=dot` — 3 files, 73/73 passed.
- Directly affected: `pnpm vitest run apps/desktop/test/renderer-layout-runtime.test.ts tests/renderer-layout/agent-planning-layout.test.tsx apps/desktop/test/localization.test.ts --reporter=dot` — selected default-config files, 5/5 passed.
- Directly affected: `pnpm test:renderer-layout` — 2 files, 14/14 passed in the real Electron gate (rerun outside the sandbox only because binding `127.0.0.1:5173` returned `EPERM`). No production or layout-test file changed after this gate.
- After the final review, `pnpm typecheck` — passed.
- After the final review, `pnpm --filter @onepix/desktop build` — passed; only the pre-existing media static/dynamic import chunk warning was emitted.
- After the final review, `git diff --check` — passed.
- After the final review, the required broad security scan produced only the documented pre-existing `profile:` substring false positives; the refined Node/Electron/`file://`/root/path/IPC scan produced no findings.
