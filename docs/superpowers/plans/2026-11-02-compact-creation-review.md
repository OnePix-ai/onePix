# Compact creation review implementation plan

> **For agentic workers:** Use superpowers:executing-plans to implement these tasks sequentially.

**Goal:** Remove redundant conversation capability toggles and replace inline work/review panels with compact summary rows and scrollable dialogs.

**Architecture:** Keep current task authorization and deterministic execution APIs. New submissions always authorize material analysis and global asset publication; existing submissions can explicitly renew these defaults. Use one renderer dialog/summary component for work versions and both plan-review surfaces, preserving all existing controls and revision checks inside the dialogs.

**Tech Stack:** Strict TypeScript, React, native HTML dialogs, current localized catalogs and Vitest renderer tests.

**Spec:** User request in this conversation, 2026-11-02: remove the two opt-outs; show fixed summary rows with a right-side View button; put full content and actions in scrollable modal dialogs.

## Constraints

- Preserve research selection, model settings, cross-project source grants, task budgets, plan approval and interactive review semantics.
- No automatic plan/stage approval, no mandatory review for direct creation, no source-file changes or parallel product runtimes.
- Scope layout changes to conversation creation/review surfaces.
- Run only affected unit tests and direct regressions; no full suites, packaging, paid models or release gates.

## Task 1: Default conversation capabilities

- [x] Update failing new/continued conversation tests to require no toggles, analysis authorization and global publication by default.
- [x] Remove toggle state/props; unify submission defaults and renew old opt-outs on explicit submission without resetting pending operations.
- [x] Verify new-task and creation-intent regression tests, including budgets, original retry identities and maintenance at review boundaries.

## Task 2: Compact work and review dialogs

- [x] Add failing interaction tests for compact rows, lazy details, modal actions, scrollable content, close/focus restoration and task/plan identity changes.
- [x] Add a shared summary/dialog renderer component; move work, production work and both plan review bodies/actions into it.
- [x] Adapt direct regressions to open View before interacting; retain editing, preview revision, read-only and busy-state coverage.

## Task 3: Verify and integrate

- [x] Run affected checks after final changes, typecheck and bounded local browser checks.
- [x] Obtain read-only review; fix actionable findings.
- [ ] Commit, merge the verified tree into main and push under the user's standing authorization (next step after these checks).

## Verification record

- 271 affected renderer tests passed across 11 files; the four dialog cases were rerun after a test-only TypeScript assertion correction.
- TypeScript and whitespace checks passed. Local browser checks passed for 44px summary rows, lazy content, long scrolling content, 480px viewport, explicit approval/confirmation, and caption commit on Escape.
- Read-only review findings were reproduced and fixed: host-confirmed old-grant resume remains available, and affected E2E flows now explicitly enter/leave modal dialogs.
- Full E2E, build/packaging and release gates were omitted under the repository affected-scope verification rule; existing E2E selectors were updated, not executed.
