# Video Creation Flow Coverage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Exercise every existing video-creation main flow, repair reproduced defects, and merge verified changes to main.

**Architecture:** Use the existing renderer controls and public preload APIs, real saved providers where their declared protocols support the flow, and isolated Electron fixtures for unavailable external capabilities and recovery paths. Keep JSON task artifacts and deterministic media receipts as the evidence; never convert missing capability or unknown effects into success.

**Tech Stack:** pnpm, strict TypeScript, Vitest, Playwright/Electron, saved provider adapters, FFmpeg/ffprobe.

**Spec:** The user's request to cover all video creation main flows, together with `AGENTS.md` and the existing input contracts in `packages/application/src`.

## Global Constraints

- Preserve user source files and generated media; keep one-click creation and selected review policies.
- Keep the existing navigation, layout and interaction paths.
- Renderer cannot access provider secrets or unrestricted filesystem APIs.
- Runtime fixes require a focused RED→GREEN test and direct regressions.
- Report real generation, fixture coverage and external capability gaps separately.
- Merge and push are already authorized; no repeated item-by-item confirmation.

## Review Focus

- A model supporting video output may lack the required first-frame, audio-driving or motion-transfer input roles: refuse before paid preparatory calls.
- A completed foreground acknowledgement must not cancel a durable native continuation or revive a cancelled admission.
- Imported resources must remain attached to their exact task and selected model, including reruns and navigation away/back.
- Batch partial failure/cancellation must preserve completed children and never replay unknown provider submissions.
- A technically decodable file must also meet duration, dimensions, audio and visible-content requirements; final export must close the conversation correctly.

---

### Task 1: Inventory and baseline

**Files:** This plan; coverage evidence under `test-results/video-flow-coverage/`; existing six renderer forms and application contracts.

**Interfaces:** Consumes the current UI/type catalog and prior `bfecb243` evidence; produces a type × workflow coverage matrix with evidence paths.

- [x] Enumerate standard/text, assets, digital-human custom/product, image-to-video, action-transfer, batch, short-drama and series orchestration; record which combinations are exposed by the product.
- [x] Run the four affected input-contract test files before source edits. Expected: all pass, or retain exact baseline failures.
- [x] Inspect the saved non-secret capability catalog. Expected: each required input role is either supported by an exact selection or recorded as unavailable.

### Task 2: Existing UI main flows and recovery

**Files:** `tests/e2e/asset-create.electron.spec.ts`, `digital-human.electron.spec.ts`, `image-to-video.electron.spec.ts`, `action-transfer.electron.spec.ts`, `batch-create.electron.spec.ts`, plus the relevant renderer/service regression for any reproduced defect.

**Interfaces:** Consumes the built desktop and isolated fixture profiles; produces reproducible UI, import, completion, cancellation and recovery evidence.

- [x] Build the desktop and verify emitted JavaScript. Expected: build exits zero and all emitted files parse.
- [x] Run the five named Electron specs serially, retaining diagnostics and screenshots. Expected: product behavior asserted by each spec passes; fixture runs remain marked offline/zero provider calls.
- [x] For each failure, trace the boundary, add the smallest failing behavior test, fix only the proven cause and rerun that check plus its direct regression set. Record evidence and decisions in the ledger.

### Task 3: Real provider combinations

**Files:** Development-only automation and evidence in `test-results/video-flow-coverage/`; affected production paths only when a defect is reproduced.

**Interfaces:** Consumes public `window.onePix` APIs and existing user-approved media; produces real task IDs, provider receipts and verified final artifacts.

- [x] Use short, labelled validation tasks; preserve all old tasks and do not replay unknown jobs.
- [x] Create an asset-based video from real imported material, an image-to-video result with a saved first-frame model, and a two-item batch with saved text/image-or-video/speech providers.
- [x] Exercise digital-human custom/product and action-transfer with a genuinely compatible saved service when available; otherwise prove the unsupported selection is rejected before paid preparation and record final generation as pending external capability.
- [x] Cover short-drama and series orchestration through their exposed Agent path and direct isolated regressions, using a minimal two-character/one-scene/three-shot or two-episode case rather than unsupported UI combinations.
- [x] For each successful real task, verify artifact digest, complete decode, dimensions/frame rate/duration/audio, sampled content, persisted completion, reopening, playback and native fullscreen. Expected: all assertions pass with linked evidence.

### Task 4: Review and integration

**Files:** Final coverage report in `docs/quality/`; all changed runtime and tests.

**Interfaces:** Consumes the matrix and final direct regressions; produces a reviewable patch and a verified main/remote commit.

- [x] Rerun the affected checks after the last source edit and strict TypeScript. Expected: no failures in the affected scope.
- [x] Obtain one independent whole-branch code review and resolve important findings with RED→GREEN verification.
- [x] Publish the coverage matrix with explicit real/offline/pending status, executed and omitted checks and reasons.
- Integration choice: commit, fetch latest main, merge safely and push, then verify the remote SHA. Completion is recorded by Git and the final response. No packaging or reinstall is required by this follow-up request.
