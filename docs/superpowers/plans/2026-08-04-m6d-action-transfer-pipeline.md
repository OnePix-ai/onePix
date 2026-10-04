# M6D Action Transfer Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver `action-transfer@1.0.0` as a deterministic pure JS/TS pipeline that preserves one-image/one-video Action Transfer, floors and caps the reference window, exposes only exact verified capabilities, provides a compact Transfer task route, and produces candidate-bound local evidence.

**Architecture:** Add strict application and pipeline contracts, derive a renderer-safe Action Transfer catalog from immutable direct-media role and duration schemas plus ready canonical workflow bundles, and keep media probing, generation, publication, cancellation, and recovery in Utility. The Renderer prepares one task, imports one character image and one reference video, submits one strict request, and reuses the existing task activity surface.

**Tech Stack:** TypeScript, Zod, Vitest, Electron 43, React 19, pnpm 11, FFmpeg/FFprobe, Playwright, legacy-source runtime characterization fixtures.

## Global Constraints

- Node.js must remain `>=24 <26`; pnpm must remain `>=11 <12`.
- `pnpm-workspace.yaml` `allowBuilds` must contain only `electron`, `electron-winstaller`, and `esbuild`.
- Add no runtime dependency unless an existing package or Node API cannot satisfy the requirement.
- Pipeline identity is exactly `action-transfer@1.0.0`; every public schema is strict and versioned.
- Accept exactly one distinct task-owned character image and one task-owned reference video; require a trimmed non-empty prompt of at most 20,000 Unicode code points.
- Derive `reference_window_seconds` as `min(floor(probe.format.duration), 30)` in Utility; never trust Renderer duration input.
- Reject caller parameters named `duration`, `second`, `prompt`, `operation`, `first_clip`, `reference_image`, `video`, or `image`.
- Direct selections must be enabled, verified, video-capable, have exact roles `first_clip` plus `reference_image`, and expose a provable positive whole-second duration policy.
- Workflow selections must be ready, video-capable, use an `af-` identity, bind required `video`, `image`, `prompt`, and `second` inputs, and declare exactly one video output.
- `af-scail` must compile as video but remain `mapping-required` until a trusted canonical mapping exists.
- Renderer, IPC, traces, checkpoints, and metadata may not expose secrets, provider payloads, remote URLs, raw bytes, file handles, absolute paths, or external task references.
- The deterministic pipeline may not import Agent, Memory, RAG, Tool, or Skill modules; those layers may invoke it only through its strict request boundary.
- UI follows the current Codex-like workbench: compact, direct, single-page, no wizard, modal, nested card, nested window, media gallery, or secondary progress surface.
- Use TDD for every behavior change and commit after each task's focused tests pass.
- Run targeted local suites during implementation. Run one consolidated M6D local gate only after Task 11 is committed.
- Do not push or dispatch GitHub Actions until the centralized migration checkpoint after all local migration stages.

---

### Task 1: Strict Action Transfer Application Contract

**Files:**
- Create: `packages/application/src/action-transfer/contracts.ts`
- Create: `packages/application/src/action-transfer/defaults.ts`
- Create: `packages/application/src/action-transfer/index.ts`
- Modify: `packages/application/src/index.ts`
- Create: `packages/application/test/action-transfer-contracts.test.ts`

**Interfaces:**
- Consumes: `CapabilitySelection`, `ResourceRef`, `capabilitySelectionSchema`, and `standardSafeJsonRecordSchema`.
- Produces: `actionTransferDraftInputSchema`, `actionTransferInputSchema`, `ActionTransferInputV1`, and `createActionTransferInput()`.

- [ ] **Step 1: Write failing contract and normalization tests**

Cover valid image/video resources, distinct IDs, same-task ownership, outer
prompt trimming, 20,000-code-point maximum, empty prompt, duplicate IDs,
cross-task resources, unknown keys, invalid selection, reserved parameter names,
strict JSON parameter bounds, fixed nominal dimensions, and deep freezing.

```ts
const input = createActionTransferInput({
  character_image: CHARACTER_IMAGE,
  parameters: { resolution: "1080P" },
  prompt: "  Match the reference dance  ",
  reference_video: REFERENCE_VIDEO,
  schema_version: 1,
  selection: { model_id: "wan2.7-videoedit", provider_id: "dashscope" },
});

expect(input).toEqual({
  character_image: CHARACTER_IMAGE,
  height: 720,
  parameters: { resolution: "1080P" },
  prompt: "Match the reference dance",
  reference_video: REFERENCE_VIDEO,
  schema_version: 1,
  selection: { model_id: "wan2.7-videoedit", provider_id: "dashscope" },
  width: 1280,
});
expect(Object.isFrozen(input)).toBe(true);
expect(() => createActionTransferInput({
  ...draft,
  parameters: { duration: 30 },
})).toThrow();
```

- [ ] **Step 2: Run the contract test and confirm the intended red state**

```bash
pnpm vitest run packages/application/test/action-transfer-contracts.test.ts
```

Expected: FAIL because the Action Transfer module and exports do not exist.

- [ ] **Step 3: Implement strict draft, normalized schema, and defaults**

Use this normalized shape:

```ts
export const actionTransferInputSchema = z.object({
  character_image: resourceRefSchema,
  height: z.literal(720),
  parameters: actionTransferParametersSchema,
  prompt: normalizedActionPromptSchema,
  reference_video: resourceRefSchema,
  schema_version: z.literal(1),
  selection: capabilitySelectionSchema,
  width: z.literal(1280),
}).strict().superRefine(assertResourceOwnershipAndDistinctness);
```

`actionTransferParametersSchema` wraps `standardSafeJsonRecordSchema` and
rejects every reserved name from Global Constraints. `createActionTransferInput()`
trims only outer prompt whitespace, supplies `{}` parameters plus 1280x720
nominal dimensions, parses the strict normalized schema, and recursively
freezes the result.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/application/test/action-transfer-contracts.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 1**

