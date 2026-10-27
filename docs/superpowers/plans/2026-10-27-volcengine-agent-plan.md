# Volcengine Agent Plan Implementation Plan

> Use the writing-plans, test-driven-development, and dispatching-parallel-agents skills. User approved the design and instructed implementation after rechecking; execute without another approval pause.

**Goal:** One independent Agent Plan supplier with text, image and video capabilities using only its dedicated endpoint.
**Architecture:** Versioned built-in catalog and combined registration. Reuse existing LLM and deterministic media adapters with separately validated Agent Plan contracts.
**Tech Stack:** pnpm, strict TypeScript, Zod, Vitest.
**Spec:** ../specs/2026-10-27-volcengine-agent-plan-design.md

## Global Constraints

- 用户最新补充：以官方当前最高档 Max 为接入目标。完整保留本次三类模型，不引入虚构的套餐请求参数或固定 Max 并发/配额；用户尚未购买，保持待 Key 联调状态。

- Work in current isolated checkout; preserve all user data and legacy sources.
- Provider/adapter/template ID `volcengine-agent-plan`, adapter version `1.0.0`, catalog model version `2026-10-27`.
- Fixed origin `https://ark.cn-beijing.volces.com`, base path `/api/plan/v3`, independent Bearer credential.
- Reuse operations `ark-image` / `ark-video`, output policies `base64-only` or `ark-managed`; protocol IDs `ark-agent-plan-image-v3-sync` and `ark-agent-plan-video-v3-async` distinguish recovery authority.
- No live billable media calls. No arbitrary external media URL inputs or legacy runtime changes.
- Current local resource resolver cannot provide public reference video URLs. Reject video references explicitly rather than encode unsupported video data URLs; do not advertise editing/extension support.
- Run affected unit/direct regressions and typecheck; no full E2E, packaging, release evidence gates.

## Review Focus

- Wrong Key route / same-origin ordinary API fallback: dedicated target and credential-purpose assertions.
- Mixed model catalogs: registration allows each factory only its exact selected model and rejects spoofed profile/protocol.
- Model-specific media constraints: exact duration/resolution/reference/audio-only rules and source budget tests.
- Recovery and cancellation: original task identity, dedicated path and response model must match.
- Disabled or text-only supplier: no media execution requirement; settings retain all categories without duplicated profiles.

### Task 1: Catalog, text, combined registration (primary agent)

Files: create `packages/provider-adapters/src/ark-agent-plan/catalog.ts`, `registration.ts`, `index.ts`; update catalog/exports, LLM binding authority and utility composition/host; tests `ark-agent-plan-catalog.test.ts`, utility composition and existing provider settings regressions.

Interfaces: export `arkAgentPlanTemplate()`, `arkAgentPlanModels()`, `createArkAgentPlanBindings(profile)`, `createArkAgentPlanRegistration(profile, bindings, dependencies)`; consumes `agentPlanImageParameterValidator` and `agentPlanVideoParameterValidator(modelId)` from Tasks 2/3. Text via a pinned OpenAI compatible binding at dedicated base path; do not add combined profile to the generic text-only utility branch. Reuse existing LLM registration with complete profile authority and factory capability validation.

- [x] Write catalog/endpoint/credential identity tests and observe failures.
- [x] Implement catalog and pinned text binding, preserving actual capability evidence.
- [x] Add combined media registration and utility host composition; test disabled/text-only and all-capability selections.
- [x] Add existing-surface help copy, capability/probe handling and Agent harness binding where the current implementation supports named text models.
- [x] Run catalog, text binding, profile and utility direct regressions after final changes.

### Task 2: Agent Plan image adapter (isolated worker)

Files owned: `packages/provider-adapters/src/volcengine-ark/image-adapter.ts`, new `ark-agent-plan/image-contracts.ts`, new `test/ark-agent-plan-image.test.ts`. Do not edit shared schemas, catalog, index or registration.

Interfaces: export `agentPlanImageParameterValidator` from `image-contracts.ts`; existing `SeedreamImageAdapter` accepts validated plan model/profile/binding with protocol `ark-agent-plan-image-v3-sync`. Models: `doubao-seedream-5-0-pro`, `doubao-seedream-5.0-flash`, version `2026-10-27`. image input roles `[reference_image]`. Keep ordinary Ark behavior unchanged. Image results use existing verified materializer; prefer b64_json only if official docs confirm support, otherwise ark-managed URL output and same safe materializer. Final policy must be reported to primary agent.

- [x] Read official image API and old adapter/tests; write dedicated request, references, illegal parameter, response/identity tests; observe failure.
- [x] Implement narrow plan contract branch, exact dedicated target, pinned model and no legacy parameters; source size/MIME/task and cancellation guards retained.
- [x] Run new image tests and existing Seedream direct regressions; report final interface and policy.

### Task 3: Agent Plan video adapter (isolated worker)

Files owned: `packages/provider-adapters/src/volcengine-ark/video-adapter.ts`, new `ark-agent-plan/video-contracts.ts`, new `test/ark-agent-plan-video.test.ts`. Do not edit shared schemas, model-ports, catalog or registration.

Interfaces: export `agentPlanVideoParameterValidator(modelId: string)`; existing `SeedanceVideoAdapter` accepts plan identity and protocol `ark-agent-plan-video-v3-async`, operation `ark-video`, policy `ark-managed`. Model IDs per approved spec, version `2026-10-27`. Advertised roles `[first_frame,last_frame,reference_image,reference_audio]`; no local reference_video. Validator carries duration/resolution/generate_audio/ratio/return_last_frame/watermark/web_search, no frames/seed/draft. Exactly one duration selected by current request defaults, -1 or 4–30/15; 2.5 frame ratio adaptive. Model-specific counts (30/10 or 9/3), no audio-only 2.0 or illegal frame/ref mixes.

- [x] Write dedicated path/body/param/reference/poll/cancel/recovery identity tests; observe failure.
- [x] Implement validated plan branch over common async machinery; retain old adapter behavior and bounded source preparation.
- [x] Run new video and existing Seedance direct regressions; report coverage and limits.

### Task 4: Shared bounds, integration and final review (primary agent)

Files: `packages/model-ports/src/generation/video.ts` and direct callers with hard cap; model-port tests, provider template snapshot local addition, desktop provider settings tests.

- [x] Write >16 valid references test and >50 rejection test, observe failure, implement 50 container bound while preserving singular/resource task restrictions.
- [x] Integrate Tasks 1–3 and test media composition, LLM regular+stream/Agent text authority, model capability UI and secure routing.
- [x] Run all affected regressions and root typecheck after final code; inspect full diff and dispatch fresh whole-change reviewer.
- [x] Fix any material findings with focused red/green tests; record executed/omitted checks and unsupported hosted video references.

## Execution record

- User approved implementation and asked for another scheme check. Existing detached managed worktree reused; no branch or data reset.
- Independent image/video files allow parallel workers under dispatching-parallel-agents; catalog/composition and shared contracts stay with primary agent.
- Implementation remains uncommitted and reviewable in the worktree; no external side effects requested.

## Completion

2026-10-27: Tasks 1–4 complete. Final affected verification: 19 files, 477 tests passed; root TypeScript check and git diff --check passed. Independent review has no unresolved material issue. App accepted-video recovery was extended under red/green tests with exact Plan protocol and local-only cancellation. See ../reports/2026-10-27-volcengine-agent-plan.md for scope and omitted checks.
