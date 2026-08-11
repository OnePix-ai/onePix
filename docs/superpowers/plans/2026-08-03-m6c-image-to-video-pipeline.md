# M6C Image-to-Video Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver `image-to-video@1.0.0` as a deterministic pure JS/TS pipeline that preserves first-image-only compatibility, exposes exact I2V capabilities, provides a compact Motion task route, and produces candidate-bound local evidence.

**Architecture:** Add strict application and pipeline contracts, derive a renderer-safe I2V catalog from immutable direct-media bindings and ready workflow bundles, and keep generation, publication, cancellation, and recovery in Utility. The renderer prepares one task, imports an ordered image set, submits one strict request, and reuses the existing task activity surface.

**Tech Stack:** TypeScript, Zod, Vitest, Electron 43, React 19, pnpm 11, FFmpeg/FFprobe, Playwright.

## Global Constraints

- Node.js must remain `>=24 <26`; pnpm must remain `>=11 <12`.
- `pnpm-workspace.yaml` `allowBuilds` must contain only `electron`, `electron-winstaller`, and `esbuild`.
- Add no runtime dependency unless an existing package or Node API cannot satisfy the requirement.
- Pipeline identity is exactly `image-to-video@1.0.0`; every public schema is strict and versioned.
- Accept one to sixteen ordered, distinct, task-owned images; every item must resolve as PNG, JPEG, or WebP, and only index zero may enter provider or workflow input.
- Require a trimmed non-empty prompt of at most 20,000 Unicode code points.
- Direct selections must be enabled, verified, video-capable, and backed by an exact binding with `first_frame` and without `reference_image`, `reference_video`, or `reference_audio`.
- Workflow selections must be ready, video-capable, use an `i2v-` identity, bind one image and one prompt, and declare exactly one video output.
- Renderer, IPC, traces, checkpoints, and metadata may not expose secrets, provider payloads, remote URLs, raw bytes, file handles, absolute paths, or external task references.
- The deterministic pipeline may not import Agent, Memory, RAG, Tool, or Skill modules; those layers may invoke it only through its strict request boundary.
- UI follows the current Codex-like workbench: compact, direct, single-page, no wizard, modal, nested card, nested window, image gallery, or secondary progress surface.
- Use TDD for every behavior change and commit after each task's focused tests pass.
- Run targeted local suites during implementation. Run one consolidated M6C local gate only after Task 11 is committed.
- Do not push or dispatch GitHub Actions until the centralized migration checkpoint after all local migration stages.

---

### Task 1: Strict Image-to-Video Application Contract

**Files:**
- Create: `packages/application/src/image-to-video/contracts.ts`
- Create: `packages/application/src/image-to-video/defaults.ts`
- Create: `packages/application/src/image-to-video/index.ts`
- Modify: `packages/application/src/index.ts`
- Create: `packages/application/test/image-to-video-contracts.test.ts`

**Interfaces:**
- Consumes: `CapabilitySelection`, `ResourceRef`, `capabilitySelectionSchema`, and `standardSafeJsonRecordSchema`.
- Produces: `imageToVideoDraftInputSchema`, `imageToVideoInputSchema`, `ImageToVideoInputV1`, and `createImageToVideoInput()`.

- [ ] **Step 1: Write failing contract and normalization tests**

Cover one image, sixteen images, stable order, first image retention, outer
prompt trimming, 20,000-code-point maximum, empty prompt, duplicate IDs,
cross-task resources, zero/seventeen images, unknown keys, invalid selection,
parameter JSON bounds, fixed nominal dimensions, and deep freezing.

```ts
const input = createImageToVideoInput({
  images: [FIRST_IMAGE, IGNORED_IMAGE],
  parameters: {},
  prompt: "  Slow camera push-in  ",
  schema_version: 1,
  selection: { model_id: "wan2.7-i2v-2026-04-25", provider_id: "dashscope" },
});

expect(input).toEqual({
  height: 720,
  images: [FIRST_IMAGE, IGNORED_IMAGE],
  parameters: {},
  prompt: "Slow camera push-in",
  schema_version: 1,
  selection: { model_id: "wan2.7-i2v-2026-04-25", provider_id: "dashscope" },
  width: 1280,
});
expect(Object.isFrozen(input.images)).toBe(true);
```

- [ ] **Step 2: Run the contract test and confirm the intended red state**

```bash
pnpm vitest run packages/application/test/image-to-video-contracts.test.ts
```

Expected: FAIL because the Image-to-Video module and exports do not exist.

- [ ] **Step 3: Implement strict draft, normalized schema, and defaults**

Use this normalized shape:

```ts
export const imageToVideoInputSchema = z.object({
  height: z.literal(720),
  images: z.array(resourceRefSchema).min(1).max(16),
  parameters: standardSafeJsonRecordSchema,
  prompt: normalizedMotionPromptSchema,
  schema_version: z.literal(1),
  selection: capabilitySelectionSchema,
  width: z.literal(1280),
}).strict().superRefine(assertOrderedImageOwnershipAndDistinctness);
```

