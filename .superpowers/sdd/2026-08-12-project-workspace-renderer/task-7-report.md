# Renderer Task 7 report — medium and compact accessible drawers

## Scope and authority

- Base: `06fe558a956e12e645d76540bd10eaa0e4326e4`.
- Implemented only Task 7 Renderer drawers, their focused tests, and the existing real Electron layout gate viewport fixtures.
- `WorkspaceState.drawer` remains the sole drawer authority. App only dispatches its existing mutually exclusive `drawer.open` and `drawer.close` actions; no second drawer state or bridge authority was introduced.
- The wide sidebar/context structure, both `WorkspaceResizeHandle`s, central routes, File/History surfaces, task metrics, and Agent authority remain unchanged.
- No configuration, Foundation, Main, preload, native, release, or controller ledger file was changed.

## RED → GREEN evidence

1. `pnpm vitest run apps/desktop/test/renderer/focus-drawer.test.tsx apps/desktop/test/renderer/workspace-shell.test.tsx` was RED: the new FocusDrawer import could not resolve, and medium/compact shell assertions could not find a dialog after the relevant trigger click (`2 files failed; 2 interaction assertions failed; FocusDrawer suite did not collect`). This proved overlay behavior was absent.
2. The first minimal implementation exposed a real accessibility defect: the backdrop carried `aria-hidden="true"`, which also hid its descendant `role="dialog"` from the accessibility tree. The exact focused gate then failed `4` assertions while the DOM showed the dialog beneath the hidden backdrop. Removing that inherited hidden state was the one-line GREEN correction.
3. Independent review found one Important dynamic-tabbable edge: when a drawer initially had no enabled descendants, a newly enabled first button let Shift+Tab escape from the panel. The exact RED (`4 tests / 1 failed`) now exercises `panel → enable first button → Shift+Tab`; GREEN traps any active element outside the fresh tabbable set to first/last by direction.
4. Focused GREEN: `pnpm vitest run apps/desktop/test/renderer/focus-drawer.test.tsx apps/desktop/test/renderer/workspace-shell.test.tsx` — `2 files / 15 tests passed`.
5. The real Electron gate at the required new 900 px medium fixture exposed `.history-toolbar` clipping. Root cause: the old query-controls breakpoint used the outer `max-width: 859px`, while a 900 px medium window gives the central workspace only 680 px after the required in-flow 220 px sidebar. The focused `760–1099px` workspace-main rule now applies the same compact toolbar grid to the actual medium central width.
6. Real Electron GREEN: `pnpm test:renderer-layout` — `2 files / 14 tests passed` after the correction.

## Delivered behavior

- `FocusDrawer` is a portal-free sibling inside `workspace-root`. Its panel has `role="dialog"`, `aria-modal="true"`, an explicit accessible label, initial focus on its first enabled interactive descendant (or the panel), a fresh ordered Tab/Shift+Tab trap, Escape handling, target-only backdrop pointer handling, and explicit trigger restoration during close/unmount cleanup.
- Medium keeps the 220 px sidebar in flow and opens Files as the right drawer. Compact has separate trigger buttons; reducer state makes Projects and Files mutually exclusive.
- The responsive CSS is exact: `max-width:1099px` uses `220px minmax(0, 1fr)` and hides in-flow context; `max-width:759px` uses `minmax(0, 1fr)` and hides in-flow sidebar. Drawers are fixed below the 48 px top bar, with left/right widths `min(88vw, 320px)` and `min(90vw, 360px)`.
- The Electron gate now exercises 390×844, 759×900, 900×800, and 1280×800 and requires document `scrollWidth === clientWidth`.

## Verification gates

- Focused drawers/shell: `2 files / 15 tests passed`.
- Affected App/state regression: `pnpm vitest run apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/workspace-state.test.ts --reporter=dot` — `2 files / 86 tests passed`.
- Final combined focused Renderer gate: `4 files / 101 tests passed`.
- `pnpm typecheck` — passed.
- `pnpm --filter @onepix/desktop build` — passed; only the pre-existing media static/dynamic chunk warning was emitted.
- `pnpm test:renderer-layout` — `2 files / 14 tests passed` in real Electron. The initial sandbox run correctly failed at `listen EPERM 127.0.0.1:5173`; the approved local loopback rerun produced the result above.
- `git diff --check` — passed.

## Security and scope checks

- Renderer additions import no Node.js, Electron, provider SDK, filesystem API, generic IPC, or path/root authority. The only `window.onePix` references in the scoped scan are the pre-existing App projection boundary.
- CSS widths are fixed values or bounded `vw` expressions; main/root retain `min-width:0` and hidden document overflow.
- No ledger was modified or staged.

## Review

- First independent spec/quality review found one Important dynamic-tabbable focus-trap escape. It received the exact RED/GREEN above.
- Bounded independent re-review: `READY`; zero remaining Critical or Important findings.

## Post-gate Quick Create regression

- A controller combined gate later reproduced `renderer-app.test.tsx` failing the immediate exact-template handoff: it expected the selected `SECOND_TEMPLATE` key and received the first visible template key. The isolated suite reproduced the same failure once; a subsequent isolated pass established it as a render-timing race, not a drawer interaction or cross-file pollution issue.
- Root cause: `QuickCreateForm` resolved its template catalog by committing `visible[0]`, then relied on a later passive `templateEntry` effect to replace that key. The immediate post-navigation assertion could therefore observe the incorrect first template.
- The existing end-to-end regression was tightened in name to `immediately enters Quick Create from one exact preview template`; its unchanged exact key assertion was the deterministic RED. The catalog commit now chooses the matching entry template before its first visible selection commit, preserving the existing later effect for subsequent catalog updates.
- GREEN: isolated `renderer-app.test.tsx` passed `65/65`; the Task 7 four-file focused gate passed twice consecutively, `101/101` each; `pnpm typecheck` and `git diff --check` passed. Bounded independent re-review: `READY`, with zero Critical or Important findings.
