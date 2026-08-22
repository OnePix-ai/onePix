# Full Test Suite Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:test-driven-development` for each behavior change and `superpowers:verification-before-completion` before any completion claim.

**Goal:** Restore the authoritative `CI=true pnpm test` suite to zero failures without weakening compatibility, release, filesystem, or security gates.

**Architecture:** Preserve schema-v2 production contracts and frozen v1 characterization evidence. Adapt only the quality-runner boundary that translates frozen evidence into current runtime inputs, keep Node-loaded application source compatible with strip-only TypeScript, make project file pagination a verified snapshot instead of repeated full rescans, and update reviewed fixtures only where the authoritative production policy already changed.

**Tech Stack:** pnpm workspaces, strict TypeScript, Vitest, Node.js 24/25 native TypeScript loading, Electron main-process services, Zod-backed task contracts.

**Spec:** The current repository contracts, frozen characterization fixtures, `AGENTS.md`, and the failing non-sandbox `CI=true pnpm test` baseline are authoritative.

## Global Constraints

- Do not update frozen pipeline fixtures or golden outputs merely to make comparisons pass.
- Do not relax exact release, provider, filesystem, or Electron launch assertions.
- Do not increase test timeouts as a substitute for fixing startup, algorithmic, or matcher costs.
- Keep production v2/profile-bound task schemas and their explicit v1 recovery boundaries.
- Use focused RED/GREEN verification after each task, then run typecheck and the complete suite.

---

### Task 1: Restore Node strip-only CLI compatibility and lifecycle evidence

**Files:**

- Modify: `packages/application/src/configuration/render-style-service.ts`
- Modify: `tests/contract/release-hardening-trusted-evidence.test.ts`
- Verify: `packages/agent-planning/test/fixture-runtime.test.ts`
- Verify: `tests/contract/release-hardening-trusted-evidence.test.ts`

**Steps:**

