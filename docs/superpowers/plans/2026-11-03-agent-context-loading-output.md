# Agent Context and Reliability Implementation Plan

> Execute the user's detailed request using independent domains under superpowers:dispatching-parallel-agents, with root integration and final review.

**Goal:** Support directory context, reduce task-open waiting, and make model correction actionable.
**Architecture:** Extend existing native references and authorized workspace tools; separate display-only hydration from complete mutation authority; retain the bounded structured-output correction loop.
**Tech Stack:** Strict TypeScript, Zod, React, native filesystem owner, Vitest and Playwright.
**Spec:** docs/superpowers/specs/2026-11-03-agent-context-loading-output-design.md

## Constraints and review focus

- Preserve original files/media and all currently selected context/knowledge.
- Directory descendants remain subject to read permissions and native identity/symlink checks.
- Late callbacks cannot attach to another task or scope.
- Partial, stale or inconsistent detail cannot enable mutation or execution.
- Output diagnostics expose schema-owned paths/types, never rejected user values; correction remains bounded and fully validated.

## Tasks

- [x] Directory context: reproduce disabled directory selection; add current reference descriptor, lazy tool context and native ownership checks; connect both selectors and position chips; test new/existing tasks, reload, permissions and changed identity.
- [x] Loading: hold a history continuation page to reproduce blank workspace; show display-only first page, keep authoritative detail gated, clone paged accumulators, cover revision restarts/switches/subscription refresh.
- [x] Output: reproduce the persisted voice-pins type diagnostic; normalize empty omitted inventories only for an explicit new continuity section; add finite expected-type and scoped correction guidance; verify normalization needs no correction, wrong types get one bounded correction, existing pins remain and unresolved references or semantic conflicts stay rejected.
- [x] Integrate and independently review the three domains. Run direct regressions, TypeScript and affected browser scenarios after final changes.
- [x] Freeze the tree, run the requested full development verification, diagnose failures and fix confirmed defects, then verify the ordinary build before authorized main integration. Keep interrupted/failed reports intact.

## Full-verification findings

The frozen implementation passed 16,044 unit tests (24 conditionally skipped), 52 layout tests, TypeScript, catalog/source checks and the desktop build. The original complete development verifier remains `LOCAL_FAIL`: its Electron suite passed 51 cases, skipped five default-disabled specialist cases, and failed a History case before kernel admission. A separate normal Electron run reproduced that early boundary in Motion. Neither failure is a proven startup fix merely because later tests pass.

Diagnostic runs independently exposed two cancellation defects. Cancellation now restores and validates the original native task scope before persisting its terminal, while rejecting obsolete callers. The direct entry reconciles an expected cancelled completion only with exact admission/request/run/origin and durable terminal proof. Native JSON stores and the actual Utility event port verify no subsequent generic failure; unrelated errors and ownership loss still fail. Both fixes received independent review, followed by 113 passing direct regressions, a fresh TypeScript check and desktop build.

Preserve the original failed verifier and all retained profiles. Temporary error observers operated only on a derived bundle and restored its exact bytes; their runs are diagnostic evidence. The earlier intermittent pre-bind failure was not reproduced in the final complete normal-build run. Its root cause remains unconfirmed; the passing regression and added diagnostics do not establish that it has been eliminated.

The ordinary development build now records direct-start failure phases through the existing bounded private diagnostic writer. It retains only validated task/session identifiers, finite guard/storage/native facts and schema-owned paths. Observer failure cannot replace the original rejection, and arbitrary error accessors cannot inject log values. The final 39-test diagnostic/cancellation set and fresh TypeScript check passed after independent review; the complete cancellation regression set remains covered by 113 passing direct checks.

## Final ordinary-build verification

- `pnpm exec playwright test tests/e2e --max-failures=1`: **52 passed, 5 skipped, 0 failed**, exit 0, 50.4 minutes. This includes native new/existing directory context, cold restart and feedback, History, Motion, cancellation/recovery, resource operations, one-click creation, and an actual one-minute mixed-source video.
- The five skipped cases are explicit original-profile/assembly/admission diagnostics and the retired History Workbench case. They are not ordinary current functionality coverage.
- The tested code tree was `ea66481d2cc7fd6c940eadf6b3ba9e386f4726b1`. Only this plan's completion notes changed afterward. The ordinary utility bundle was unchanged before/after the full run: SHA-256 `aa2a81a2b0fdecfc5fbcd49704da40e4dd8d6e86ed5651d7b6c21863f9156c0b`; no temporary observer was present.
- Fresh post-change TypeScript, desktop build (19 JavaScript checks), repository self-containment and supply-chain checks (405 components) passed.
- The complete unit/layout suites were not repeated after the final localized cancellation/diagnostic changes; their affected native, entry and diagnostic checks were rerun as documented above. Packaging, Candidate/trusted release, live-provider and dedicated performance gates were not requested or run as final evidence. These results are development feedback.

The original failed verifier remains at `test-results/development-verification/full-context-2026-11-03.json`. The independent final ordinary-run log/status are `/private/tmp/onepix-final-normal-e2e-20261103final01.log` and `/private/tmp/onepix-final-normal-e2e-20261103final01-status.json`.
