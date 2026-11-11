# Series planning output diagnostics implementation plan

> **For agentic workers:** Use superpowers:executing-plans and test-driven-development. Root owns review, typecheck, builds, integration and real onePix production.

**Goal:** Explain completed planning-output failures with finite metadata and stop identical retries after proven truncation.

**Architecture:** One strict versioned model-port diagnostic travels through existing provider failures, successful JSON results, the SDK bridge and public planning diagnostics. Provider decoding derives observations; planning preserves them without changing admission or budgets. Existing status text displays a short reason.

**Tech Stack:** TypeScript, Zod, Vitest, existing provider codecs and React status surfaces.

**Spec:** `docs/superpowers/specs/2026-11-10-series-planning-output-diagnostics-design.md` (now explicitly approved by the user).

## Global constraints

- No raw responses, prompts, photos, credentials, paths, headers or upstream free-form metadata.
- Preserve strict JSON/schema validation, unknown-call protection, cancellation, request identity and cumulative budgets.
- No output allowance, timeout, provider selection, task hierarchy or staged-planning changes.
- The live app uses its existing compiled runtime. No build, restart, provider calls or user-data writes during source implementation.

## Review focus

- Unknown completion values remain `unknown`; token counts never prove truncation.
- Invalid reported counts cannot hide explicit length/refusal evidence.
- Diagnostics contain actual wire/content UTF-8 byte counts only when available.
- Per-request bridge state is cleared and consumed; network/cancel failures cannot inherit earlier response metadata.
- The current task planning-failure notice shows the classified reason without changing layout or requiring another approval.

## Interface

`textGenerationOutputDiagnosticV1Schema` is a strict model-port object: version 1; finite `boundary`, `classification` and `completion_reason`; requested output allowance 1–32768; optional actual response/content byte counts and validated reported token counts. No string-valued extension bag. The same optional `output_diagnostic` schema is used by ProviderFailure, TextGenerationResult and AgentPublicDiagnostic.

Boundaries: response, content, json, schema. Classifications: complete, truncated, refused, empty, invalid_json, schema_rejected, invalid_response, unknown. Completion reasons: stop, length, content_filter, tool_calls, function_call, completed, max_output_tokens, refusal, unknown. Counts are bounded nonnegative integers; malformed reported counts are omitted.

### Task 1: Contracts and finite metadata

- [x] RED: model-port/public contract tests reject unknown enums, oversized/negative/fractional counts and arbitrary text/keys while accepting a cloned finite diagnostic.
- [x] Implement the narrow schema/export and optional fields in model ports and planning-failure contracts.
- [x] GREEN: run the new schema tests and direct public-diagnostic regressions.

### Task 2: Provider response observations

- [x] RED: TokenPlan chat, shared LLM chat and TokenPlan Responses tests cover length, refusal, empty content, malformed assistant JSON, malformed outer response and valid JSON; include bad token counts and hostile metadata.
- [x] Add a shared private diagnostic helper; preserve observations through actual decoder exception wrapping and ProviderOperationError creation. Attach finite observations to successful JSON results for later schema rejection.
- [x] GREEN: direct decoder/adapter regressions only; no network calls.

### Task 3: Bridge and planning failure propagation

- [x] RED: prove truncated decode performs one SDK attempt, ordinary malformed JSON retains its bounded repair behavior, schema rejection retains the current response observation, and later network/cancel failures cannot reuse stale metadata.
- [x] Add per-plan bridge capture/consume, public diagnostic copying, actual boundary classification and finite trace metadata. Stop retrying proven output-limit termination without changing any allowance.
- [x] GREEN: bridge, planning adapter and relevant contract tests.

### Task 4: Existing status text and final validation

- [x] RED: current task status distinguishes incomplete, refused, empty and invalid response; existing generic status remains the fallback when there is no bounded output diagnostic.
- [x] Update existing reason mappings/localized text and the current planning-failure notice only.
- [x] GREEN: direct provider (170), bridge/planning/contracts (118) and renderer (104) tests passed.
- [ ] Root runs typecheck/build and independent review. Full E2E, release and packaging gates are outside this change.
- [ ] Root resumes real onePix work and records the bounded real outcome; code checks do not establish film completion.
