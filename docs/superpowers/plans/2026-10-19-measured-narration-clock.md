# Measured Narration Clock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Complete unassigned Standard narration without truncation, and finish the original paid manual task using its existing media.

**Architecture:** Keep the sealed plan as the immutable authorization source and bind a separate measured final timing proof to the resulting local composition. Use exact source evidence and finite clips. Restore a completed provider stage through an independent local-only owner recovery path.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod, Vitest, native artifact stores and the existing deterministic media kernel.

**Spec:** [Measured narration clock](../specs/2026-10-19-measured-narration-clock.md)

## Global Constraints

- Preserve user source files and generated media.
- Keep one-click creation free of mandatory plan or stage review.
- Interactive creation follows its selected stage review policy.
- JSON task artifacts remain the first-release source of truth.
- Follow test-first development for runtime behavior.
- After the final code change, run `pnpm verify:task` once.

## Review Focus

- Explicit, reviewed or protected timing must not silently change.
- Fractional fps and sample counts must preserve the final audio sample.
- Repeated video segments must fit their exact original source ranges and capacity limits.
- Changed work, intent, source bytes or proof must prevent local recovery before effects.
- A crash between reopening an operation and resuming its worker must require the same fresh proof again.

---

### Task 1: Pure final timing contract and Standard authoring

**Files:** Create `packages/application/src/creation/final-production-timing.ts`; modify the narrow application exports, `packages/pipelines/src/full-pipeline-composition.ts`, `standard/contracts.ts`, `standard/authored-work.ts`, `standard/steps/post-production.ts`, `authored-work-builder.ts`, `final-production-work.ts`; add focused application and pipeline tests.

**Interfaces:** Export the versioned `FinalProductionTimingV1` Zod contract and pure derivation helpers. Add `FullPipelineCompositionPort.resolveFinalTiming?(request: {task_id: string; pipeline_id: "standard"; context: JsonObject}, signal: AbortSignal): Promise<FinalProductionTimingV1 | undefined>`. Persist the returned proof as optional Standard context `final_timing`; resolve it before building final work. Coordinate the exact pure helper signatures with Task 2 before changing consumers.

- [x] Write failing tests for 8.544 seconds of measured speech, a five second visual, 30 fps, 257 output frames and finite source-valid repeated clips; also test exact boundaries, rational fps and multiple shots.
- [x] Run only those focused tests and retain their intended failures.
- [x] Implement the closed proof schema, exact arithmetic, constrained authoring derivation and optional local measurement handoff. Keep the original sealed plan unchanged.
- [x] Test explicit clocks, reviewed changes, approved plans, locks, source audio, changed proof and capacity rejection; run the direct authoring regressions.

### Task 2: Native timing evidence and local production recovery

**Files:** Create focused helpers under `packages/node-engine/src/internal/utility/composition/` and `task-session/`; modify `composition/full-pipeline-port.ts`, `assembly.ts`, `creation/operation-service.ts` and direct host/application tests. Preserve the existing accepted-video recovery and cache-publication changes.

**Interfaces:** Implement Task 1's measurement hook using native exact probes and an owned timing receipt. Add `DesktopCreationEntryDependencies.localProductionRecovery?: {resumeOwner(admission: CreationAdmissionV1, signal: AbortSignal): Promise<void>}` and `CreationOperationService.beginCompletedProviderRecovery({task_session_id, operation_id}, verify)` with a trusted host proof callback. Revalidate already-running crash transitions without an extra CAS. Activate a task-scoped local-production fence before kernel resume; accounting rejects every provider invocation before reservation or dispatch.

- [x] Write failing proof tests for changed checkpoint, plan, work, intent, bytes, incomplete calls, cancellation and crash re-entry; add an all-succeeded original task case.
- [x] Run the focused failures before implementation.
- [x] Measure and verify exact original sources, compute the timing derivation using Task 1, and bind its receipt and final document digest to the final composition owner. Verify the context overlay rather than ignoring checkpoint mismatches.
- [x] Implement local-only recovery with the full original authorization, phase and budget checks; retain prior events, receipt, calls and costs.
- [x] Run focused host, accounting, operation, source and publication regressions, including receipt replay, stale/clone and byte-change rejection.