`createImageToVideoInput()` trims only outer prompt whitespace, supplies `{}`
parameters plus 1280x720 nominal dimensions, preserves image order, parses the
strict normalized schema, and recursively freezes the result. Distinctness is
by resource ID; every image must have the same task ID as index zero.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/application/test/image-to-video-contracts.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 1**

```bash
git add packages/application/src/image-to-video packages/application/src/index.ts packages/application/test/image-to-video-contracts.test.ts
git commit -m "feat: add image to video application contract"
```

---

### Task 2: Exact I2V Capability Catalog

**Files:**
- Create: `packages/contracts/src/image-to-video.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `packages/contracts/test/utility.test.ts`
- Modify: `packages/model-ports/src/provider/registry.ts`
- Modify: `packages/provider-adapters/src/core/registry.ts`
- Modify: `packages/provider-adapters/test/registry.test.ts`
- Create: `apps/desktop/src/utility/provider/image-to-video-catalog.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/provider/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/provider-utility-client.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/test/utility-provider-host.test.ts`
- Modify: `apps/desktop/test/provider-utility-client.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: immutable `ProviderRegistrySnapshot`, verified direct-media protocol bindings, `UtilityWorkflowCatalog`, and `CapabilitySelection`.
- Produces: `imageToVideoCapabilityEntrySchema`, `ImageToVideoCapabilityEntry`, `ProviderRegistrySnapshot.videoInputRoles()`, Utility command `provider.i2v-catalog`, IPC channel `provider:i2v-catalog`, and `window.onePix.providers.i2vCatalog()`.

- [ ] **Step 1: Write failing registry, catalog, Utility, IPC, and preload tests**

Prove that exact roles are returned only for an enabled verified direct model.
Accept `wan2.6-i2v`, `wan2.7-i2v-2026-04-25`, Ark first-frame video, and Kling
image-video registrations. Reject DashScope R2V, T2V, video-edit, disabled or
unverified models, forged versions, missing bindings, and workflow-bearing
direct selections.

For workflows, accept only a ready `i2v-` descriptor whose bundle has one
canonical image resource input, one canonical prompt parameter input, and one
video output. Reject `mapping-required`, generic `video-` workflows, extra
resource inputs, missing prompt, image/audio output, and multiple outputs.

```ts
expect(await host.listImageToVideoCapabilities()).toEqual([
  {
    display_name: "wan2.7-i2v-2026-04-25 (DashScope Direct Media)",
    selection: {
      model_id: "wan2.7-i2v-2026-04-25",
      provider_id: "dashscope",
    },
    source: "direct",
  },
]);
```

Assert deterministic sorting, strict renderer-safe fields, request/response
validation, stale Utility events, and no workflow graph, endpoint, profile ID,
binding digest, or credential leakage.

- [ ] **Step 2: Run focused tests and verify missing-contract failures**

```bash
pnpm vitest run packages/provider-adapters/test/registry.test.ts packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because the role query, catalog schema, commands, and API do not
exist.

- [ ] **Step 3: Implement the exact direct-role query and shared catalog schema**

Add this model-port method:

```ts
videoInputRoles(
  selection: CapabilitySelection,
): readonly VideoGenerationInput["kind"][];
```

The immutable registry method must use the already verified direct-media
binding selected by exact provider/model/version identity, pass the same
`canResolveCapability(..., "video", ...)` readiness check as `resolveVideo()`,
and return a frozen role array without creating an adapter or performing I/O.

Define the renderer-safe entry:

```ts
export const imageToVideoCapabilityEntrySchema = z.object({
  display_name: z.string().min(1).max(256),
  selection: generationCapabilitySelectionSchema,
  source: z.enum(["direct", "workflow"]),
}).strict().superRefine(assertSourceMatchesWorkflowIdentity);
```

`source: "direct"` rejects `workflow_id`; `source: "workflow"` requires it.

- [ ] **Step 4: Implement Utility catalog derivation and both transport hops**

Use this fail-closed direct predicate:

```ts
export function isFirstFrameImageToVideoRoles(
  roles: readonly VideoGenerationInput["kind"][],
): boolean {
  return roles.includes("first_frame") &&
    !roles.some((role) => [
      "reference_audio",
      "reference_image",
      "reference_video",
    ].includes(role));
}
```

Inspect validated ComfyUI and RunningHub bundles, not raw JSON or model names.
Add strict Utility request/result variants, client correlation, the IPC channel,
and the preload method. Main forwards the sanitized array unchanged after
schema validation.

- [ ] **Step 5: Run focused tests and typecheck**

```bash
pnpm vitest run packages/provider-adapters/test/registry.test.ts packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
pnpm typecheck
```

Expected: PASS with no network access.

- [ ] **Step 6: Commit Task 2**

```bash
git add packages/contracts packages/model-ports/src/provider/registry.ts packages/provider-adapters/src/core/registry.ts packages/provider-adapters/test/registry.test.ts apps/desktop/src/utility/provider apps/desktop/src/utility/runtime.ts apps/desktop/src/main apps/desktop/src/preload apps/desktop/test
git commit -m "feat: expose exact image to video capabilities"
```

---

### Task 3: Secure Ordered Image Import And Start Authorization

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `apps/desktop/src/main/resource-import-service.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/test/resource-import-service.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: Task 1 `imageToVideoInputSchema` and existing prepared-task resource tracking.
- Produces: `window.onePix.resource.selectImages(taskId)` returning one to sixteen ordered images or `{}` on cancellation; exact Image-to-Video start authorization.