```bash
git add packages/application/src/action-transfer packages/application/src/index.ts packages/application/test/action-transfer-contracts.test.ts
git commit -m "feat: add action transfer application contract"
```

---

### Task 2: Exact Action Transfer Capability Catalog And Workflow Identity

**Files:**
- Create: `packages/contracts/src/action-transfer.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `packages/contracts/test/utility.test.ts`
- Modify: `packages/provider-adapters/src/workflow/compiler.ts`
- Modify: `packages/provider-adapters/test/workflow-bundle.test.ts`
- Create: `apps/desktop/src/utility/provider/action-transfer-catalog.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/provider/index.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/provider-utility-client.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Create: `apps/desktop/test/action-transfer-catalog.test.ts`
- Modify: `apps/desktop/test/utility-provider-host.test.ts`
- Modify: `apps/desktop/test/provider-utility-client.test.ts`
- Modify: `apps/desktop/test/utility-runtime.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Modify: `apps/desktop/test/provider-settings.test.tsx`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `tests/contract/ipc.contract.test.ts`

**Interfaces:**
- Consumes: immutable `ProviderRegistrySnapshot.videoInputRoles()`, model `parameter_schema`, verified direct-media bindings, `UtilityWorkflowCatalog`, and `CapabilitySelection`.
- Produces: `actionTransferCapabilityEntrySchema`, `ActionTransferCapabilityEntry`, `ActionTransferDurationPolicy`, `parseActionTransferDurationPolicy()`, `providerDurationSeconds()`, Utility command `provider.action-transfer-catalog`, IPC channel `provider:action-transfer-catalog`, and `window.onePix.providers.actionTransferCatalog()`.

- [ ] **Step 1: Write failing compiler, catalog, Utility, IPC, and preload tests**

Prove that `af-scail` compiles with `capabilities: ["video"]` while its source
entry remains `mapping-required`. Accept only `wan2.7-videoedit` style direct
registrations whose exact frozen role set is `first_clip` plus
`reference_image` and whose `duration` property yields a positive integer enum
or bounded integer range. Reject first-frame I2V, R2V, T2V, extra roles,
disabled or unverified models, `duration: 0` as the only value, decimal values,
missing bounds, malformed schemas, forged versions, and workflow-bearing direct
selections.

For workflows, accept only a ready `af-` descriptor whose exact bundle has one
required video resource mapped by parameter `video`, one required image
resource mapped by parameter `image`, required parameter inputs `prompt` and
`second`, and one video output. Reject mapping-required sources, generic
workflows, optional inputs, extra resources, missing parameters, image/audio
output, and multiple outputs.

```ts
expect(createActionTransferCapabilityCatalog(snapshot, workflows)).toEqual([
  {
    display_name: "wan2.7-videoedit (DashScope Direct Media)",
    selection: { model_id: "wan2.7-videoedit", provider_id: "dashscope" },
    source: "direct",
  },
]);
expect(providerDurationSeconds(
  parseActionTransferDurationPolicy(model.parameter_schema)!,
  30,
)).toBe(10);
```

Assert deterministic sorting, strict Renderer-safe fields, request/response
validation, stale Utility event rejection, and no parameter schema, workflow
graph, endpoint, profile ID, binding digest, or credential leakage.

- [ ] **Step 2: Run focused tests and verify missing-contract failures**

```bash
pnpm vitest run packages/provider-adapters/test/workflow-bundle.test.ts packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/action-transfer-catalog.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because Action Transfer catalog contracts, commands, and compiler
classification do not exist.

- [ ] **Step 3: Implement the shared Renderer-safe entry and duration policy**

Define the entry with the same source/selection invariant as the I2V entry:

```ts
export const actionTransferCapabilityEntrySchema = z.object({
  display_name: z.string().min(1).max(256),
  selection: generationCapabilitySelectionSchema,
  source: z.enum(["direct", "workflow"]),
}).strict().superRefine(assertSourceMatchesWorkflowIdentity);
```

Keep duration policy internal to Utility:

```ts
export type ActionTransferDurationPolicy =
  | { readonly kind: "enum"; readonly values: readonly number[] }
  | { readonly kind: "integer"; readonly maximum: number; readonly minimum: number };

export function parseActionTransferDurationPolicy(
  parameterSchema: StrictJsonRecord,
): ActionTransferDurationPolicy | undefined;

export function providerDurationSeconds(
  policy: ActionTransferDurationPolicy,
  referenceWindowSeconds: number,
): number;
```

Enum parsing excludes non-positive values and sorts unique positive safe
integers. Selection minimizes absolute distance and then numeric value. Integer
range parsing requires positive safe-integer bounds and `minimum <= maximum`.

- [ ] **Step 4: Implement exact catalog derivation, compiler correction, and transport**

Use exact set equality for direct roles:

```ts
export function isActionTransferRoles(
  roles: readonly VideoGenerationInput["kind"][],
): boolean {
  return roles.length === 2 &&
    new Set(roles).size === 2 &&
    roles.includes("first_clip") &&
    roles.includes("reference_image");
}
```

Teach `capabilityFromIdentity()` that `af-` identities are video. Inspect
validated ComfyUI and RunningHub bundles, not source JSON or model names. Add
strict Utility request/result variants, client correlation, IPC channel, and
preload method. Main forwards only the sanitized array after schema validation.

- [ ] **Step 5: Run focused tests, workflow compile check, and typecheck**

```bash
pnpm vitest run packages/provider-adapters/test/workflow-bundle.test.ts packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/action-transfer-catalog.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
pnpm vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx tests/contract/ipc.contract.test.ts
pnpm workflow:compile:check
pnpm typecheck
```

Expected: PASS. The workflow check may require regenerating the tracked compiled
catalog using the repository's existing workflow compiler command; only the
`af-scail` capability classification changes and availability counts remain
unchanged.

- [ ] **Step 6: Commit Task 2**

