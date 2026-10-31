# Materials Workbench and Agent Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the approved compact material library, reference-safe deletion, shared task budgets, and bounded recovery of known Agent failures.

**Architecture:** Keep immutable publication/adoption contracts and the deterministic media kernel. Add trusted manual asset admissions and durable task-level execution accounting; render the new material table and editor only in the existing asset page.

**Tech Stack:** pnpm, strict TypeScript, Zod, React, Vitest, JSON stores, typed Electron host boundaries.

**Spec:** `docs/superpowers/specs/2026-10-28-materials-workbench-and-agent-recovery-design.md`

## Global Constraints

- Only the asset page material layout changes; existing styles and all other page layouts and functions stay intact.
- Add budget/recovery controls to the existing task configuration group; do not add task creation forms.
- Model/tool/amount totals default unlimited; recovery defaults to two additional attempts, zero disables it.
- Existing user files/media and exact task-bound versions survive edits. Referenced assets cannot be deleted.
- No second runtime, asset directory or legacy execution path; JSON originals remain authoritative.
- Renderer uses typed host APIs; domains/applications do not depend on Electron, React, storage or provider SDKs.
- Run only focused unit tests/direct regressions, plus relevant type/build checks; no full gates or external paid calls.
- User has approved design and explicitly requested inline implementation, testing, merge to main and push; continue between tasks without further permission prompts.

## Review Focus

### November 1 corrective batch: unavailable asset adoption

- [x] Persist exact, pre-effect adoption failures as terminal original-operation outcomes; never infer failure from an unreadable or partial adoption record.
- [x] Resolve keyed command exceptions through the original read-only receipt lookup before reporting unknown. Never execute again in that path.
- [x] Feed actionable asset failures to the existing bounded recovery loop; clarify that only adoptable query results can be adopted.
- [x] Regress native adoption, source binding changes, partial writes, restart/lost replies, cancellation, permissions and bounded recovery. Keep existing workflow policies and all page layouts.
Delivery authorized by the user: commit, merge main and push after affected checks pass.

Ruling: use the existing adoption JSON record for pre-effect failure receipts and the existing registry/recovery loop — these are missing branches of the approved recovery design, not a second execution system. A failure may be settled only while original target reservation is absent; partial/unreadable originals remain unknown. If this invariant changes, the failure classifier must change with it.

Evidence (November 1): 96 distinct focused unit/native/functional cases passed across the selected runs: 20 adoption/transport/location, 35 registry/permissions/bridge/contracts, 31 recovery/policy/cancellation, 7 real Main-to-creator asset variants, and 3 host/style regression cases. The native variants cover normal media, three-view package hydration, archive/restore, unbound/missing/changed sources, and recovery of an old unknown without a second adoption dispatch. TypeScript, production build and all 18 built-JavaScript checks passed. No paid model calls, full suite, verify:task, E2E or release gates were run; this is development verification only.

Final review: the reviewer identified non-read-only adoption loads; absent/corrupt evidence test RED→GREEN using the existing pure reader. Native tests additionally exposed missing binary closure validation and the expired dispatch-timer path; both now have passing direct regressions. Existing delayed-receipt tests explicitly delay the receipt instead of requiring a known outcome to remain unknown. The test-only Testing Library option correction removes two pre-existing type errors without UI changes.

- A browser download ID presented as a workspace import must yield proven pre-effect rejection, while post-effect failures remain unknown (Task 1).
- Continue/restart/model switches or batch children must not reset task counters or create recovery allowance (Tasks 2–3).
- Adoption racing deletion and failed task deletion must not drop reference protection (Task 5).
- Saving/replacing an asset must preserve existing task snapshots and prevent stale overwrites (Task 4).
- Unsupported previews, stale search responses, scope changes and styles navigation must not break other workspaces (Task 6).

---

### Task 1: Preserve known pre-effect Action rejection

**Files:** command registry in `packages/agent-execution/src/command-registry.ts`; workspace host/client and source adoption in `packages/node-engine/src/internal/{main,utility}`; focused command/source tests.