- [ ] **Step 1: Write failing image-only picker and authorization tests**

Assert one native picker with ordered multi-selection and only JPG/JPEG/PNG/WebP
filters. Cover one and sixteen imports, seventeen paths, cancellation, partial
failure file-handle cleanup, videos/audio, symlinks, directories, TOCTOU
replacement, duplicate stable files, and unchanged order. Assert start rejects
any resource not selected for the prepared task, including ignored positions
after index zero.

```ts
expect(dialog.options).toEqual({
  filters: [{ extensions: ["jpg", "jpeg", "png", "webp"], name: "Images" }],
  properties: ["openFile", "multiSelections"],
});
expect(await service.selectImages(TASK_ID)).toEqual({
  images: [
    { display_name: "first.png", resource: FIRST_IMAGE },
    { display_name: "ignored.webp", resource: IGNORED_IMAGE },
  ],
});
```

- [ ] **Step 2: Run focused tests and confirm failure**

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because `resource:select-images` and I2V authorization are absent.

- [ ] **Step 3: Add the narrow image-only import boundary**

Add `resourceSelectImages: "resource:select-images"` with a strict response
containing `images` length 1..16. Reuse the stable regular-file opening and
task-resource publication code from `selectAssets()`, but parameterize allowed
kinds before publication so videos are never imported by this route. Preserve
dialog order, close every opened handle on failure, return no partial renderer
result, and add no resource to the prepared-task authorization ledger until the
complete batch succeeds.

In `#validatePreparedPipelineRequest`, parse exact
`image-to-video@1.0.0` input and authorize every `images` entry by full resource
identity. Reject other versions and any resource omitted from the prepared task
ledger.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add packages/contracts apps/desktop/src/main/resource-import-service.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/preload/api.ts apps/desktop/test
git commit -m "feat: add secure ordered image import"
```

---

### Task 4: Pipeline State, Services, Output, And Progress

**Files:**
- Create: `packages/pipelines/src/image-to-video/contracts.ts`
- Create: `packages/pipelines/src/image-to-video/services.ts`
- Create: `packages/pipelines/src/image-to-video/progress.ts`
- Create: `packages/pipelines/src/image-to-video/steps/state.ts`
- Create: `packages/pipelines/src/image-to-video/index.ts`
- Modify: `packages/pipelines/src/index.ts`
- Create: `packages/pipelines/test/image-to-video-contracts.test.ts`

**Interfaces:**
- Consumes: `ImageToVideoInputV1`, `CapabilitySelection`, `ArtifactRef`, `ResourceRef`, `NormalizedProbe`, `PipelineStepRuntime`, and existing Standard workspace/persistence types.
- Produces: `ImageToVideoResolvedCapability`, `ImageToVideoContextV1`, `imageToVideoContextSchema`, `imageToVideoOutputSchema`, `ImageToVideoServices`, `imageToVideoProgress`, deterministic intended final identity, and state parsers used by Tasks 5-7.

- [ ] **Step 1: Write failing context, output, service-shape, and progress tests**

Test strict initial state, exact checkpoints, task ownership, first resource
identity, selected/ignored counts, resolved capability identity, candidate and
final video kinds, deterministic final path, positive probe duration, ordered
warning bounds, output rejection before finalization, and deep freezing.

```ts
expect(imageToVideoProgress).toEqual({
  finalize: [95, 100],
  generate_video: [20, 85],
  resolve_capability: [10, 20],
  setup_environment: [0, 10],
  verify_and_publish: [85, 95],
});
```

- [ ] **Step 2: Run the contract test and confirm missing-module failure**

```bash
pnpm vitest run packages/pipelines/test/image-to-video-contracts.test.ts
```

Expected: FAIL because the pipeline module does not exist.

- [ ] **Step 3: Implement strict state and focused service ports**

Define these semantic operations:

```ts
export interface ImageToVideoServices {
  readonly capabilities: {
    resolve(request: ImageToVideoCapabilityResolveRequest,
      signal: AbortSignal): Promise<ImageToVideoResolvedCapability>;
  };
  readonly clock: Clock;
  readonly generation: {
    generate(request: ImageToVideoGenerationRequest, signal: AbortSignal,
      runtime: PipelineStepRuntime): Promise<ArtifactRef>;
  };
  readonly media: {
    assertImage(request: ImageToVideoImageCheckRequest,
      signal: AbortSignal): Promise<void>;
    publishFinal(request: ImageToVideoPublicationRequest,
      signal: AbortSignal): Promise<ImageToVideoMeasuredPublishedVideo>;
  };
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
  readonly workspace: StandardWorkspacePort;
}
```

`ImageToVideoResolvedCapability` is strict `{ selection, source }`, where source
is `direct` or `workflow`; it deliberately excludes renderer display text.
Context checkpoints are exactly `0`, `10`, `20`, `85`, `95`, and `100`.
Create intended `art_000000000000000000000000vi` at
`video/final.mp4`. Keep the generated candidate artifact separate from the
final measured publication. Use one state parser per transition; no step mutates
context in place.

- [ ] **Step 4: Run the contract test and typecheck**

```bash
pnpm vitest run packages/pipelines/test/image-to-video-contracts.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 4**