1. Preserve the existing focused RED evidence: the evaluator/release CLIs fail with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`, and lifecycle fixture construction fails with `Lifecycle report phases are invalid`.
2. Replace the `RenderStyleServiceError` constructor parameter property with an explicit readonly field and constructor assignment so normal Node strip-only loading needs no experimental transform flag.
3. Update the trusted-evidence lifecycle fixture to emit `protected_user_data`: `BASELINE` for phase zero, `DESTROYED_TEST_FIXTURE` for cleanup, and `UNCHANGED` otherwise.
4. Run both focused files and confirm the evaluator and all trusted-evidence CLI paths pass.

### Task 2: Isolate persistence child fixtures from package-barrel expansion

**Files:**

- Modify: `packages/persistence/test/fixtures/project-output-intent-worker.ts`
- Modify: `packages/persistence/test/fixtures/owned-delete-cap-worker.ts`
- Verify: `packages/persistence/test/atomic-json-create-only.test.ts`
- Verify: `packages/persistence/test/project-output-intent-store.test.ts`
- Verify: `packages/persistence/test/task-workspace-store.test.ts`

**Steps:**

1. Retain the current single-file RED evidence showing the workers exit before IPC readiness under Node strip-only mode.
2. Import the exact store under test from its relative source module instead of loading the complete `@onepix/persistence` barrel in each fixture process.
3. Run all three persistence files and confirm their crash-boundary, cross-process authority, and final-slot cases complete without watchdog timeout.

### Task 3: Adapt frozen specialized-pipeline evidence to current v2 runtime inputs

**Files:**

- Modify: `scripts/quality/action-transfer-pipeline/run-action-transfer-typescript.mjs`
- Modify: `scripts/quality/asset-pipeline/run-asset-typescript.mjs`
- Modify: `scripts/quality/digital-human-pipeline/run-digital-human-typescript.mjs`
- Modify: `scripts/quality/image-to-video-pipeline/run-image-to-video-typescript.mjs`
- Verify: the four corresponding `tests/contract/*-pipeline-characterization.test.ts` files

**Steps:**

1. Keep the eight current characterization failures as RED evidence.
2. For Action Transfer and Image-to-Video, validate frozen v1 model/provider selections separately, construct v2 runtime input with the fixture capability's exact `profile_id`, and project output/audit selections back to the frozen model/provider shape.
3. For Asset, construct the v2 `analysis_selection`, `text_selection`, and direct speech selection with reviewed fixture profiles while retaining the frozen v1 characterization projection.
4. For Digital Human, construct v2 text, speech, presenter, and video selections from the reviewed fixture services while retaining frozen input/output evidence.
5. Run the four focused contract files and confirm both repeatability and byte-bound golden checks remain strict.

### Task 4: Make project file pagination linear and snapshot-bound

**Files:**

- Modify: `apps/desktop/test/project-file-service.test.ts`
- Modify: `apps/desktop/src/main/project-file-service.ts`

**Steps:**

1. Add a focused failing assertion that a multi-page directory is enumerated exactly once while continuation still validates the bound root/directory identity.
2. Change cursor grants to store the frozen remaining `ScannedEntry` snapshot from the first fully verified scan.
3. Continue pages from the stored snapshot after one directory/root identity check; do not call the full scanner again.
4. Preserve capacity-reservation behavior, cursor one-time use, directory-replacement failure, and preview/reference identity revalidation.
5. Run the project-file service file and confirm the 5,000/5,001 boundary completes within the existing timeout with a single enumeration.

### Task 5: Remove matcher-induced voice catalog timeout

**Files:**

- Modify: `apps/desktop/test/provider-voice-catalog-store.test.ts`

**Steps:**

1. Preserve the current full-suite timeout evidence and the focused measurement showing production rejects duplicate/oversized JSON immediately.
2. Instrument the in-memory atomic adapter with write counts or use object identity to prove invalid bytes were not rewritten.
3. Replace the 1 MiB typed-array deep matcher with the stronger O(1) no-write/no-replacement assertion.
4. Run the focused file and confirm the boundary case remains exact and fast.

### Task 6: Repair production scanning and static Electron launch inspection

**Files:**

- Modify: `scripts/run-provider-verification-tests.runtime.mjs`
- Modify: `tests/support/electron-color-profile-contract.ts`
- Verify: `tests/contract/action-transfer-pipeline-production-scan.test.ts`
- Verify: `tests/contract/electron-color-profile.contract.test.ts`

**Steps:**

1. Keep the clean-checkout `release/` ENOENT and zero detected Playwright launch arrays as RED evidence.
2. Treat only `ENOENT` for an absent gitignored release directory as an empty artifact scan; retain all bounds and exact-file checks when the directory exists.
3. Extend the static launch inspector only for `onePixElectronArgs(_, <static string array>)`, extracting its second argument without accepting arbitrary computed values.
4. Run both focused contracts and confirm the existing launch counts and first-position sRGB flag assertions pass.

### Task 7: Synchronize reviewed policy fixtures with already-merged production policy

**Files:**

- Modify: `scripts/quality/provider-core/toolchain-policy.json`
- Modify: `tests/contract/provider-verification-media-rc.test.ts`
- Modify: `tests/contract/standard-pipeline-audit.test.ts`
- Verify: their three corresponding contract tests

**Steps:**

1. Retain the current exact failures as RED evidence.
2. Update the reviewed desktop workflow digest to the actual audited workflow bytes; do not alter the allowed Actions multiset.
3. Expect schema version 2 for newly persisted empty direct-media binding documents while preserving v1 read/migration compatibility.
4. Include `linux-x64` in the exact protected release target list already produced and attested by the workflow.
5. Run all three focused contracts in a loopback-capable environment.

### Task 8: Verify the complete recovery and review the diff

**Files:**

- Review all files changed above.

**Steps:**

1. Run every focused failure cluster together to detect shared-state or ordering regressions.
2. Run `pnpm typecheck`.
3. Run authoritative non-sandbox `CI=true pnpm test` and require zero failed files and zero failed tests.
4. Inspect `git diff --check`, `git status`, and the full diff for accidental gate weakening or unrelated changes.
5. Request an independent code review, address verified findings, rerun affected tests, then commit the recovery branch.