**Interfaces:** Produce an explicit trusted pre-effect rejection/observation path bound to original action+input; commands without proof keep existing unknown semantics. Browser download artifacts retain their existing verified resolver.

- [x] Write tests proving a research download ID cannot be adopted as workspace import, produces actionable failed observation before effects, and a throw after reservation stays unknown.
- [x] Run the failing test with `pnpm exec vitest run packages/agent-execution/test/command-registry.test.ts` and the source-specific regression as located in the implementation.
- [x] Implement rejection classification and durable original-rejection lookup; clarify `creation.source.adopt` guidance, without weakening original source identity checks.
- [x] Run affected registry tests and `apps/desktop/test/utility/creation-source-adoption.test.ts` (filtered to changed paths when native fixtures are expensive). Expected: all selected cases pass.
- [x] Commit the Action fix and record evidence.

### Task 2: Shared task tool allowance and settings

**Files:** `packages/contracts/src/settings.ts`, `packages/domain/src/creation-policy.ts`, creation allowance/state contracts and operation service, task configuration UI/localization, original task admission wiring.

**Interfaces:** Extend task configuration and original authorization with `max_tool_calls: number|null` and `max_no_progress_retries: number` (0–10, default 2). Preserve shared parent-owner model/cost accounting; persist each unique new tool reservation by task/action identity.

- [x] Add failing settings/default/validation tests and task-budget tests for cumulative unique tool reservations, unlimited defaults, concurrent cap enforcement and replay without double charging.
- [x] Run `pnpm exec vitest run apps/desktop/test/renderer/task-configuration-settings.test.tsx` plus the affected operation-service budget tests. Expected: new assertions fail.
- [x] Implement versioned contracts, propagation through original admissions, host-authoritative task reservations, existing-setting controls, and explicit continuation expansion without clearing usage. Keep safety ceilings distinct from user budget.
- [x] Run direct settings, allowance, creation-budget and task admission regressions, then typecheck. Expected: selected tests/types pass.
- [x] Commit shared budgets and record evidence.

### Task 3: Bounded Agent failure recovery

**Files:** `packages/agent-execution/src/creation-runner.ts`, new focused recovery policy module, creation journal contracts/reducer, runner factory/service propagation and existing status text.

**Interfaces:** Consume Task 1 trusted failure observations and Task 2 original limits. Produce persistent failure-chain recovery state derived from task journal; actual model/tool retries use original allowances.

- [x] Add runner tests: known invalid action adjusts then succeeds; initial failure plus two no-progress retries stops; zero disables; restart/continue/tool-name changes cannot reset; successful verified progress resets; unknown actions reconcile only; authorization/cost/cancel stop.
- [x] Run `pnpm exec vitest run packages/agent-execution/test/creation-runner.test.ts -t recovery`. Expected: new recovery cases fail.
- [x] Implement bounded recovery and structured observations without replaying unknown keyed effects or changing one-click/plan/interactive confirmation policies. Prevent transport and Agent recovery from multiplying hidden retries.
- [x] Run affected runner/journal and source-chain direct regressions. Expected: all selected cases pass.
- [x] Commit recovery changes and record evidence.

### Task 4: Manual material maintenance using existing catalog

**Files:** new `packages/contracts/src/materials.ts`; new application material-management port/service; new trusted manual owner in node-engine; existing catalog/publication/persistence and typed preload/IPC assembly.

**Interfaces:** Typed material request/response contracts for scoped list/detail/create/import/edit/replace/operation status. List uses stable asset identities and exact versions, bounded search/type/source filters and real pagination. Mutations carry operation ID, request digest and expected head. Native picker returns an opaque import handle; preview/open requests use version/entry IDs rather than renderer paths.