```bash
git add packages/pipelines/src/image-to-video packages/pipelines/src/index.ts packages/pipelines/test/image-to-video-contracts.test.ts
git commit -m "feat: define image to video pipeline state"
```

---

### Task 5: Environment Setup And Capability Resolution

**Files:**
- Create: `packages/pipelines/src/image-to-video/steps/setup-environment.ts`
- Create: `packages/pipelines/src/image-to-video/steps/resolve-capability.ts`
- Create: `packages/pipelines/src/image-to-video/steps/index.ts`
- Create: `packages/pipelines/test/image-to-video-planning.test.ts`

**Interfaces:**
- Consumes: Task 4 state parsers, `ImageToVideoServices.workspace`, `media.assertImage()`, and `capabilities.resolve()`.
- Produces: `setupImageToVideoEnvironment`, `resolveImageToVideoCapability`, exact intended output state, and a pinned source/selection capability identity.

- [ ] **Step 1: Write failing setup and capability tests**

Cover workspace preparation, image checks in exact order, checking all ignored
items, cancellation during any image check, wrong media kind, task mismatch,
intended identity, direct and workflow resolution, stale/forged selection,
resolver output mismatch, and no generation call.

```ts
await setupImageToVideoEnvironment.run(contextWithImages([
  FIRST_IMAGE,
  IGNORED_IMAGE,
]), runtime);

expect(media.assertImage.mock.calls.map(([request]) => request.resource)).toEqual([
  FIRST_IMAGE,
  IGNORED_IMAGE,
]);
```

- [ ] **Step 2: Run the focused test and verify failure**

```bash
pnpm vitest run packages/pipelines/test/image-to-video-planning.test.ts
```

Expected: FAIL because both steps are missing.

- [ ] **Step 3: Implement deterministic setup and exact resolution**

Setup prepares `workspaces/<task_id>`, validates every image through the media
port in input order, and creates the intended final identity exactly once.
Capability resolution sends only the pinned selection. Require returned source
kind and selection to match exactly; a workflow entry must preserve its exact
workflow ID, and a direct entry must have no workflow ID.

```ts
const resolved = await services.capabilities.resolve({
  selection: context.input.selection,
  task_id: context.task_id,
}, signal);
```

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/pipelines/test/image-to-video-contracts.test.ts packages/pipelines/test/image-to-video-planning.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 5**

```bash
git add packages/pipelines/src/image-to-video packages/pipelines/test/image-to-video-planning.test.ts
git commit -m "feat: resolve image to video execution"
```

---

### Task 6: Generation, Publication, Finalization, And Definition

**Files:**
- Create: `packages/pipelines/src/image-to-video/steps/generate-video.ts`
- Create: `packages/pipelines/src/image-to-video/steps/verify-and-publish.ts`
- Create: `packages/pipelines/src/image-to-video/steps/finalize.ts`
- Create: `packages/pipelines/src/image-to-video/definition.ts`
- Modify: `packages/pipelines/src/image-to-video/steps/index.ts`
- Modify: `packages/pipelines/src/image-to-video/index.ts`
- Create: `packages/pipelines/test/image-to-video-generation.test.ts`
- Create: `packages/pipelines/test/image-to-video-definition.test.ts`

**Interfaces:**
- Consumes: verified setup/capability state and Task 4 service ports.
- Produces: `createImageToVideoDefinition()`, strict final output, five exact step identities, and snapshot-bound trace metadata.

- [ ] **Step 1: Write failing generation, publication, persistence, and definition tests**