```bash
git add packages/contracts packages/provider-adapters/src/workflow/compiler.ts packages/provider-adapters/test/workflow-bundle.test.ts resources/workflows/compiled apps/desktop/src/utility/provider apps/desktop/src/utility/runtime.ts apps/desktop/src/main apps/desktop/src/preload apps/desktop/test docs/superpowers/plans/2026-08-04-m6d-action-transfer-pipeline.md
git commit -m "feat: expose exact action transfer capabilities"
```

---

### Task 3: Secure Task Start Authorization For Two Resource Kinds

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `apps/desktop/src/main/resource-import-service.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/test/resource-import-service.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Modify: `tests/contract/ipc.contract.test.ts`

**Interfaces:**
- Consumes: existing secure `resource.select(taskId, "audio" | "image")`
  channel, prepared-task resource ownership, and `actionTransferInputSchema`.
- Produces: a video kind on the same single-resource channel and authorization
  for `action-transfer@1.0.0` starts only when both exact imported refs belong
  to the prepared task.

- [ ] **Step 1: Write failing Main authorization tests**

Prepare a task, import one image and one video through the secure
single-resource selector, and prove one valid start succeeds. Reject an
unprepared task, cross-task image, cross-task video, stale digest, unknown
resource, duplicate resource identity, wrong pipeline version, forged input,
and a second start for the consumed prepared task. Assert cancelled pickers do
not add a resource and no path enters the request or response.

```ts
await handlers.invoke(ipcChannels.taskStart, {
  input: createActionTransferInput({
    character_image: image.reference,
    prompt: "Follow the reference movement",
    reference_video: video.reference,
    schema_version: 1,
    selection: ACTION_SELECTION,
  }),
  pipeline_id: "action-transfer",
  pipeline_version: "1.0.0",
  task_id: prepared.task_id,
});
```

- [ ] **Step 2: Run Main and IPC contract tests to verify the red state**

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts tests/contract/ipc.contract.test.ts
```

Expected: FAIL because the single-resource contract rejects `video` and
task-start authorization does not recognize the new pipeline.

- [ ] **Step 3: Add strict Action Transfer start parsing and exact ref checks**

Extend `resource:select` and `ResourceImportService.select()` with the `video`
kind, reusing the existing validated video extension and media-type table.
Keep the dialog single-select and its result path-free. Then extend the
prepared-task branch only for exact identity
`action-transfer@1.0.0`:

```ts
const input = actionTransferInputSchema.parse(request.input);
references = [input.character_image, input.reference_video];
```

Reuse the current `resourceIdentity()` checks and single-use prepared-task
consumption. Do not add a generic input walker, new picker channel, path field,
or Renderer-trusted media kind.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts tests/contract/ipc.contract.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add packages/contracts/src/ipc.ts packages/contracts/test/ipc.test.ts apps/desktop/src/main/resource-import-service.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/main/index.ts apps/desktop/src/preload/api.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts tests/contract/ipc.contract.test.ts docs/superpowers
git commit -m "feat: authorize action transfer task inputs"
```

---

### Task 4: Pipeline State, Services, Output, And Progress

**Files:**
- Create: `packages/pipelines/src/action-transfer/contracts.ts`
- Create: `packages/pipelines/src/action-transfer/services.ts`
- Create: `packages/pipelines/src/action-transfer/progress.ts`
- Create: `packages/pipelines/src/action-transfer/steps/state.ts`
- Create: `packages/pipelines/src/action-transfer/index.ts`
- Modify: `packages/pipelines/src/index.ts`
- Create: `packages/pipelines/test/action-transfer-contracts.test.ts`
- Create: `packages/pipelines/test/action-transfer-planning.test.ts`

**Interfaces:**
- Consumes: `ActionTransferInputV1`, standard workspace/persistence ports, normalized media probes, provider snapshot traces, task-owned resource and artifact refs.
- Produces: strict `ActionTransferContextV1`, `ActionTransferOutputV1`, `ActionTransferResolvedCapability`, request/result service types, `ActionTransferServices`, narrowed step-service types, progress helpers, and typed checkpoint parsers.

- [ ] **Step 1: Write failing context, output, service, and progress tests**

Cover checkpoints exactly at 0, 10, 20, 85, 95, and 100; reject any other
progress, wrong task IDs, wrong workspace path, cross-task input refs, duration
before setup, missing duration after setup, resolved selection drift, missing
provider duration after resolution, premature candidates, wrong artifact kind,
wrong final ID/path/digest, warnings before completion, duplicate warnings,
unknown keys, and mutable parsed values.

```ts
expect(actionTransferOutputSchema.parse(output)).toMatchObject({
  character_image: CHARACTER_IMAGE,
  pipeline: { id: "action-transfer", version: "1.0.0" },
  provider_duration_seconds: 10,
  reference_video: REFERENCE_VIDEO,
  reference_window_seconds: 30,
  source: "direct",
  task_id: TASK_ID,
});
expect(actionTransferProgress(85)).toEqual({
  completed_work: 85,
  total_work: 100,
});
```

- [ ] **Step 2: Run pipeline contract tests and confirm missing-module failures**

```bash
pnpm vitest run packages/pipelines/test/action-transfer-contracts.test.ts packages/pipelines/test/action-transfer-planning.test.ts
```

Expected: FAIL because the pipeline module does not exist.

- [ ] **Step 3: Implement strict contracts and service interfaces**

Use one intended final artifact with stable path `video/final.mp4`. Define the
resolved capability and media inspection explicitly:

```ts
export const actionTransferResolvedCapabilitySchema = z.object({
  provider_duration_seconds: z.number().int().safe().positive(),
  selection: capabilitySelectionSchema,
  source: z.enum(["direct", "workflow"]),
}).strict();

export interface ActionTransferMediaInspection {
  readonly reference_window_seconds: number;
}

export interface ActionTransferCapabilityResolveRequest {
  readonly reference_window_seconds: number;
  readonly selection: CapabilitySelection;
  readonly task_id: TaskId;
}

export interface ActionTransferMediaInspectionRequest {
  readonly character_image: ResourceRef;
  readonly reference_video: ResourceRef;
  readonly task_id: TaskId;
}

