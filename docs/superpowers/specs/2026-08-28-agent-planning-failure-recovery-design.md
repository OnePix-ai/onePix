# Agent Planning Failure Recovery And Actionable Errors Design

**Status:** Approved in chat on 2026-08-28

## 1. Summary

onePix Agent planning currently asks the planning model to return a strict
creative plan and a typed Pipeline execution request, but the production model
adapter describes both `plan` and `execution_request.input` as opaque JSON
objects. The downstream validator then requires the exact strict application
schemas. A model can therefore satisfy the model-facing schema and still fail
immediately at validation because it was never given the contract that the
validator enforces.

The failure path also discards safe diagnostic information. Runtime failures
become `provider_error`, and the conversation timeline displays the generic
`Agent planning failed` label for almost every failed session even though the
public session already carries a bounded error code.

This change repairs the planning contract and makes failures actionable without
exposing provider payloads, credentials, endpoints, local paths, stack traces,
or arbitrary exception messages.

## 2. Goals

- Give the planning model the exact portable schema for the selected Pipeline's
  draft execution request and the complete creative-plan structure.
- Convert a schema-valid draft into the existing normalized application input
  through the same deterministic defaulting functions used by direct creation.
- Preserve the existing Plan Validator as the final authority before
  persistence or execution.
- Make initial Agent planning independent of whether a direct-creation form was
  mounted first.
- Preserve a bounded planning stage, safe reason code, and retryability across
  Runtime, Coordinator, Utility IPC, session persistence, and Renderer.
- Show a localized, actionable failure reply in the Agent conversation.
- Cover the real model bridge rather than only fixture candidates or a mocked
  `@openai/agents` module.

## 3. Non-goals

- No automatic retries, Provider switching, or autonomous recovery.
- No raw Provider response, HTTP body, credential, endpoint, filesystem path,
  stack trace, or arbitrary exception text in public contracts or Renderer.
- No new Tools, MCP servers, handoffs, network authority, or Pipeline bypass.
- No changes to the legacy source implementation or compatibility artifacts.
- No redesign of the plan-review UI beyond the failure reply content.
- No release, packaging, full E2E, performance, stability, or supply-chain gate
  for this ordinary development task unless `verify:task` escalates.

## 4. Evidence And Root Cause

The production `OpenAiAgentsPlanningAdapter` currently publishes this shape:

```json
{
  "execution_request": {
    "kind": "standard | asset-based | ...",
    "input": { "type": "object" }
  },
  "plan": { "type": "object" }
}
```

`PlanValidator` subsequently parses the execution request with a strict
discriminated union over all application Pipeline input schemas and parses the
creative plan with `creativePlanSchema`. The selected Skill context exposes
only input/output schema digests, not the schemas themselves.

The default Standard normalized schema is approximately 10 KB before the plan,
registry, retrieval context, and top-level output schema are included. The
Agent bridge permits a 512 KiB UTF-8 prompt, while the shared text-generation
request contract rejects prompts above 20,000 characters. Adding the missing
schema without aligning these bounds would move the failure earlier rather than
repair it.

Existing adapter tests mock `@openai/agents`; connected Renderer tests inject a
fixture runtime. Neither exercises the production Runner-to-model-port prompt.

On the failure path, `AgentPlanningRuntimeError` is private to the Runtime.
`AgentCoordinator` catches every planning exception as an unknown error and
persists `provider_error`. `agentStatusLabel` then ignores every failed-session
code except `execution_model_unavailable` and returns the generic failure label.

## 5. Considered Approaches

### 5.1 Recommended: typed draft plus deterministic normalization

Publish the selected Pipeline's real draft schema to the model, then normalize
the returned draft through the existing application factory before validation.
This keeps provider-selected semantic choices under model control while moving
mechanical defaults, such as the Standard template, speech speed, voice,
concurrency, FPS, and null resource values, back into deterministic code.

This approach is recommended because it fixes the missing contract, reduces
unnecessary model-authored defaults, reuses direct-creation behavior, and keeps
the normalized execution request as the persisted source of truth.

### 5.2 Normalized schema only

Publish the complete normalized Pipeline schema and require the model to author
every defaulted field. This is smaller to implement but remains fragile: it
requires the model to invent or copy mechanical values and exact template
identities that application code already knows how to resolve.

### 5.3 Error-display-only patch

Map existing public error codes to better copy in the Renderer. This improves
diagnostics but leaves every real planning attempt exposed to the original
schema mismatch, so it does not satisfy the original bug report.

## 6. Architecture

### 6.1 Portable planning schema catalog

At desktop composition time, build a read-only catalog keyed by the existing
Pipeline IDs:

- `standard` -> `standardDraftInputSchema`
- `asset-based` -> `assetBasedDraftInputSchema`
- `digital-human` -> `digitalHumanDraftInputSchema`
- `image-to-video` -> `imageToVideoDraftInputSchema`
- `action-transfer` -> `actionTransferDraftInputSchema`
- `audio-transcription` -> the existing typed transcription input schema
- `batch` -> the existing desktop batch-create input schema

