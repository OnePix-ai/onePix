# Series Planning Admission Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Seal new series authoring and reject incomplete execution references before approval, then complete the requested three films through onePix.

**Architecture:** Share the existing short-drama authoring checks with embedded series recipes. The normalizer receives an ephemeral authenticated host owner, derives fresh initial-state digests, verifies explicit contexts and resolves real templates. Host wiring supplies the same facts in planning and direct authoring; immutable approved replay bypasses resealing.

**Tech Stack:** pnpm, strict TypeScript, Zod, Vitest, existing onePix desktop/native pipeline.

**Spec:** `docs/superpowers/specs/2026-11-10-series-planning-admission-design.md`

## Global Constraints

- Preserve every original source, generated image, failed attempt and previous plan.
- Unknown ownership fails closed; candidate fields never establish freshness.
- No new task hierarchy, workflow, runtime or mandatory stage confirmations.
- Do not change supplier timeout policy: default ten minutes, maximum thirty minutes.
- Use affected unit/direct regressions, type checking and desktop build; omit full release gates.

## Review Focus

- A stale work revision or digest cannot authorize fresh-state sealing (Task 3).
- Retained checkpoints with incorrect digests fail without mutation (Task 2).
- Missing expected-change targets do not imply a predecessor fact is unavailable (Task 2).
- An unavailable/ambiguous template never becomes an authoritative reference (Task 2).
- Approved replay never calls authoring normalization (Task 3).

### Task 1: Restore shared recipe semantics

**Files:** Create `packages/application/src/creation/production-authoring-validation.ts`; modify `creation/production-input.ts` and `series/production-input.ts`; test `packages/application/test/series-production-input.test.ts`.

**Interfaces:** `validateProductionAuthoring(input, assets, publish, fail)` consumes the shared instance/character/layout/shot/video fields and emits bounded issue paths. Standalone screenplay validation remains separate.

- [x] Write table-driven cases for missing/wrong-category scenes, missing instances/views, duplicate identities, explicit duration without frames and missing postprocess route. Assert matching standalone/series rejection and valid fixture acceptance.
- [x] Run the focused file; observe the series cases fail.
- [x] Extract the existing standalone checks, retain state checks, and call the same helper for series recipes.
- [x] Run the focused file and direct production-authoring regressions; expect all pass.
- [x] Commit `fix: share episode authoring validation with series`.

### Task 2: Seal and validate series planning inputs

**Files:** Create `packages/agent-planning/src/series-authoring.ts`; modify `execution-request-normalizer.ts`, its narrow exports and `execution-input-validation.ts`; test `packages/agent-planning/test/series-authoring.test.ts` and existing normalizer regressions.

**Interfaces:** `SeriesAuthoringOwner { work: ProductionRevisionRef; fresh: boolean; check(): Promise<void> }` is host-only, never IPC data. `normalizeExecutionRequest(raw, owner?)` uses it for series. Normalizer dependency `seriesAuthoringOwner?(agentSessionId: string)` resolves the planning owner. Shared helper seals only fresh, non-retained explicit inputs; all explicit contexts run through `compileEpisodeContext`.

- [x] Write cases for canonical fresh sealing with unchanged story content; missing/foreign owner; forged retained digest; unknown required fact; valid predecessor with non-exhaustive goals; template exact/single/ambiguous/unavailable; owner revocation during normalization. Assert inputs remain unchanged.
- [x] Run the smallest failing cases before implementation.
- [x] Implement owned-work matching, fresh snapshot derivation, explicit context compilation and finite issue paths. Preserve predecessor runtime rebasing and original source verification. Resolve every embedded template from the authoritative port, sharing the standalone resolver.
- [x] Run the new file plus existing normalizer/diagnostic tests; expect all pass.
- [x] Commit `fix: seal owned series proposals before approval`.

### Task 3: Authenticate both product entry paths

**Files:** Create `packages/node-engine/src/internal/utility/series/authoring-owner.ts`; modify `assembly.ts`, `task-session/creation-entry.ts`, `creation-live-stage.ts`, `creation-execution-policy.ts`, and planning guidance in `packages/agent-runtime/src/openai-agents-planning-adapter.ts`; test desktop utility authoring-owner/execution-policy tests and affected planning-entry regressions.

**Interfaces:** The owner helper derives `work` and `fresh` from an authenticated current creation state. Planning resolves its original saved generate attempt and verifies `planningOriginCurrent`; direct entry uses the existing live-stage authorization. Supply current native template references through a host dependency, not Renderer metadata.

- [x] Write cases proving stale/foreign work and old generate attempts fail; fresh empty series succeeds; prior operations or committed series references prevent resealing; direct preparation receives identical host facts; approved replay bypasses preparation.
- [x] Observe focused failures, then wire host owner/template ports and recheck ownership after asynchronous reads.
- [x] Give the planning adapter precise guidance for scene definitions, known required facts, original adopted bindings and host-owned digest/template fields. Keep its strict output schema and approval scope.
- [x] Run the focused node entry tests and planning regressions; expect all pass.
- [x] Commit `fix: authenticate series authoring in desktop entry paths`.

### Task 4: Verify, integrate and produce

Follow-up found on the actual desktop restart: the saved unapproved candidate is now correctly rejected by the stronger schema, but strict plan projection makes the whole task unreadable (`refresh_required`). Treat this as a recovery defect within the approved repair: preserve the original bundle unchanged; project only an unapproved incompatible candidate as a bounded existing planning failure without an approvable plan. Exclude approved/starting/started executions from this fallback. Task summary/detail must expose a conversational phase so the existing new-message/replan path can retire the old binding. Cover projection, no mutation, approval boundaries and task phase with focused failing tests before the fix.

- [x] Run final affected regressions, `pnpm typecheck`, `pnpm build`, and `git diff --check`; inspect complete results.
- [x] Obtain one fresh whole-change review; address important findings with failing tests first.
- [ ] Merge/push main under the standing user authorization. Restart the built app only when the current operation is settled.
- [ ] In onePix, revise the existing series plan using the specific rejected story/asset references. Obtain a fresh plan; check actual scene definitions, templates, context compilation, three independent episode outputs and sub-minute timing.
- [ ] Obtain the specific image-transmission confirmation at generation time. Approve and execute within the existing scope, then inspect all three real MP4 outputs and durations. Code verification alone does not complete production.