export interface ActionTransferGenerationRequest {
  readonly character_image: ResourceRef;
  readonly height: 720;
  readonly parameters: ActionTransferInputV1["parameters"];
  readonly prompt: string;
  readonly provider_duration_seconds: number;
  readonly reference_video: ResourceRef;
  readonly selection: CapabilitySelection;
  readonly source: "direct" | "workflow";
  readonly task_id: TaskId;
  readonly width: 1280;
}

export interface ActionTransferPublicationRequest {
  readonly candidate: ArtifactRef;
  readonly output: ActionTransferIntendedVideo;
  readonly task_id: TaskId;
}
```

`ActionTransferServices` exposes:

```ts
interface ActionTransferServices {
  readonly capabilities: {
    resolve(request: ActionTransferCapabilityResolveRequest, signal: AbortSignal):
      Promise<ActionTransferResolvedCapability>;
  };
  readonly clock: Clock;
  readonly generation: {
    generate(request: ActionTransferGenerationRequest, signal: AbortSignal,
      runtime: PipelineStepRuntime): Promise<ArtifactRef>;
  };
  readonly media: {
    inspectInputs(request: ActionTransferMediaInspectionRequest,
      signal: AbortSignal): Promise<ActionTransferMediaInspection>;
    publishFinal(request: ActionTransferPublicationRequest,
      signal: AbortSignal): Promise<ActionTransferMeasuredPublishedVideo>;
  };
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
  readonly workspace: StandardWorkspacePort;
}
```

The context stores nullable `reference_window_seconds`, resolved capability,
candidate, final publication, provider snapshot, warnings, and exact progress.
The output repeats both resources, both durations, source, selection, final
video, prompt, task ID, warning, schema version, and pipeline identity.
Define `ActionTransferSetupServices`, `ActionTransferCapabilityServices`,
`ActionTransferGenerationServices`, `ActionTransferPublicationServices`, and
`ActionTransferFinalizationServices` as exact `Pick` views over the main service
interface so each step receives only its required ports.

- [ ] **Step 4: Implement progress and checkpoint state parsers**

Create `deepFreezeActionTransfer()` and parsers for initial, setup, resolved,
generated, published, and finalized contexts. Each parser validates exact task
identity and exact completed work before narrowing its return type. Map progress
as setup 0-10, resolution 10-20, generation 20-85, publication 85-95, and
finalization 95-100.

- [ ] **Step 5: Run focused tests and typecheck**

```bash
pnpm vitest run packages/pipelines/test/action-transfer-contracts.test.ts packages/pipelines/test/action-transfer-planning.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit Task 4**

```bash
git add packages/pipelines/src/action-transfer packages/pipelines/src/index.ts packages/pipelines/test/action-transfer-contracts.test.ts packages/pipelines/test/action-transfer-planning.test.ts
git commit -m "feat: define action transfer pipeline state"
```

---

### Task 5: Environment Setup And Capability Resolution

**Files:**
- Create: `packages/pipelines/src/action-transfer/steps/setup-environment.ts`
- Create: `packages/pipelines/src/action-transfer/steps/resolve-capability.ts`
- Create: `packages/pipelines/src/action-transfer/steps/index.ts`
- Modify: `packages/pipelines/src/action-transfer/index.ts`
- Modify: `packages/pipelines/test/action-transfer-planning.test.ts`

**Interfaces:**
- Consumes: initial/setup context parsers and `ActionTransferSetupServices` plus `ActionTransferCapabilityServices` from Task 4.
- Produces: `setupActionTransferEnvironment()` and `resolveActionTransferCapability()` with immutable 10 and 20 checkpoints.

- [ ] **Step 1: Write failing setup and capability-resolution tests**

Prove setup creates the workspace, calls `inspectInputs()` exactly once with both
task-owned refs, records `reference_window_seconds`, creates the stable intended
video, and advances to ten. Cover durations 0.99, 1.0, 1.99, 30.9, and 90.2 at
the service boundary; the returned setup values must respectively reject zero
or record 1, 1, 30, and 30. Reject malformed inspection responses, wrong task
state, and cancellation without advancing.

Prove resolution passes the exact selection, task ID, and reference window,
records direct or workflow source plus provider duration, and advances to 20.
Reject selection drift, source/workflow mismatch, non-positive or fractional
provider duration, stale context, and cancellation.

```ts
expect(services.media.inspectInputs).toHaveBeenCalledWith({
  character_image: CHARACTER_IMAGE,
  reference_video: REFERENCE_VIDEO,
  task_id: TASK_ID,
}, signal);
expect(resolved.resolved_capability).toEqual({
  provider_duration_seconds: 10,
  selection: DIRECT_SELECTION,
  source: "direct",
});
```

- [ ] **Step 2: Run focused planning tests and verify red failures**

```bash
pnpm vitest run packages/pipelines/test/action-transfer-planning.test.ts
```

Expected: FAIL because the steps are missing.

- [ ] **Step 3: Implement setup with exact media inspection ownership**

Parse the initial context first, await workspace preparation, call
`inspectInputs()` with both refs, parse `reference_window_seconds` through the
strict inspection schema, and return a frozen context containing the stable
intended video and progress ten. Do not calculate duration in the pure pipeline,
read paths, or accept a Renderer-provided value.

- [ ] **Step 4: Implement pinned capability resolution**

Parse the setup context, call the capability service with the measured window,
validate exact selection equality and source/workflow identity, and return a
frozen progress-20 context. Use sanitized immutable `WORKFLOW_FAILED` records for
malformed service responses without leaking provider details.

- [ ] **Step 5: Run focused tests and typecheck**