The catalog crosses into `@onepix/agent-runtime` only as bounded portable JSON
Schema. Agent Runtime must not import `@onepix/application` or desktop code.

The existing Zod-to-portable-schema converter will preserve `oneOf`, `anyOf`,
object properties, required fields, bounds, enums, constants, and array item
schemas recursively. It must not merge discriminated-union branches. Zod
transforms remain unrepresentable and project to an unconstrained leaf only
where the model is expected to copy trusted JSON verbatim.

For each call, the adapter selects exactly one schema from the trusted request's
Pipeline identity. The output schema constrains `execution_request.kind` to
that Pipeline and places the selected draft schema at
`execution_request.input`. The adapter also includes the portable form of
`creativePlanSchema`; `plan` is no longer an opaque object.

Unknown Pipeline identities fail before a Provider request with a typed,
non-retryable planning-input error.

### 6.2 Deterministic draft normalization

Add a planning-layer normalization port between model proposal and
`PlanValidator`. Its input is the untrusted candidate plus the prepared request
and context. Its output is a candidate containing a normalized execution
request.

The desktop implementation dispatches by the already selected Pipeline:

- Standard and Asset-based inputs use the existing application factories and
  the same authoritative default-template catalog as direct creation.
- Digital Human, Image-to-video, and Action Transfer inputs use their existing
  application factories.
- Audio transcription and Batch inputs use their existing strict parsers and
  deterministic constructors.

The normalizer may fill only application-defined mechanical defaults. It may
not alter the goal, selected Skill, plan steps, budget, constraints, target
artifacts, citations, or Provider capability selections. Model-selected
capabilities still must exactly match the resolved model policy and registry
snapshot in `PlanValidator`.

If `task_creation_defaults` is present, compatible values are preferences as
already documented. If it is absent because the user opened Agent first, the
normalizer obtains defaults from application factories and trusted catalogs;
planning no longer depends on a hidden direct form having mounted.

Only the normalized execution request enters the plan bundle, session store,
approval review, or execution start port. The raw draft and raw model response
are not persisted.

### 6.3 Prompt budget alignment

The shared text-generation request bound will be raised to the Agent bridge's
existing 512 KiB upper bound, while the Agent bridge continues to enforce the
stricter UTF-8 byte measurement before any Provider call. This is a local
safety ceiling, not a promise that every model accepts the full size.

The prompt contains only the selected Pipeline schema, not all seven schemas.
Registry and retrieval truncation rules remain deterministic. Schema, trusted
request, registry snapshot, and local context stay in explicitly delimited
sections. If the final encoded prompt still exceeds the bound, the request
fails locally with the safe reason `prompt_too_large` and no network call.

### 6.4 Typed safe planning failures

Define a shared typed planning failure contract that both Agent Runtime and
Agent Planning can consume without reversing package dependencies. Abort stays
an `AbortError`; all other expected planning failures carry bounded data only.

Each new persisted public Agent error may include this additive diagnostic:

```ts
interface AgentPublicDiagnosticV1 {
  readonly schema_version: 1;
  readonly stage:
    | "context_assembly"
    | "model_planning"
    | "plan_validation"
    | "task_start"
    | "session_recovery";
  readonly reason:
    | "agent_unavailable"
    | "execution_model_unavailable"
    | "invalid_planning_input"
    | "model_output_invalid_json"
    | "model_output_schema_mismatch"
    | "prompt_too_large"
    | "provider_request_failed"
    | "stale_context"
    | "unexpected_internal_failure";
}
```

`AgentPublicError` retains its existing `code`, `retryable`, and optional
`capability`. The optional versioned diagnostic is additive so existing stored
sessions still parse. Every newly created failed session includes the
diagnostic. Legacy sessions fall back to their existing public code.

Internal exceptions are mapped at the boundary where their meaning is known:

| Boundary | Public code | Stage | Safe reason | Retryable |
| --- | --- | --- | --- | --- |
| Preparer rejects request or Pipeline | `invalid_request` | `context_assembly` | `invalid_planning_input` | no |
| Planning Provider is unavailable | `unavailable` | `model_planning` | `agent_unavailable` | yes |
| Encoded prompt exceeds bound | `invalid_request` | `model_planning` | `prompt_too_large` | no |
| Provider/transport request fails | `provider_error` | `model_planning` | `provider_request_failed` | yes |
| Provider returns malformed JSON | `invalid_model_output` | `model_planning` | `model_output_invalid_json` | yes |
| Candidate or normalized draft fails schema validation | `invalid_model_output` | `plan_validation` | `model_output_schema_mismatch` | yes |
| Required execution capability is absent | `execution_model_unavailable` | `plan_validation` | `execution_model_unavailable` | no |
| Revalidation detects changed context | `stale_context` | `session_recovery` | `stale_context` | no |
| Unexpected local exception | `internal_error` | boundary-specific | `unexpected_internal_failure` | yes |

No public diagnostic accepts free text. Provider errors and exception messages
remain available only to existing redacted diagnostics/trace facilities.