Test that `generation.generate()` receives only `images[0]`, never later refs,
and receives exact prompt, dimensions, parameters, selection, and task ID.
Cover direct/workflow capability parity, cancellation, wrong candidate task or
kind, exact intended publication, mismatched path/digest/size/probe, resume
without duplicate generation, metadata warning downgrade, non-persistence
failure propagation, step order, and strict definition identity.

```ts
expect(generation.generate).toHaveBeenCalledWith(expect.objectContaining({
  first_frame: FIRST_IMAGE,
  prompt: "Slow camera push-in",
}), expect.any(AbortSignal), expect.any(Object));
expect(JSON.stringify(generation.generate.mock.calls)).not.toContain(IGNORED_IMAGE.id);

expect(createImageToVideoDefinition().steps.map(({ id }) => id)).toEqual([
  "setup_environment",
  "resolve_capability",
  "generate_video",
  "verify_and_publish",
  "finalize",
]);
```

- [ ] **Step 2: Run the tests and verify failure**

```bash
pnpm vitest run packages/pipelines/test/image-to-video-generation.test.ts packages/pipelines/test/image-to-video-definition.test.ts
```

Expected: FAIL because final steps and definition are missing.

- [ ] **Step 3: Implement first-only generation and exact publication**

Generation constructs one semantic request from `context.input.images[0]` and
does not iterate or copy the remaining array. Verification passes the candidate
plus deterministic intended identity to `media.publishFinal()` and then checks
task, artifact ID, video kind, path, digest, size, and positive normalized
probe. Finalization returns:

```ts
{
  final_video,
  first_image: input.images[0],
  ignored_image_count: input.images.length - 1,
  pipeline: { id: "image-to-video", version: "1.0.0" },
  prompt: input.prompt,
  schema_version: 1,
  selected_image_count: input.images.length,
  selection: input.selection,
  task_id,
  warnings,
}
```

Convert only metadata save failure into
`{ code: "PERSISTENCE_WARNING", message: "Image-to-Video metadata could not be saved", retryable: false }`.

- [ ] **Step 4: Run all Image-to-Video pipeline tests and typecheck**

```bash
pnpm vitest run packages/pipelines/test/image-to-video-*.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 6**

```bash
git add packages/pipelines/src/image-to-video packages/pipelines/test/image-to-video-*.test.ts
git commit -m "feat: complete image to video pipeline"
```

---

### Task 7: Production Utility Services And Recovery

**Files:**
- Create: `apps/desktop/src/utility/image-to-video/services.ts`
- Create: `apps/desktop/test/image-to-video-services.test.ts`

**Interfaces:**
- Consumes: `UtilityStandardTaskServiceFactory`, `ProviderRegistryLease`, Task 2 catalog resolution, Task 6 `ImageToVideoServices`, Standard artifact publication, direct-media recovery, and workflow external-task registration.
- Produces: `createUtilityImageToVideoTaskServiceFactory()` returning a snapshot-bound definition and services.

- [ ] **Step 1: Write failing production-service tests**

Cover all image media checks, exact direct first-frame request, direct R2V/T2V
rejection, exact workflow resources/parameters, no ignored resource upload,
submission registration before collect, recovery from registered external ref,
direct-media recovery after Utility restart, cancellation before/after submit,
unsupported remote cancel, exactly one video result, wrong-kind/extra result,
republish identity, probe mismatch, stale snapshot, and sanitized provider
failure mapping.

```ts
expect(video.generate).toHaveBeenCalledWith(expect.objectContaining({
  inputs: [{ kind: "first_frame", resource: FIRST_IMAGE }],
  prompt: "Slow camera push-in",
}), expect.any(AbortSignal));

expect(workflow.submit).toHaveBeenCalledWith(expect.objectContaining({
  artifacts: [],
  parameters: expect.objectContaining({ operation: "video", prompt: "Slow camera push-in" }),
  resources: [FIRST_IMAGE],
}), expect.any(AbortSignal));
```

- [ ] **Step 2: Run the service test and verify failure**

```bash
pnpm vitest run apps/desktop/test/image-to-video-services.test.ts
```

Expected: FAIL because the service factory is absent.

- [ ] **Step 3: Implement the snapshot-bound production factory**

Return this exact task context:

```ts
export interface UtilityImageToVideoTaskContext {
  readonly definition: ImageToVideoDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: ImageToVideoServices;
  readonly snapshot: ProviderConfigSnapshot;
}
```

Use `standardTaskServices.create(lease)` for provider and publication bridges.
Resolve capability against the same lease and validated Utility workflow
catalog, then strip renderer display text before returning strict
`{ selection, source }`. A direct route calls
`standard.assets.generateVideo()` with exactly one
`first_frame`. A workflow route submits exactly one resource, persists the
submission through `PipelineStepRuntime.registerExternalTask()` before collect,
and reuses `runtime.externalTaskRef("image-to-video.video")` on resume. Return a
candidate artifact from generation; `publishFinal()` republishes and probes it
under the exact intended identity.

- [ ] **Step 4: Run focused services, registry tests, and typecheck**

```bash
pnpm vitest run apps/desktop/test/image-to-video-services.test.ts apps/desktop/test/standard-services.test.ts packages/provider-adapters/test/registry.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 7**