```bash
pnpm vitest run packages/pipelines/test/action-transfer-planning.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit Task 5**

```bash
git add packages/pipelines/src/action-transfer packages/pipelines/test/action-transfer-planning.test.ts
git commit -m "feat: plan action transfer execution"
```

---

### Task 6: Generation, Publication, Finalization, And Definition

**Files:**
- Create: `packages/pipelines/src/action-transfer/steps/generate-video.ts`
- Create: `packages/pipelines/src/action-transfer/steps/verify-and-publish.ts`
- Create: `packages/pipelines/src/action-transfer/steps/finalize.ts`
- Create: `packages/pipelines/src/action-transfer/definition.ts`
- Modify: `packages/pipelines/src/action-transfer/steps/index.ts`
- Modify: `packages/pipelines/src/action-transfer/index.ts`
- Modify: `packages/pipelines/src/index.ts`
- Create: `packages/pipelines/test/action-transfer-generation.test.ts`
- Create: `packages/pipelines/test/action-transfer-definition.test.ts`

**Interfaces:**
- Consumes: resolved/generated/published checkpoint parsers and Task 4 services.
- Produces: `generateActionTransferVideo()`, `verifyAndPublishActionTransfer()`, `finalizeActionTransfer()`, and `createActionTransferDefinition()`.

- [ ] **Step 1: Write failing generation, publication, finalization, and definition tests**

Generation must call its port once with the exact character image, reference
video, normalized prompt, caller parameters, both nominal dimensions,
selection, source, provider duration, and task ID. Reject a wrong-task,
wrong-kind, final-ID, or malformed candidate and do not advance on cancellation.

Publication must request the exact intended final video, reject mismatched
publication path, task, digest, kind, probe, or size, and advance to 95 only for
a verified final artifact. Finalization must save strict metadata, return the
strict output at 100, and convert only metadata persistence failure into:

```ts
{
  code: "PERSISTENCE_WARNING",
  message: "Action Transfer metadata could not be saved",
  retryable: false,
}
```

The definition must expose exact identity, five stable step IDs, strict initial
context, monotonic progress, and one provider snapshot trace.

- [ ] **Step 2: Run focused generation and definition tests for the red state**

```bash
pnpm vitest run packages/pipelines/test/action-transfer-generation.test.ts packages/pipelines/test/action-transfer-definition.test.ts
```

Expected: FAIL because execution steps and definition do not exist.

- [ ] **Step 3: Implement generation and verified publication**

Build the exact generation request:

```ts
await services.generation.generate({
  character_image: context.input.character_image,
  height: context.input.height,
  parameters: context.input.parameters,
  prompt: context.input.prompt,
  provider_duration_seconds:
    context.resolved_capability.provider_duration_seconds,
  reference_video: context.input.reference_video,
  selection: context.input.selection,
  source: context.resolved_capability.source,
  task_id: context.task_id,
  width: context.input.width,
}, signal, runtime);
```

Validate and freeze the candidate before progress 85. Publication passes only
the candidate, intended output, and task ID to `publishFinal()`, validates exact
identity and digest continuity, and advances to 95.

- [ ] **Step 4: Implement finalization and the five-step definition**

Persist metadata containing normalized input, provider snapshot trace, both
durations, selection, source, final video, normalized probe, size, and completed
timestamps. Sanitize persistence failure into the one warning while keeping the
verified media. Register exact steps:

```ts
[
  "setup_environment",
  "resolve_capability",
  "generate_video",
  "verify_and_publish",
  "finalize",
]
```

- [ ] **Step 5: Run all Action Transfer pipeline tests and typecheck**

```bash
pnpm vitest run packages/pipelines/test/action-transfer-contracts.test.ts packages/pipelines/test/action-transfer-planning.test.ts packages/pipelines/test/action-transfer-generation.test.ts packages/pipelines/test/action-transfer-definition.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit Task 6**

```bash
git add packages/pipelines/src/action-transfer packages/pipelines/src/index.ts packages/pipelines/test/action-transfer-*.test.ts
git commit -m "feat: execute action transfer pipeline"
```

---

### Task 7: Production Utility Services And Recovery

**Files:**
- Create: `apps/desktop/src/utility/action-transfer/services.ts`
- Create: `apps/desktop/test/action-transfer-services.test.ts`

**Interfaces:**
- Consumes: `UtilityStandardTaskServiceFactory`, `ProviderRegistryLease`, Task 2 catalog records and duration policies, Task 6 `ActionTransferServices`, generation-media resolution, Standard media probe/publication, direct-media recovery, and workflow external-task registration.
- Produces: `createUtilityActionTransferTaskServiceFactory()` returning one snapshot-bound definition and service set.

- [ ] **Step 1: Write failing production-service tests**

Cover exact character-image content types, exact reference-video content types,
task ownership, resource identity, byte count and digest checks; positive video
probe; floor values around whole seconds; 30-second cap; exact direct role order;
caller parameter preservation plus owned duration; incompatible direct-model
rejection; exact workflow resources and parameters; submission registration
before collect; registered-ref recovery; direct-media recovery after Utility
restart; cancellation before and after submit; unsupported remote cancel; one
video result; wrong-kind/extra result; republish identity; stored-byte/probe
mismatch; stale snapshot; and sanitized provider failure mapping.

```ts
expect(video.generate).toHaveBeenCalledWith(expect.objectContaining({
  inputs: [
    { kind: "first_clip", resource: REFERENCE_VIDEO },
    { kind: "reference_image", resource: CHARACTER_IMAGE },
  ],
  parameters: { duration: 10, resolution: "1080P" },
  prompt: "Match the reference dance",
}), expect.any(AbortSignal));

expect(workflow.submit).toHaveBeenCalledWith(expect.objectContaining({
  artifacts: [],
  parameters: {
    prompt: "Match the reference dance",
    second: 30,
  },
  resources: [REFERENCE_VIDEO, CHARACTER_IMAGE],
}), expect.any(AbortSignal));
```

- [ ] **Step 2: Run the service test and verify the intended failure**

```bash
pnpm vitest run apps/desktop/test/action-transfer-services.test.ts
```

Expected: FAIL because the service factory is absent.

- [ ] **Step 3: Implement exact media inspection and duration derivation**

