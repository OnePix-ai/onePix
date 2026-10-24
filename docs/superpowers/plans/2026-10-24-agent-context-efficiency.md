# Agent Context Efficiency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for the coordinator and superpowers:test-driven-development for independent component workers. Steps use checkbox syntax.

**Goal:** Reliable long-running creation with bounded context, progressive resource/tool loading and explicit portable reasoning intent.

**Architecture:** Extend the existing deterministic kernel-facing runner and native resource host. The model bridge measures the actual outgoing prompt; versioned journal checkpoints retain source provenance and never carry execution authority. Independent resource/reasoning components are implemented concurrently with disjoint ownership.

**Tech Stack:** pnpm, strict TypeScript, Zod, Vitest, existing provider ports and JSON journals.

**Spec:** docs/superpowers/specs/2026-10-24-agent-context-efficiency-design.md

## Global Constraints

- Preserve onePix naming, layout, one-click creation and the approve-once planning path.
- Never bypass deterministic pipeline admission or promote summaries/resource prose to authority.
- Preserve original user files, media and full journal history.
- Use test-first runtime changes and affected regressions; no full release gates by default.
- No actual provider calls or new external embedding destinations without explicit execution authorization.

## Review Focus

- Unknown compaction reservations after restart must never be submitted again.
- User correction/cancellation or owner changes during summarization must invalidate its adoption.
- Deferred tool schemas must not widen scope or weaken original runtime validation.
- Explicit-null resource suppression and cross-project exclusions must survive ranking, caching and reads.
- Provider protocol/thinking changes must invalidate exactly the affected JSON capability proof.

### Task 1: Complete prompt token budgeting

**Files:** packages/agent-contracts/src/context-budget.ts (new); packages/agent-runtime/src/model-bridge.ts; packages/agent-runtime/src/creation-adapter.ts; corresponding contracts/runtime tests.
**Interfaces:** Produces versioned ContextBudget/ContextMeasurement schemas and pure estimate/measurement functions; ModelBridgeConfig gains context_window_tokens?:number and reasoning?:TextGenerationRequest['reasoning']; CreationDecisionPort gains optional measureContext. Context measurements include full envelope bytes and input token estimate.
- [x] Write focused failing tests for full-envelope budget, multilingual estimates, output/safety reserve and 70/80% bands.
- [x] Run focused Vitest; expect new behavior failures.
- [x] Implement pure measurement, preserve byte safety, and expose real adapter measurement.
- [x] Run affected model-bridge/creation adapter/context contract tests; expect pass.
- Integrate the component and its evidence atomically in the final feature commit.

### Task 2: Durable compaction and progressive tools

**Files:** packages/agent-contracts/src/creation-context.ts (new), creation.ts, creation-journal.ts, creation-port.ts; packages/agent-execution/src/creation-runner.ts and focused context helpers; packages/agent-runtime/src/creation-adapter.ts; native creation-runner-factory.ts; new context/tool tests.
**Interfaces:** Consumes Task1 measurement. Produces source-bound versioned checkpoint and optional summarizeContext port; host-only compaction request/completion/failure journal events count toward model budgets. Exact source event IDs/digests bind coverage; raw history can be paged by an authorized read tool. Runtime commands keep original full schemas.
- [x] Write failing tests for >64 messages, incremental/restart checkpoint reuse, recent corrections retained, unknown summary no-replay, stale/cancelled results rejected, deferred schema discovery and exact validation.
- [x] Run the smallest new test groups; expect behavior failures.
- [x] Add checkpoint state machine, model summary adapter, bounded history projection, tool metadata/description path and native accounting.
- [x] Run creation journal/runner/descriptors/adapter and affected native authority tests; expect pass.
- Integrate the component and its evidence atomically in the final feature commit.

### Task 3: Scoped progressive resource retrieval

**Files:** native creation-resources.ts, resources/planning-guidance.ts and planning-knowledge.ts; packages/retrieval tokenizer/hybrid components; focused tests.
**Interfaces:** Host-only loader options query?:string and max_context_bytes?:number. Root passes task query from current user/document. Exact source pages and citations retain existing contracts. Optional semantic channel consumes EmbeddingPort; production does not fabricate one.
- [x] Add failing relevance, Chinese matching, explicit selection/null, revoked/current scope, collection closure, overlapping content/aggregate budget and hybrid rank tests.
- [x] Confirm RED using focused tests.
- [x] Implement ranking, progressive pages and de-duplication with live source rechecks; report keyword-only when no semantic backend exists.
- [x] Run retrieval and resource-host direct regressions; expect pass.
- Integrate the component and its evidence atomically in the final feature commit.

### Task 4: Portable reasoning intent and exact verification combinations

**Files:** model-ports generation/provider schemas, provider-adapters protocol codecs, provider capability probe/cache/normalization, agent session/global settings, native runtime/model identity, existing model settings UI/i18n and tests.
**Interfaces:** TextGenerationRequest.reasoning?:{schema_version:1,mode:'auto'|'fast'|'deep',effort?:'low'|'high'}; descriptor optional context_window_tokens and declared reasoning capability. Runtime supplies these to Task1 bridge. Model pin includes reasoning intent. Evidence fingerprint includes protocol, JSON and effective thinking controls.
- [x] Add failing unknown/supported/incompatible protocol mapping, cache isolation, settings persistence and UI tests.
- [x] Confirm RED before implementation.
- [x] Implement declarations, mappings, effective diagnostics, auto/deep/fast selection and automatic probe/retry of the exact combination.
- [x] Run affected provider/contract/UI/runtime tests; expect pass.
- Integrate the component and its evidence atomically in the final feature commit.

### Task 5: Integration and independent review