- [x] Add application/host tests for text creation, native media import, rename/description/replacement versioning, expected-head conflict, foreign scope rejection, original file preservation and interrupted original-operation recovery.
- [x] Run the new focused material service/host tests. Expected: APIs missing or new behavior assertions fail.
- [x] Implement host-issued manual admissions reusing the existing publication/catalog/payload reader; no synthetic Agent task/session. Add text media support only within bounded native source contracts, preserving all existing callers.
- [x] Run new tests plus asset publication/catalog/adoption direct regressions and affected IPC/type checks. Expected: all pass.
- [x] Commit manual material service and record evidence.

### Task 5: Real deletion under reference protection

**Files:** `packages/application/src/assets/lifecycle-service.ts`, `packages/persistence/src/asset-reference-store.ts`, catalog/publication deletion hooks, `history-deletion.ts`, `AssetRetentionOwner`, manual owner from Task 4.

**Interfaces:** Produce `deletionImpact(asset identity)` across all versions and a durable deletion operation with final transactional reference check. Task history commit unregisters active task edges only after success; publication provenance remains distinct. New reference registration checks original delete state under shared protection.

- [x] Add failing tests for old-version/live/failed-task references, deleting all consumers, failed history deletion retaining protection, adoption/delete races, shared byte preservation and restarted same-delete completion.
- [x] Run `pnpm exec vitest run packages/persistence/test/asset-retention.test.ts` plus the new material deletion tests. Expected: new cases fail.
- [x] Implement activity/provenance separation, cross-version impact, restricted-reference redaction, delete intent/receipt and exclusive closure removal. Preserve external originals and independent task/derived asset bytes.
- [x] Run reference/deletion/history direct regressions and types. Expected: all pass.
- [x] Commit deletion lifecycle and record evidence.

### Task 6: Asset-only compact table and right-pane editor

**Files:** `MaterialWorkbench.tsx`, new `MaterialTable.tsx`/`MaterialDetail.tsx` and assets-scoped styles, localization, `apps/desktop/test/renderer/material-workbench.test.tsx` and focused new components tests.

**Interfaces:** Consume Tasks 4–5 typed APIs. Retain existing style tab, scope control and right-pane host; use new material records instead of raw file tree. Asset page preview capability is local to its components.

- [x] Add failing tests for materials default, bounded search/filter pagination, stale result suppression, right-pane create/import/edit/replace/delete, reference-blocked message, open controls placement, unsupported preview omission and unchanged style navigation.
- [x] Run `pnpm exec vitest run apps/desktop/test/renderer/material-workbench.test.tsx`. Expected: new default/table/CRUD assertions fail.
- [x] Implement compact table and right-pane maintenance matching approved draft. Unsupported kinds have no failed-preview UI; real supported-file read failures remain retryable. Scope CSS to assets.
- [x] Run affected renderer/IPC/preview tests and typecheck; inspect the asset page in dark/light and a narrow viewport using local fixtures. Run build only if production assembly/import changes require it. Expected: selected checks pass, no unrelated layout changes.
- [x] Commit UI, review whole branch, fix material findings with focused regressions, update plan/ledger, merge into current main and push without force.

## Plan self-review

The six tasks cover the approved design sections including source error, all three current creation modes, task totals/recovery, manual records/versioning, real reference-safe deletion and asset-only layout. Shared interfaces are task 1 failure classification → task 3, task 2 authority → task 3, task 4 versioned maintenance → tasks 5–6, and task 5 impact/delete → task 6. No broad test gate is required merely because these are multiple modules.

## Completed validation

Implemented all six tasks and fixed the important findings from one fresh branch review. Final affected deletion/publication/reference/history/UI checks passed (35 tests); restart recovery, original nonce replay and interface checks also passed (13 and 11 tests in their focused sets). The creator maintenance/source/recovery/settings direct regression passed (15 tests). TypeScript, the production desktop build and 18 emitted JavaScript checks passed. Actual asset components were inspected in light/dark at 1440px and dark at 940px, with no document overflow or browser errors.

Verification used local fixtures and native media only. Full suites, E2E, packaging/release gates and paid/external model calls were intentionally omitted under the requested verification scope. Development checks are not trusted release evidence.