Resolve both resources through `generationMedia.resolve()`. Require matching
refs, non-empty stable bytes, exact digest, image media type from JPEG/PNG/WebP,
and video media type from the secure importer's accepted video set. Probe the
video resource through `StandardMediaService.probe()` and require at least one
video stream plus finite positive duration.

```ts
const referenceWindowSeconds = Math.min(
  Math.floor(probe.format.duration),
  30,
);
if (!Number.isSafeInteger(referenceWindowSeconds) ||
    referenceWindowSeconds <= 0) throw productionFailure;
```

Do not accept a duration argument or create a local trim artifact.

- [ ] **Step 4: Implement snapshot-bound capability and generation services**

Return this exact context:

```ts
export interface UtilityActionTransferTaskContext {
  readonly definition: ActionTransferDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: ActionTransferServices;
  readonly snapshot: ProviderConfigSnapshot;
}
```

Resolve against the same lease and exact validated catalog record. Direct
resolution applies `providerDurationSeconds(policy, referenceWindowSeconds)`;
workflow resolution uses the reference window unchanged. Direct generation
calls `standard.assets.generateVideo()` with exact roles and owned duration.
Workflow generation submits exact resources and parameters, registers the
external task before collect, and reuses
`runtime.externalTaskRef("action-transfer.video")` on resume. Publication
rebinds, verifies stored bytes, republishes, and probes the exact intended final
video. Map provider failures through the existing sanitized Video error bridge.

- [ ] **Step 5: Run focused services, catalog, Standard service, and typecheck**

```bash
pnpm vitest run apps/desktop/test/action-transfer-services.test.ts apps/desktop/test/action-transfer-catalog.test.ts apps/desktop/test/standard-services.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit Task 7**

```bash
git add apps/desktop/src/utility/action-transfer apps/desktop/test/action-transfer-services.test.ts
git commit -m "feat: wire action transfer provider services"
```

---

### Task 8: Utility Registration, Offline Fixture, Output, And Playback

**Files:**
- Create: `apps/desktop/src/utility/action-transfer/fixture-services.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/test/utility-runtime.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Create: `apps/desktop/test/action-transfer-fixture-services.test.ts`

**Interfaces:**
- Consumes: Task 6 definition/output and Task 7 production factory.
- Produces: production `providerTasks` registration, deterministic offline `localTasks` registration, fixture-only Action Transfer catalog entry, capability audit, and exact final-video playback authorization.

- [ ] **Step 1: Write failing registration, fixture, and output tests**

Assert start/resume resolves exact `action-transfer@1.0.0`, rejects other
versions, uses the same fixture services after interruption, validates both
resource identities and kinds, derives a 30-second window from a 30.9-second
fixture probe, resolves a ten-second provider duration, records exactly one
`video.generate` operation with `network:false` and `paid:false`, records both
resource IDs in semantic role order, and authorizes only the exact final Action
Transfer video.

```ts
expect(capabilityAudit).toEqual([
  expect.objectContaining({
    network: false,
    operation: "video.generate",
    paid: false,
    resource_ids: [REFERENCE_VIDEO.id, CHARACTER_IMAGE.id],
  }),
]);
```

- [ ] **Step 2: Run focused tests and verify failure**

```bash
pnpm vitest run apps/desktop/test/action-transfer-fixture-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/ipc-handlers.test.ts
```

Expected: FAIL because registration, fixture services, fixture catalog, and
output parsing are absent.

- [ ] **Step 3: Implement production and deterministic fixture registration**

Production registration calls `createUtilityActionTransferTaskServiceFactory()`.
Fixture registration returns `createActionTransferDefinition()` plus services
that verify reviewed fixture resource identities, return the stable measured
window, emit one deterministic candidate video, republish it exactly, and use a
cancellable `[onepix-fixture-delay-once]` marker during generation for cancel
and crash E2E. Only in explicit fixture mode, return this validated catalog
entry:

```ts
{
  display_name: "Offline Action Transfer",
  selection: { model_id: "fixture-action-transfer", provider_id: "fixture" },
  source: "direct",
}
```

Extend Main diagnostic parsing and the playable output union with
`actionTransferInputSchema` and `actionTransferOutputSchema`. Preserve common
exact task, digest, size, final-item, and prepared-resource authorization.

- [ ] **Step 4: Run focused tests, typecheck, and existing production scan**

```bash
pnpm vitest run apps/desktop/test/action-transfer-fixture-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/ipc-handlers.test.ts
pnpm typecheck
node scripts/run-m6c-production-scan.mjs
```

Expected: PASS; packaged production still contains no active fixture capability
or legacy-source runtime path.

- [ ] **Step 5: Commit Task 8**

```bash
git add apps/desktop/src/utility apps/desktop/src/main apps/desktop/test
git commit -m "feat: register action transfer desktop runtime"
```

---

### Task 9: Codex-Style Transfer Task Form

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/action-transfer-request.ts`
- Create: `apps/desktop/src/renderer/src/features/tasks/ActionTransferForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Create: `apps/desktop/test/action-transfer-request.test.ts`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `apps/desktop/test/renderer-layout-runtime.test.ts`

**Interfaces:**
- Consumes: `window.onePix.resource.select(taskId, "image" | "video")`, `window.onePix.providers.actionTransferCatalog()`, `createActionTransferInput()`, existing task prepare/start/subscribe/cancel/resume, and `TaskActivity`.
- Produces: a `Transfer` source option and one-page form submitting exact `action-transfer@1.0.0` requests.

- [ ] **Step 1: Write failing request-builder and Renderer tests**

Test exact pipeline identity, catalog load and refresh, deterministic first
eligible selection, independent image and video picker cancellation, replacing
one selection without changing the other, selected summaries without names or
paths, prompt validation, static whole-seconds/30-second note, empty capability
state, preparation recovery, start double-click guard, source lock while active,
shared cancel/resume, one activity surface, no gallery/modal/nested card, and no
visible absolute path.