### 6.5 Conversation failure reply

The conversation timeline uses the persisted session error as the single source
of truth. A failed Agent reply contains:

1. localized stage and reason;
2. one safe recommended action chosen from the reason and retryability;
3. the stable safe reason in parentheses.

Examples:

```text
Model planning failed: the planning model returned data that does not match the
onePix plan format. Retry or choose another planning model.
(model_output_schema_mismatch)
```

```text
模型规划失败：无法调用规划模型。请检查网络、Agent 模型配置和服务商状态后重试。
（provider_request_failed）
```

The visible reply uses semantic markup with `role="alert"`. Existing loading,
approval, cancellation, and successful-plan presentation remain unchanged.
English and Simplified Chinese catalogs stay exactly paired.

Utility command failures that occur before a session exists continue to use
the controller's bounded error code and the same presentation helper. They do
not synthesize arbitrary details.

## 7. Data Flow

```text
Renderer goal + optional task preferences
  -> strict Preload/Main/Utility IPC
  -> Preparer selects Pipeline, Skill, model policy, registry and context
  -> Runtime selects one portable Pipeline draft schema
  -> model returns candidate + draft execution request
  -> deterministic normalizer creates normalized application input
  -> PlanValidator revalidates candidate, registries, policy and budgets
  -> persisted awaiting-approval bundle
  -> existing approval and Pipeline start path
```

Failure flow:

```text
failure at known boundary
  -> typed internal planning failure
  -> Coordinator maps to bounded AgentPublicError + diagnostic
  -> session persists and crosses existing IPC projection
  -> Renderer maps diagnostic to localized reason + action + safe code
```

## 8. Compatibility And Security

- Session schemas accept legacy public errors without a diagnostic.
- New failed sessions always include a version-1 diagnostic.
- Awaiting-approval bundle schema and normalized execution-request source of
  truth remain unchanged.
- Prompt/model/registry/context digests continue to bind the approved bundle.
- The legacy runtime remains read-only and is never bundled or invoked.
- Renderer receives no raw model output, Provider payload, endpoint, secret,
  local path, stack trace, or unrestricted IPC capability.
- Agent planning still has no executable Tools, handoffs, sessions, MCP,
  storage, or external authority.

## 9. Testing Strategy

Development follows red-green-refactor with the smallest focused tests first.

### 9.1 Contract tests

- Accept a new public diagnostic with every defined stage/reason pair.
- Continue parsing a legacy error without a diagnostic.
- Reject unknown stages, unknown reasons, free-text diagnostic fields, and
  inconsistent execution-model capability data.

### 9.2 Portable schema and Runtime tests

- Prove discriminated-union branches remain separate and required fields are
  preserved.
- Prove only the requested Pipeline schema is included.
- Exercise the real `Runner` and onePix model bridge with a fake
  `TextGenerationPort`, without mocking `@openai/agents`.
- Assert the Provider-facing prompt contains the selected draft and complete
  plan schema, and that a schema-valid Standard draft reaches normalization.
- Assert an over-bound UTF-8 prompt makes zero Provider calls and yields
  `prompt_too_large`.

### 9.3 Planning and Utility tests

- Reproduce the screenshot path with a fresh Agent surface, no prior direct
  form defaults, and a Chinese script-to-video goal.
- Assert Standard draft defaults are resolved deterministically and the final
  bundle contains a strict normalized Standard input.
- Cover invalid JSON, schema mismatch, Provider failure, unavailable execution
  capability, and unexpected local failure mappings.
- Prove raw exception messages and secret-like fixture values never reach the
  public session view.

### 9.4 Renderer tests

- Assert each safe diagnostic renders stage, localized reason, action, and safe
  reason code in the assistant reply.
- Assert legacy failures use a specific existing public-code fallback instead
  of the generic failure label where possible.
- Assert both locale catalogs remain paired and error replies use alert
  semantics.

### 9.5 Required verification

During TDD, run each focused failing test and its direct regression set. After
the final code change, run `pnpm verify:task` exactly once as required by the
repository guide. Full E2E, packaging, Release Hardening, Agent Creation,
performance, stability, and supply-chain evidence gates are omitted unless the
task verifier escalates or the changed scope requires them.

## 10. Acceptance Criteria

1. A fresh Agent surface can plan the reported script-to-video goal without a
   direct form being mounted first, assuming a configured healthy planning
   Provider and required execution capabilities.
2. The Provider-facing prompt contains a complete selected Pipeline draft
   schema and complete creative-plan schema rather than opaque objects.
3. Only a normalized, validator-approved execution request is persisted or
   executed.
4. Every newly persisted failed Agent session records a bounded stage, safe
   reason, and retryability without arbitrary text.
5. The conversation reply shows a localized, actionable error with its safe
   reason code; it does not show only `Agent planning failed`.
6. Provider payloads, credentials, endpoints, paths, raw model output, and
   exception messages do not cross into Renderer or persistence.
7. Focused regression tests and the final `pnpm verify:task` pass after the last
   code change.