```bash
git add apps/desktop/src/utility/image-to-video apps/desktop/test/image-to-video-services.test.ts
git commit -m "feat: wire image to video provider services"
```

---

### Task 8: Utility Registration, Offline Fixture, Output, And Playback

**Files:**
- Create: `apps/desktop/src/utility/image-to-video/fixture-services.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/test/utility-runtime.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Create: `apps/desktop/test/image-to-video-fixture-services.test.ts`

**Interfaces:**
- Consumes: Task 6 definition/output and Task 7 production factory.
- Produces: production `providerTasks` registration, deterministic offline `localTasks` registration, fixture-only I2V catalog entry, capability audit, and exact final-video playback authorization.

- [ ] **Step 1: Write failing registration, fixture, and output tests**

Assert start/resume resolves exact `image-to-video@1.0.0`, rejects other
versions, uses the same fixture services after interruption, validates all
selected images, records exactly one `video.generate` operation with
`network:false` and `paid:false`, records only the first resource in its request
audit, and authorizes only the exact final I2V video.

```ts
expect(capabilityAudit).toEqual([
  expect.objectContaining({
    network: false,
    operation: "video.generate",
    paid: false,
  }),
]);
expect(capabilityAudit[0]?.resource_ids).toEqual([FIRST_IMAGE.id]);
```

- [ ] **Step 2: Run focused tests and verify failure**

```bash
pnpm vitest run apps/desktop/test/image-to-video-fixture-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/ipc-handlers.test.ts
```

Expected: FAIL because registration, fixture services, fixture catalog, and
output parsing are absent.

- [ ] **Step 3: Implement production and deterministic fixture registration**

Production registration calls `createUtilityImageToVideoTaskServiceFactory()`.
Fixture registration returns `createImageToVideoDefinition()` plus services
that validate reviewed image fixture bytes, emit one deterministic candidate
video, republish it exactly, and use a cancellable
`[onepix-fixture-delay-once]` marker during generation for cancel/crash E2E.
Only when fixture mode is explicitly active, return this validated catalog
entry:

```ts
{
  display_name: "Offline Image-to-Video",
  selection: { model_id: "fixture-i2v", provider_id: "fixture" },
  source: "direct",
}
```

Extend Main diagnostic parsing and the playable output union with
`imageToVideoInputSchema` and `imageToVideoOutputSchema`. Preserve the common
exact task/digest/size/final-item authorization checks.

- [ ] **Step 4: Run focused tests, typecheck, and production scan**

```bash
pnpm vitest run apps/desktop/test/image-to-video-fixture-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/ipc-handlers.test.ts
pnpm typecheck
node scripts/run-m6b-production-scan.mjs
```

Expected: PASS; the existing production scan still finds no fixture capability
in packaged execution.

- [ ] **Step 5: Commit Task 8**

```bash
git add apps/desktop/src/utility apps/desktop/src/main apps/desktop/test
git commit -m "feat: register image to video desktop runtime"
```

---

### Task 9: Codex-Style Motion Task Form

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/image-to-video-request.ts`
- Create: `apps/desktop/src/renderer/src/features/tasks/ImageToVideoForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Create: `apps/desktop/test/image-to-video-request.test.ts`
- Modify: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- Consumes: `window.onePix.resource.selectImages()`, `window.onePix.providers.i2vCatalog()`, `createImageToVideoInput()`, existing task prepare/start/subscribe/cancel/resume, and `TaskActivity`.
- Produces: a `Motion` source option and one-page Image-to-Video form submitting exact `image-to-video@1.0.0` requests.

- [ ] **Step 1: Write failing request-builder and renderer tests**

Test exact pipeline identity, catalog load and refresh, deterministic first
eligible selection, image count, explicit first-image note, prompt validation,
empty capability state, import cancellation, replacement of prior selection,
preparation recovery, start double-click guard, source lock while active,
shared cancel/resume, no gallery/modal/nested card, and no visible absolute path.

```tsx
await user.click(screen.getByRole("button", { name: "Motion" }));
await user.click(screen.getByRole("button", { name: "Select images" }));
expect(screen.getByText("2 images selected")).toBeVisible();
expect(screen.getByText("First image will be used")).toBeVisible();
await user.type(screen.getByLabelText("Motion prompt"), "Slow camera push-in");
await user.click(screen.getByRole("button", { name: "Create video" }));

expect(api.task.start).toHaveBeenCalledWith(expect.any(String),
  expect.objectContaining({
    pipeline_id: "image-to-video",
    pipeline_version: "1.0.0",
  }));