```tsx
await user.click(screen.getByRole("button", { name: "Transfer" }));
await user.click(screen.getByRole("button", { name: "Select character image" }));
await user.click(screen.getByRole("button", { name: "Select reference video" }));
expect(screen.getAllByText("Selected")).toHaveLength(2);
await user.type(screen.getByLabelText("Action prompt"), "Match the reference dance");
await user.click(screen.getByRole("button", { name: "Create video" }));

expect(api.task.start).toHaveBeenCalledWith(expect.any(String),
  expect.objectContaining({
    pipeline_id: "action-transfer",
    pipeline_version: "1.0.0",
  }));
```

- [ ] **Step 2: Run Renderer tests and verify failure**

```bash
pnpm vitest run apps/desktop/test/action-transfer-request.test.ts apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
```

Expected: FAIL because the Transfer route and form do not exist.

- [ ] **Step 3: Implement the compact continuous route**

Use Lucide icons already available in the workspace, including a clear transfer
icon in the source control, `Image` for the character picker, `Video` for the
reference picker, and `Play` for the command. The unframed form contains two
picker rows, one prompt textarea, one capability select, one concise duration
note, one error line, and one Create video button. Keep the select disabled with
`No Action Transfer capability available` when the catalog is empty. Reuse the
parent's single `TaskActivity`; add no local progress UI.

The request builder must call:

```ts
pipelineRequestSchema.parse({
  input: createActionTransferInput({
    character_image: characterImage,
    parameters: {},
    prompt,
    reference_video: referenceVideo,
    schema_version: 1,
    selection,
  }),
  pipeline_id: "action-transfer",
  pipeline_version: "1.0.0",
  schema_version: 1,
});
```

- [ ] **Step 4: Make five source choices stable on desktop and mobile**

Set desktop source tracks to five equal constrained columns. At narrow widths,
keep five equal icon buttons, hide only their visible text spans, and provide
exact `aria-label` plus `title` values. Add a two-column
`action-transfer-grid` that collapses to one column without overlap. Controls
must not resize when `Selected`, errors, loading text, or active state appears.

- [ ] **Step 5: Run Renderer tests, layout tests, typecheck, and build**

```bash
pnpm vitest run apps/desktop/test/action-transfer-request.test.ts apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
pnpm typecheck
pnpm build
```

Expected: PASS at 1280x800 and 390x844 fixtures with no horizontal overflow,
overlap, clipped action, or nested window.

- [ ] **Step 6: Commit Task 9**

```bash
git add apps/desktop/src/renderer apps/desktop/test/action-transfer-request.test.ts apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
git commit -m "feat: add action transfer task workflow"
```

---

### Task 10: legacy source implementation Characterization And Offline Repeatability

**Files:**
- Create: `scripts/m6d/action-transfer-characterization.mjs`
- Create: `scripts/m6d/run-action-transfer-typescript.mjs`
- Use: current Node/TypeScript M6D characterization runner
- Create: `scripts/run-m6d-characterization.mjs`
- Create: `tests/fixtures/m6d/action-transfer.duration-limit.input.json`
- Create: `tests/fixtures/m6d/action-transfer.duration-limit.output.json`
- Create: `tests/fixtures/m6d/security-differences.json`
- Create: `tests/fixtures/m6d/manifest.json`
- Create: `tests/contract/m6d-characterization.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: repository-owned frozen `legacy` records, M0 scenario `action-transfer.duration-limit`, Task 6 definition, and Task 8 offline services.
- Produces: `pnpm m6d:characterize`, reviewed normalized fixtures, exact dual-duration/resource audit, output/trace comparison, and zero-network/zero-paid evidence.

- [ ] **Step 1: Write failing characterization contract tests**

Assert the exact scenario ID, input duration 30.9, `reference_window_seconds: 30`,
DashScope-compatible `provider_duration_seconds: 10`, reference video then
character image in the generation audit, canonical key ordering, reviewed
difference codes, manifest digests, two isolated TS runs, and no credential,
network, or paid dependency.

```ts
expect(manifest.scenarios.map(({ id }) => id)).toEqual([
  "action-transfer.duration-limit",
]);
expect(output.result).toMatchObject({
  provider_duration_seconds: 10,
  reference_window_seconds: 30,
});
expect(output.audit.video_generate.resource_ids).toEqual([
  "resource:reference-video",
  "resource:character-image",
]);
expect(manifest.network_calls).toBe(0);
expect(manifest.paid_provider_calls).toBe(0);
```

- [ ] **Step 2: Run the contract test and verify failure**

```bash
pnpm vitest run tests/contract/m6d-characterization.test.ts
```

Expected: FAIL because scripts and fixtures are missing.

- [ ] **Step 3: Implement isolated legacy source implementation baseline and TypeScript runners**

The current TypeScript runner loads the frozen M0 scenario and replays reviewed semantic
decisions: one character image, one reference video, non-empty prompt, floor and
30-second cap, verified `action_transfer` ability, API duration normalization,
and exact image/video roles. The TypeScript runner executes the real definition
with deterministic services. Normalize IDs, times, digests, and task roots
through explicit context maps. Record exactly these reviewed differences:

```json
[
  "single-resource-native-selection",
  "utility-owned-media-probe",
  "opaque-task-resources",
  "verified-action-transfer-catalog",
  "registered-external-task-recovery",
  "verified-task-owned-publication"
]
```

Run TypeScript twice in separate temporary roots and require exact normalized
output, trace, capability audit, and provider-request equality.

- [ ] **Step 4: Generate reviewed fixtures, then verify check mode**

```bash
node scripts/run-m6d-characterization.mjs --write --accept-reviewed-output
pnpm m6d:characterize
pnpm vitest run tests/contract/m6d-characterization.test.ts
```

Expected: `M6D_CHARACTERIZATION_PASS scenarios=1 network=0 paid=0`.

- [ ] **Step 5: Commit Task 10**

```bash
git add scripts/m6d scripts/run-m6d-characterization.mjs tests/fixtures/m6d tests/contract/m6d-characterization.test.ts package.json
git commit -m "test: characterize action transfer migration"
```

---

### Task 11: Electron E2E And Candidate-Bound Consolidated Gate

**Files:**
- Create: `tests/e2e/action-transfer.electron.spec.ts`
- Create: `scripts/m6d/gate.mjs`
- Create: `scripts/run-m6d-gate.mjs`
- Create: `scripts/run-m6d-production-scan.mjs`
- Create: `tests/contract/m6d-gate-runner.test.ts`
- Create: `docs/migration/m6d-completion-audit.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: Tasks 1-10, existing Playwright Electron fixtures, candidate-bound M6C gate semantics, package verification, and production scans.
- Produces: `pnpm m6d:gate` and `test-results/m6d/<candidate>/local/gate.json` with exact candidate and all local phases.