**Interfaces:** Task2 consumes Task1 measurements and Task3 query/budget options; Task4 runtime passes reasoning/window to Task1 bridge and retains exact model identity for Task2 accounting.
- [x] Run all affected regressions, typecheck and desktop build after final code edits.
- [x] Independently review complete branch for the five Review Focus cases; reproduce and fix material findings with RED→GREEN.
- [x] Record executed and omitted checks, semantic-backend configuration requirement and any remaining limitation. Keep branch reviewable; do not package or install.


## Execution record

Implemented in the existing `codex/production-loop` worktree, based on `b1f7357c96d0a7f81f001d6be270b1e7d2d38979`. Contracts cross the four components, so source, tests and this record are integrated atomically rather than leaving intermediate commits with missing exports.

Executed affected verification:

| Check | Result |
| --- | --- |
| Budget/journal/tools/history/view/bridge/creation adapter | Final 8 files, 98 tests passed |
| CreationRunner | Existing full 88 passed; final 12 compaction/correction/authority/window cases passed |
| Native factory compaction accounting and discovery | Final 2 passed |
| Native resource/workspace/research regressions | 31 distinct affected cases passed, including all original 27 failures and the 10 previously fenced variants |
| Retrieval, planning knowledge/budget and citation pointer validation | Final serial 7 files, 82 tests passed |
| Exact reasoning/protocol/probe configuration and UI | 8 files, 109 tests passed; public configuration normalization 3 passed |
| Global/task model settings and provider editor after styling | 4 files, 77 tests passed |
| Final SDK bridge/summary envelope after explicit schema typing | 2 files, 62 tests passed |
| Phase feedback host | 4 passed |
| Strict TypeScript and desktop development build | Final commands exited 0 |
| Whitespace and independent review | `git diff --check` passed; complete-branch and follow-up reviews have no remaining findings |

Counts overlap between focused and full runs and must not be added into one total. All results are development verification, not Candidate/trusted release evidence.

Review fixes cover recent original-user retention despite control notices, exact auto high/low mapping, removing the final managed tool, small-window probe normalization, post-settlement/deferred-authorization document changes, original host revocation, exact historical semantic-operation recovery, and fitting summary batches to the pinned window before any reservation. Unknown requests are not resubmitted. The summary measurer and actual request share their complete instructions/schema/envelope; a regression verifies equal prompt bytes.

The first native-factory run exposed obsolete exact tool/access assertions and positive fixtures without an explicit global management instruction, plus a real historical semantic-operation mismatch. Positive fixtures now supply the actual authorized instruction and host operation identity; production permissions were not relaxed. Original evaluation/model evidence is retained and reuse does not dispatch another judgment.

One resource fixture run failed native storage verification before source loading. The unchanged serial rerun passed all 82 cases. Native binary/manifest replacement can cause a fail-closed interval, but a cause for this particular run was not established; no storage guard was bypassed.

User-requested visual consistency was checked with actual React components and application CSS in an isolated Electron profile, with network access blocked. At 1180px and 720px in light/dark themes, selects remain 38px high with no horizontal overflow. Existing model order is preserved; advanced fields reuse the provider form/fieldset/checkbox classes. No golden images were refreshed.

Omitted by scope: full repository suites, full E2E, performance/stability/release/supply-chain gates, paid provider/video generation, packaging and installation. Production remains keyword-only until an actual embedding backend is explicitly configured. This task does not merge or push main; preserve the worktree and ignored evidence/profiles.


## Follow-up: explicitly authorized real planning diagnosis

On 2026-10-24 the user explicitly approved sending the five-second cartoon-rabbit goal and application planning contract to the saved Aliyun Token Plan `deepseek-v4.1-flash-1017` provider. An isolated Electron home copied only provider configuration/credentials, with no user projects, source files, assets, knowledge or memory. Packaged application schemas and built-in guidance remained available. The plan was never approved and no video generation was dispatched.

The initial real run failed strict execution-request validation after three candidate attempts. A second diagnostic confirmed two consecutive candidates with `execution_request.input.title=""`; the third retained that error and also introduced unrelated invalid shot options. The optional Standard title was validated as nonblank by a custom Zod refinement, while its published JSON schema merely said string. Bounded retry feedback reported only a custom title issue, leaving the actual nonblank requirement undisclosed.

The fix publishes `minLength: 1` and a non-whitespace pattern from the same Standard text/title contract, preserves optional titles and the existing Unicode code-point maximum, and tells the planning adapter to omit an unspecified title. No field default, approval rule, model allowlist, page layout or setting was added. A regression first failed for both generate/fixed modes because the published schema accepted the runtime-invalid blank title; both now reject empty/whitespace values while accepting omitted titles and 200 emoji.

Final verification after the last source edit:

- Standard application contracts, planning adapter and actual desktop planning production bridge: 3 files / 74 tests passed.
- Repository strict TypeScript check, desktop development build and `git diff --check`: exited 0. Existing bundler dynamic/static-import notices remain non-fatal.
- Independent read-only review found no actionable issues; a separate all-code-point comparison found no difference between the former trim-based nonblank rule and the new regex.
- The uninstrumented rebuilt application retried the same isolated, known-failed goal and reached `awaiting_approval` at 2026-10-24 12:23:33 Asia/Shanghai. The accepted bundle specifies one 150-frame video shot at 1280x720 / 30 fps, native video motion, narration disabled, no speech and BGM disabled. Creation readiness is ready with no issues; pipeline run count is zero.
- The copied provider configuration and encrypted credential file were removed and the isolated Electron app closed. The original user configuration was not changed.

The first two real runs did not pass; the success above applies to the final rebuilt request. Full repository/E2E/release suites, real video generation, packaging, installation, merging and pushing were omitted because this follow-up was a scoped planning-only diagnosis. This is development verification, not release evidence, and does not prove the quality of an executed video.
