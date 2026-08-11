# M6A Asset-Based Pipeline Implementation Plan

> Execute locally with TDD. Do not dispatch GitHub Actions per task; run one
> consolidated local gate after Task 10 and defer centralized remote evidence.

**Goal:** Implement `asset-based@1.0.0` in the pure JS/TS desktop runtime with
characterized behavior, deterministic recovery, and no legacy-source runtime.

**Architecture:** Add strict AssetBased application contracts, extend the
prepared-task resource import boundary, implement an independent eight-step
pipeline over existing ports, compose desktop services from the captured
provider snapshot, and verify the result through fixtures and Electron E2E.

**Stack:** TypeScript, Zod, Vitest, Electron, pnpm, FFmpeg/FFprobe, Playwright.

---

## Task 1: AssetBased Application Contracts

**Files:**
- Create: `packages/application/src/asset-based/contracts.ts`
- Create: `packages/application/src/asset-based/defaults.ts`
- Create: `packages/application/src/asset-based/index.ts`
- Modify: `packages/application/src/index.ts`
- Test: `packages/application/test/asset-based-contracts.test.ts`

Write failing tests for strict draft/normalized schemas, resource ownership
shape, asset count/order, name bounds, duration, analysis selection, animation
mode, speech/BGM defaults, unknown keys, and deep-frozen normalization. Implement
only enough contract/default logic to pass, then run package typecheck/tests.

## Task 2: Secure Multi-Media Resource Selection

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/resource-import-service.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: renderer bridge/types as required by the IPC contract
- Test: `apps/desktop/test/resource-import-service.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`

Write failing tests for image/video allowlists, multi-selection bounds,
per-file TOCTOU validation, cancellation, mixed media, task ownership, cleanup,
and rejection of unselected AssetBased resources. Implement the smallest secure
extension while preserving existing audio behavior.

## Task 3: Pipeline Contracts And Setup Stages

**Files:**
- Create: `packages/pipelines/src/asset-based/contracts.ts`
- Create: `packages/pipelines/src/asset-based/services.ts`
- Create: `packages/pipelines/src/asset-based/progress.ts`
- Create: `packages/pipelines/src/asset-based/steps/setup-environment.ts`
- Create: `packages/pipelines/src/asset-based/steps/determine-title.ts`
- Test: `packages/pipelines/test/asset-based-setup.test.ts`

Drive strict context/inventory/output schemas from failing tests. Characterize
ordered analysis, image failure, video fallback, cancellation, cross-task
resources, title preservation, progress, and provider-snapshot trace binding.

## Task 4: Script, Asset Matching, And Storyboard

**Files:**
- Create: AssetBased `generate-content`, `plan-visuals`,
  `initialize-storyboard`, state/safety helpers, and prompt builders
- Test: `packages/pipelines/test/asset-based-planning.test.ts`
- Add: normalized characterization fixtures under `fixtures/characterization/`

Write failing tests for strict scene output, one-to-five narrations, scene order,
exact identity, display-name correction, first-asset fallback, template pinning,
image/video frame mapping, timestamp determinism, and malformed output.

## Task 5: Structured Narration Audio Composition

**Files:**
- Modify: `packages/media/src/contracts/media-job.ts`
- Modify: media planning/executor and desktop FFmpeg service files
- Test: media contract/planning/executor tests

Add a bounded `concatAudio` media job only if multiple narration artifacts are
present. Characterize ordering, ownership, probe verification, canonical output,
cancellation, and malicious path resistance. Keep single narration as a direct
pass-through.

## Task 6: Asset Production And Tail-Frame Continuity

**Files:**
- Create: AssetBased `produce-assets` step and scheduler/state helpers
- Modify: desktop asset/media services for resource materialization and
  tail-frame extraction
- Test: `packages/pipelines/test/asset-based-production.test.ts`
- Test: relevant desktop service/adversarial suites

Test speech ordering, resource materialization, optional I2V resolution,
audio-driven input, ceil-duration policy, previous-tail reference, rendering,
segment canonicality, deterministic inventory, retries, resume, and abort.

## Task 7: Post-Production, Finalization, And Definition

**Files:**
- Create: AssetBased `post-production`, `finalize`, `definition`, and barrel files
- Modify: `packages/pipelines/src/index.ts`
- Test: `packages/pipelines/test/asset-based-post-production.test.ts`
- Test: `packages/pipelines/test/asset-based-definition.test.ts`

Test exact eight-step identity/order, concat, BGM modes, final probe, output,
ordered persistence warnings, checkpoint parsing, snapshot mismatch, registry
duplicates, and fully offline runner execution.

## Task 8: Desktop Runtime Composition

**Files:**
- Create: `apps/desktop/src/utility/asset-based/` services
- Modify: utility runtime/entrypoint and main dispatch validation
- Test: desktop AssetBased service, runtime, IPC, and adversarial suites

Resolve vision/text/speech/video capabilities only from the captured snapshot,
wire resource bytes without renderer exposure, sanitize failures, register the
definition, and prove zero external work before validation.

## Task 9: Characterization And Offline Dual Run

**Files:**
- Add: deterministic AssetBased fixture generator/comparator scripts
- Add: golden input/output/trace/manifest fixtures
- Modify: package scripts and production-boundary scans

Compare the legacy source implementation baseline to normalized TS results, explicitly whitelist the
security differences from the design, repeat the offline run, and assert exact
output/trace identity with zero network and paid-provider calls.

## Task 10: Electron Integration And Consolidated Local Gate

**Files:**
- Add: a narrow task-start integration route without a temporary nested UI
- Add: Electron E2E happy-path and cancel/resume coverage
- Add: `m6a:gate` local aggregate and evidence summary
- Update: migration program status only after evidence is candidate-bound

Run targeted suites while implementing, then once run formatting, full
typecheck, full Vitest, characterization, offline repeats, visual/media checks,
Electron E2E, desktop build, production scan, host package smoke, and `pnpm
check`. Record exact candidate and evidence paths. Do not push or dispatch remote
CI until the centralized migration checkpoint.