- [ ] **Step 1: Write failing Electron and gate tests**

The Electron test must cover both secure resource selections, no displayed local
name/path, exact capability choice, task start, audit proving both exact
resource identities and durations, generation cancellation, Utility crash then
resume without duplicate accepted work, final playback, one visible window,
and one shared activity surface. Capture 1280x800 and 390x844 screenshots and
assert no horizontal overflow, overlap, blank main region, clipped source
control, hidden prompt, inaccessible command, or nested window.

The gate contract must reject dirty worktrees, bind a 40-character commit, stop
on first failure, avoid `gh`, push, and workflow dispatch, and run these exact
phases:

```ts
expect(M6D_GATE_PHASES.map(({ id }) => id)).toEqual([
  "formatting",
  "typecheck",
  "full-vitest",
  "characterization-repeats",
  "media-fixtures",
  "templates",
  "build",
  "visual",
  "electron-e2e",
  "production-scan",
  "package-smoke",
  "pnpm-check",
]);
```

- [ ] **Step 2: Run focused E2E and gate contracts to verify failure**

```bash
pnpm playwright test tests/e2e/action-transfer.electron.spec.ts
pnpm vitest run tests/contract/m6d-gate-runner.test.ts
```

Expected: FAIL because the E2E route and M6D gate do not exist.

- [ ] **Step 3: Implement E2E coverage, production scan, audit, and gate**

Use no shell in the gate process runner. Write evidence atomically with mode
`0600`. Inspect `git rev-parse --verify HEAD` and
`git status --porcelain=v1 --untracked-files=all` before any phase. Default
evidence path is:

```ts
resolve(repositoryRoot, "test-results", "m6d", candidate, "local", "gate.json")
```

The production scan rejects Action Transfer fixture markers, deterministic
providers, and legacy-source runtime imports from packaged execution. It statically
proves fixture mode is false in production registration and composes the
existing M5E/M6B/M6C secret, URL, fixture, and legacy source implementation scans.

- [ ] **Step 4: Run focused E2E, gate contracts, production scan, and typecheck**

```bash
pnpm build
pnpm playwright test tests/e2e/action-transfer.electron.spec.ts
pnpm vitest run tests/contract/m6d-gate-runner.test.ts
node scripts/run-m6d-production-scan.mjs
pnpm typecheck
```

Expected: success/cancel/recovery E2E passes, production scan prints
`M6D_PRODUCTION_SCAN_PASS`, gate contract passes, and typecheck passes.

- [ ] **Step 5: Review and commit the clean candidate**

```bash
git diff --check
git status --short
git add tests/e2e/action-transfer.electron.spec.ts scripts/m6d/gate.mjs scripts/run-m6d-gate.mjs scripts/run-m6d-production-scan.mjs tests/contract/m6d-gate-runner.test.ts docs/migration/m6d-completion-audit.md package.json
git commit -m "test: add m6d local completion gate"
```

Expected: clean committed candidate. Do not amend earlier task commits merely to
reduce commit count.

- [ ] **Step 6: Run the one consolidated local gate**

```bash
pnpm m6d:gate
```

Expected: `M6D_GATE_LOCAL_PASS phases=12`. Verify evidence `candidate` equals
`git rev-parse HEAD`, all phases are `PASS`, evidence mode is `0600`, and
`git status --short` is empty. Do not push or trigger remote CI.

- [ ] **Step 7: Record completion and next stage**

Update the active plan only after Step 6 evidence passes: mark M6D and M6
locally complete, keep the overall migration in progress, and set M7 Desktop UI
and Data Migration as the next task. Report the exact commit and evidence path.

---

## Completion Audit

Before claiming M6D complete, verify all of these against current-state evidence:

- [ ] `action-transfer@1.0.0` is registered in production and offline fixture modes.
- [ ] Exactly one task-owned character image and one distinct task-owned reference video enter generation.
- [ ] Utility probes the real video and proves `min(floor(duration), 30)` without trusting Renderer input.
- [ ] Output and checkpoints distinguish reference-window and provider-request durations.
- [ ] Direct eligibility uses exact roles and a valid whole-second duration policy; I2V, R2V, T2V, extra roles, and ambiguous policies are excluded.
- [ ] `af-scail` is video-classified but remains mapping-required; only canonical ready `af-` workflows are selectable.
- [ ] Characterization covers `action-transfer.duration-limit` twice with exact `30.9 -> 30 -> 10`, zero network calls, and zero paid calls.
- [ ] Direct and workflow execution share one strict output and recovery contract.
- [ ] The pipeline has no Agent, Memory, RAG, Tool, or Skill dependency and remains independently invocable.
- [ ] Cancellation and resume do not duplicate registered external work.
- [ ] Playback authorization accepts only the exact final Action Transfer artifact.
- [ ] Transfer UI is one-page, compact, responsive, path-free, and shares one task activity surface.
- [ ] Production sources contain no legacy-source runtime or fixture-provider path.
- [ ] `pnpm-workspace.yaml` still allows only `electron`, `electron-winstaller`, and `esbuild` builds.
- [ ] Candidate-bound local evidence contains all 12 passing phases.
- [ ] The candidate is clean and no remote CI was dispatched.
