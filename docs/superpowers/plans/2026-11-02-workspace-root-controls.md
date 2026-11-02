# Workspace root controls implementation plan

> Execute inline with superpowers:executing-plans. The user's request explicitly authorizes direct implementation.

**Goal:** Give existing/new tasks inherited root permissions and compact file panels; disable all video PiP.
**Architecture:** Shared tree root row; reducer-owned scope-specific draft rules; existing native grant updates before execution.
**Tech stack:** React, TypeScript, Vitest, existing workspace grant API.
**Spec:** docs/superpowers/specs/2026-11-02-workspace-root-controls-design.md

## Constraints and review focus

- Keep existing navigation and production flows; preserve user files/media.
- Draft rules cannot leak between project/global roots or fresh drafts.
- Failed/unknown permission updates must not start Agent/model/media execution.
- Retried creation uses its captured original rules and existing operation identity.
- Root is a permission/toggle row, not a native file reference.
- Apply only scoped tests and type checking; no broad release checks.

## Task 1: Root and compact panel

- [x] Add failing tests to workspace-context-panel.test.tsx for project/global root controls, inherited child state, root selection, and removed duplicate block.
- [x] Extend ProjectFileTree with a root label/toggle and shared permission controls; wire draft permissions and remove duplicate selection heading.
- [x] Run file tree/panel and native permission regressions.

## Task 2: New-task permissions

- [x] Add failing reducer and composer tests for scope isolation, fresh reset, pre-send updates and refusal/retry.
- [x] Store draft rules in workspace state, pass them through App/NewTaskWorkspace, apply captured rules before Agent send and manual generation through existing grant API.
- [x] Run reducer/new-task/new-composer direct regressions.

## Task 3: Video and reference behavior

- [x] Add player regression assertions and disable PiP on all video elements.
- [x] Exercise Agent text and direct media reference eligibility; withdraw the unused text receiver when the durable composer is active, preserving direct media targets.
- [x] Run final affected checks, typecheck, diff review.
- [ ] Integrate under existing user merge/push authorization.

## Results

- Final focused run: 8 files, 199 tests passed (new-task workspace/composer, root panel, workspace reducer/navigation, native workspace host/authority and path contracts).
- Earlier affected renderer run: 12 files, 188 tests passed, covering file tree, output panel, history, material, style and creation preview components. Counts overlap; combined coverage is 14 unique files / 245 tests, not 387 distinct tests.
- `pnpm typecheck` passed after the last product code change; `git diff --check` clean.
- Independent read-only whole-change review and follow-up review of the reference guard found no blockers.
- One existing reducer exact-shape fixture now includes the new empty permission map. No golden artifact refresh.
- Ruling: new-task draft rules use existing Main grant updates after task creation, before send/start; an uncertain update blocks execution until the same captured rules are confirmed. A different post-create grant is never overwritten by retry.
- Ruling: retain project scope when the project record is unavailable instead of silently showing global files; unavailable projects cannot edit grants through the panel.
- Omitted full E2E, packaging/build, release gates and paid generation: changes affect renderer controls and existing permission calls; scoped native/renderer regressions and type checking cover this development change. These results are not release evidence.