### Task 3: Entry integration and real retained-media verification

**Files:** Modify `packages/node-engine/src/internal/utility/task-session/creation-entry.ts` and entry tests; retain ignored diagnostic evidence under `test-results/creation-failures-20261019/`.

**Interfaces:** Choose `localProductionRecovery.resumeOwner` for a stopped original task whose provider calls are all succeeded with result refs; keep `providerRecovery.resumeOwner` for an accepted unknown video. Re-read the original operation and run after either proof, then resume the same kernel task.

- [x] Write and run failing entry order tests for failed and crash-transition local owners, cancelled/wrong-owner refusal and proof failure before resume.
- [x] Implement the port selection without a new task, operation or provider dispatch.
- [x] Preserve original stopped-run recovery with empty or text-only provider calls; restrict the new authority to accepted unknown videos or eligible completed manual media. Cover original terminal rejection and stale receipt reconciliation.
- [x] Resume the retained manual task through the public production entry with all network requests denied. Verify the final MP4, complete audio, source ranges, ledger and absence of new reservations.
**Final validation and integration:** Review the final diff, freeze source hashes, run `pnpm verify:task`, and report actual executed and omitted checks. Keep failed diagnostic reports and original media. Commit to main and push the remote as explicitly requested; record the actual result in the ignored verification report.

### Task 4: One finite local composition repair

**Files:** Add a narrow application local repair contract and guarded persistence store; add Node original repair authority/derivation and typed publication selection in `composition/full-pipeline-port.ts`; connect only the existing explicit `localProductionRecovery.resumeOwner` after its provider fence; add focused store/host/publication tests. Preserve Task 1 media-clock changes and root entry routing.

- [x] RED: expired original dispatched/no-capture attempt cannot be reused; one separate native child can be claimed exactly once, with immutable original journal and bounded new paths/budget.
- [x] Implement guarded single-child authority keyed by original final owner; require manual/direct timing family, stopped drained original owner, elapsed original deadline, fresh current work/intent/source/native proof and active zero-provider fence.
- [x] Reuse original scene/source/work receipts and common native execution/capture/readonly publication verification; do not run style reconcile or publish fake results.
- [x] Test concurrent/repeated claims, changed parent binding/attempt/intent/work/sources/caps, cancellation, missing ownership/fence, unelapsed deadline, child failure and chain refusal. Keep pending lookup free of authority creation.
- [x] Verify typed child publication through compose/finalize/completed-work/quality readers, including checkpoint cleanup and later phase replacement.
- [x] Freeze and hand off focused RED/GREEN evidence for one scoped review before root's public zero-network real-media execution. Root performs final task verification; no commits or provider calls in this task.
- [x] Real lease integration: reproduce actual journal cancellation read under the later repair lease, split full proof before/after native guarded claim, and preserve one unexecuted claim if the post-check refuses.
- [x] Bound authority cost: TDD a private per-host/runtime source-measurement cache, accepting only successful native evidence for freshly verified exact bytes/records. Prove repeated callbacks avoid probes while fresh proof/byte failures, cancellation, reference mutation, foreign host/runtime and bounded eviction remain safe. Keep the original 30-second thumbnail cap.

### Task 5: Preserve exact identities for repeated speech bytes

The final integration gate exposed an Asset Create failure after two identical narration calls produced the same content-addressed record. Keep the original failed Electron profile and report. Do not restore a generic pre-bound artifact fallback.

- [x] RED: real speech writes with identical bytes must have distinct IDs and native records; invalid generated IDs must fail before publication.
- [x] Publish each real speech write under its validated opaque ID; retain the byte digest, media caps, task ownership and cancellation checks.
- [x] RED: overlapping identical writes and fresh-host replay of their separate original calls must preserve exact identities without additional provider dispatches. Bind canonical occupancy before filtering SHA, and reject wrong or conflicting canonical records.
- [x] Retain fresh-only dispatch verification and single-use saved result proof. Cover old-ref/no-write, corrupt bytes and unbound ambiguous record refusals.
- [x] RED: real ComfyUI and RunningHub materializers must bind raw output records before repeated same-byte workflow speech finalization. Verify exact native path, full record, task/kind/SHA/size, bytes and cancellation; an invalid bound source never falls back.
- [x] Pass focused direct regressions, strict TypeScript checks and independent incremental review. Root reruns the original Asset Create Electron case after rebuilding, then performs final task verification and authorized main integration.