```

- [ ] **Step 2: Run renderer tests and verify failure**

```bash
pnpm vitest run apps/desktop/test/image-to-video-request.test.ts apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL because the Motion route and form do not exist.

- [ ] **Step 3: Implement the compact continuous route**

Use Lucide `Clapperboard`, `Images`, and `Play` icons. Add `Motion` to the
existing source segmented control. The unframed form contains one image import
row, count plus first-image note, motion prompt textarea, capability select, one
error line, and one Create video button. Keep the select disabled with
`No Image-to-Video capability available` when the catalog is empty. Reuse the
parent's single `TaskActivity`; do not add local progress UI.

The request builder must call:

```ts
pipelineRequestSchema.parse({
  input: createImageToVideoInput({
    images,
    parameters: {},
    prompt,
    schema_version: 1,
    selection,
  }),
  pipeline_id: "image-to-video",
  pipeline_version: "1.0.0",
  schema_version: 1,
});
```

Make the four-option source control stable at 1280x800 and 390x844. Permit
label wrapping without horizontal overflow or control-height jumps.

- [ ] **Step 4: Run renderer tests, layout tests, typecheck, and build**

```bash
pnpm vitest run apps/desktop/test/image-to-video-request.test.ts apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
pnpm typecheck
pnpm build
```

Expected: PASS.

- [ ] **Step 5: Commit Task 9**

```bash
git add apps/desktop/src/renderer apps/desktop/test
git commit -m "feat: add image to video motion workflow"
```

---

### Task 10: legacy source implementation Characterization And Offline Repeatability

**Files:**
- Create: `scripts/m6c/image-to-video-characterization.mjs`
- Create: `scripts/m6c/run-image-to-video-typescript.mjs`
- Use: current Node/TypeScript M6C characterization runner
- Create: `scripts/run-m6c-characterization.mjs`
- Create: `tests/fixtures/m6c/i2v.first-image-only.input.json`
- Create: `tests/fixtures/m6c/i2v.first-image-only.output.json`
- Create: `tests/fixtures/m6c/security-differences.json`
- Create: `tests/fixtures/m6c/manifest.json`
- Create: `tests/contract/m6c-characterization.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: repository-owned frozen `legacy` records, M0 scenario `i2v.first-image-only`, Task 6 definition, and Task 8 offline services.
- Produces: `pnpm m6c:characterize`, reviewed normalized fixtures, exact first-only request audit, output/trace comparison, and zero-network/zero-paid evidence.

- [ ] **Step 1: Write failing characterization contract tests**

Assert the exact scenario ID, ordered two-image input, first resource in the
provider audit, complete absence of the second resource from provider/workflow
requests, canonical key ordering, reviewed difference codes, manifest digests,
two isolated TS runs, and no credential or network dependency.

```ts
expect(manifest.scenarios.map(({ id }) => id)).toEqual([
  "i2v.first-image-only",
]);
expect(manifest.network_calls).toBe(0);
expect(manifest.paid_provider_calls).toBe(0);
expect(output.audit.video_generate.resource_ids).toEqual(["resource:first"]);
```

- [ ] **Step 2: Run the contract test and verify failure**

```bash
pnpm vitest run tests/contract/m6c-characterization.test.ts
```

Expected: FAIL because scripts and fixtures are missing.

- [ ] **Step 3: Implement isolated legacy source implementation baseline and TypeScript runners**

The current TypeScript runner replays frozen legacy semantic decisions: one or more images,
non-empty prompt, source selection, capability `first_frame_i2v`, and only index
zero passed to generation. The TS runner executes the real definition with
deterministic services. Normalize IDs, times, digests, and task roots through
explicit context maps. Record exactly these reviewed differences:

```json
[
  "explicit-first-image-disclosure",
  "opaque-task-resources",
  "verified-semantic-i2v-catalog",
  "registered-external-task-recovery",
  "verified-task-owned-publication"
]
```

Run TypeScript twice in separate temporary roots and require exact normalized
output, trace, and provider-request equality.

- [ ] **Step 4: Generate reviewed fixtures, then verify check mode**

```bash
node scripts/run-m6c-characterization.mjs --write --accept-reviewed-output
pnpm m6c:characterize
pnpm vitest run tests/contract/m6c-characterization.test.ts
```

Expected: `M6C_CHARACTERIZATION_PASS scenarios=1 network=0 paid=0`.

- [ ] **Step 5: Commit Task 10**

```bash
git add scripts/m6c scripts/run-m6c-characterization.mjs tests/fixtures/m6c tests/contract/m6c-characterization.test.ts package.json
git commit -m "test: characterize image to video migration"
```

---

### Task 11: Electron E2E And Candidate-Bound Consolidated Gate

**Files:**
- Create: `tests/e2e/image-to-video.electron.spec.ts`
- Create: `scripts/m6c/gate.mjs`
- Create: `scripts/run-m6c-gate.mjs`
- Create: `scripts/run-m6c-production-scan.mjs`
- Create: `tests/contract/m6c-gate-runner.test.ts`
- Create: `docs/migration/m6c-completion-audit.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: Tasks 1-10, existing Playwright Electron fixtures, candidate-bound M6B gate semantics, package verification, and production scans.
- Produces: `pnpm m6c:gate` and `test-results/m6c/<candidate>/local/gate.json` with exact candidate and all local phases.