The same integration run reached the final Quick Create crash-recovery assertion after three successful runs and one intentional cancellation, but its four-minute case budget cut the existing 75-second assertion off after 24 seconds. Independent review confirmed the total-budget failure. Allow six minutes for the four sequential creations and their recovery, layout and audit checks, matching Asset Create's outer budget; retain every per-step timeout, assertion and production execution cap. Rerun both original Electron cases against the rebuilt application before the final task gate.

### Task 6: Preserve exact document runtime rejection evidence

The next full gate rejected a fresh PDF extraction with `document_runtime_digest_mismatch`. Its retained runtime's 205 files matched the manifest on immediate independent inspection and ten executions of the original verifier. The specific failed file and its observed digest were not retained, so the cause remains unresolved. Preserve the original failing native fixture and report.

- [x] RED: same-length changed bytes and an incorrect declared length must retain their exact expected/observed lengths and digests while refusing extraction before worker launch.
- [x] Add only a closed runtime-relative asset name and length/SHA values to the existing error cause; keep every refusal, deadline, file identity check and capacity unchanged. Preserve that cause in the existing mixed-source test journal. Do not retry or accept a failed verification.
- [x] Pass the complete 19-test document runtime regression and independent scope review.
- [x] Rerun the original mixed-source creator flow and strict TypeScript checks.

Final validation freezes the resulting source hashes and runs the complete task verifier before the authorized main commit and push. Keep the original intermittent failures and their unresolved causes explicit in the local verification record.

### Task 7: Synchronize Digital Human initialization in its existing Electron test

The next full gate passed its first ten checks and 49 Electron cases, but the Digital Human case checked the second version before its pipeline had initialized. Its ten-second version assertion ended 152 ms before the original `pipeline.started` event. Both runs subsequently completed; the retained metadata contains both original run IDs. Command acceptance does not promise kernel initialization.

- [x] Preserve the failing profile and compare the actual submission, initialization and publication chronology with the prior passing run. Independently review the public command and version projection contracts.
- [x] Add the two missing `waitForInitializedTask` calls for the second and third creations, matching the same case's other submissions and the existing Asset, Quick and Motion cases. Keep the original version, completion, playback, call-count, cancellation and recovery assertions and every existing timeout unchanged.
- [x] Pass incremental specification and code review, then rerun the complete original Digital Human Electron case: one passed in 2.3 minutes.

Freeze the final source after this test synchronization and perform the complete task verification before the authorized main commit and remote push. Retain the preceding failed report rather than replacing its result.

### Task 8: Preserve an edit before resource-editor hydration

The following full unit run passed 12,755 tests but exposed an intermittent knowledge-editor failure: saving after clearing and typing submitted the original description followed by the replacement. A fixed-record regression reproduced the same loss for both knowledge and memory. An edit received between commit and passive hydration marks the current draft dirty, while the original hydration effect still captures `dirty=false` and restores the initial value.

- [x] RED: deliver a real change event after the field commits and before passive hydration; first verify the editor accepted the change, then require the empty draft to remain empty and save only the replacement. Both knowledge and memory fail with the old guard; the final harness has no React act warnings.
- [x] Read a synchronous draft marker before hydration. Set it before each existing edit update and clear it alongside the existing state reset after a successful save or explicit use of current values. Preserve conflicts, revision checks, permissions, layout and every timeout.
- [x] Verify successful saves and explicit draft replacement allow subsequent resource refreshes. Pass all four new regressions and the original knowledge, memory and actual settings-page regressions: 14 tests passed, with strict TypeScript checks and incremental independent review.

Keep both failed full reports and their diagnostic evidence. Freeze this final source and run the complete task verifier before the authorized main commit and remote push.