- [ ] **Step 1: Write failing Electron and gate tests**

The Electron test must cover two-image first-only success, visible compatibility
note, exact capability choice, audit proving only the first resource, generation
cancellation, Utility crash then resume without duplicate accepted work, final
playback, one visible window, and no visible absolute path. Capture 1280x800 and
390x844 screenshots and assert no horizontal overflow, overlap, blank main
region, clipped source control, clipped prompt, or inaccessible action.

The gate contract must reject dirty worktrees, bind a 40-character commit, stop
on first failure, avoid `gh`, push, and workflow dispatch, and run these exact
phases:

```ts
expect(M6C_GATE_PHASES.map(({ id }) => id)).toEqual([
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
pnpm playwright test tests/e2e/image-to-video.electron.spec.ts
pnpm vitest run tests/contract/m6c-gate-runner.test.ts
```

Expected: FAIL because the E2E route and M6C gate do not exist.

- [ ] **Step 3: Implement E2E coverage, production scan, audit, and gate**

Use no shell in the gate process runner. Write evidence atomically with mode
`0600`. Inspect `git rev-parse --verify HEAD` and
`git status --porcelain=v1 --untracked-files=all` before any phase. Default
evidence path is:

```ts
resolve(repositoryRoot, "test-results", "m6c", candidate, "local", "gate.json")
```

The production scan must reject fixture markers, deterministic providers, and
legacy-source runtime imports from packaged execution. It must statically prove the
I2V fixture flag is false in production registration and reuse the existing
M5E/M6B secret, URL, fixture, and legacy source implementation scans.

- [ ] **Step 4: Run focused E2E, gate contracts, production scan, and typecheck**

```bash
pnpm build
pnpm playwright test tests/e2e/image-to-video.electron.spec.ts
pnpm vitest run tests/contract/m6c-gate-runner.test.ts
node scripts/run-m6c-production-scan.mjs
pnpm typecheck
```

Expected: first-only/cancel/recovery E2E passes, production scan prints
`M6C_PRODUCTION_SCAN_PASS`, gate contract passes, and typecheck passes.

- [ ] **Step 5: Review and commit the clean candidate**

```bash
git diff --check
git status --short
git add tests/e2e/image-to-video.electron.spec.ts scripts/m6c/gate.mjs scripts/run-m6c-gate.mjs scripts/run-m6c-production-scan.mjs tests/contract/m6c-gate-runner.test.ts docs/migration/m6c-completion-audit.md package.json
git commit -m "test: add m6c local completion gate"
```

Expected: clean committed candidate. Do not amend earlier task commits merely to
reduce commit count.

- [ ] **Step 6: Run the one consolidated local gate**

```bash
pnpm m6c:gate
```

Expected: `M6C_GATE_LOCAL_PASS phases=12`. Verify evidence `candidate` equals
`git rev-parse HEAD`, all phases are `PASS`, evidence mode is `0600`, and
`git status --short` is empty. Do not push or trigger remote CI.

- [ ] **Step 7: Record completion and next stage**

Update the active plan only after Step 6 evidence passes: mark M6C locally
complete, keep M6 overall in progress, and set M6D Action Transfer as the next
task. Report the exact commit and evidence path.

---

## Completion Audit

Before claiming M6C complete, verify all of these against current-state evidence:

- [ ] `image-to-video@1.0.0` is registered in production and offline fixture modes.
- [ ] One to sixteen ordered image refs are strict, task-owned, image-only, and only index zero enters generation.
- [ ] Direct I2V eligibility comes from exact registered roles and excludes R2V, T2V, and video edit.
- [ ] Workflow eligibility is ready, canonical, one-image/one-prompt, and exactly one-video-output.
- [ ] Characterization covers `i2v.first-image-only` twice with zero network and paid calls.
- [ ] Direct and workflow execution share one strict output and recovery contract.
- [ ] The pipeline has no Agent, Memory, RAG, Tool, or Skill dependency and remains independently invocable.
- [ ] Cancellation and resume do not duplicate registered external work.
- [ ] Playback authorization accepts only the exact final Image-to-Video artifact.
- [ ] Motion UI is one-page, compact, responsive, explicit about first-image use, and shares one task activity surface.
- [ ] Production sources contain no legacy-source runtime or fixture-provider path.
- [ ] Candidate-bound local evidence contains all 12 passing phases.
- [ ] The candidate is clean and no remote CI was dispatched.
