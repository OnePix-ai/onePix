# M6B Digital Human Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver `digital-human@1.0.0` as a deterministic pure JS/TS pipeline with custom and product modes, a compact single-page desktop route, offline characterization, and candidate-bound local evidence.

**Architecture:** Add strict application and pipeline contracts, compose semantic image/speech/video operations over the existing provider snapshot and Standard publication services, and keep all orchestration in Utility. The renderer prepares one task, imports one image per role, submits one strict request, and reuses the existing task activity surface.

**Tech Stack:** TypeScript, Zod, Vitest, Electron 43, React 19, pnpm 11, FFmpeg/FFprobe, Playwright.

## Global Constraints

- Node.js must remain `>=24 <26`; pnpm must remain `>=11 <12`.
- `pnpm-workspace.yaml` `allowBuilds` must contain only `electron`, `electron-winstaller`, and `esbuild`.
- Add no runtime dependency unless an existing package or Node API cannot satisfy the requirement.
- Pipeline identity is exactly `digital-human@1.0.0`; every public schema is strict and versioned.
- Renderer, IPC, traces, checkpoints, and metadata may not expose secrets, provider payloads, remote URLs, raw bytes, file handles, or absolute paths.
- Product and character images, optional speech reference audio, and every produced artifact must belong to the prepared task.
- Supplied narration wins over product-name generation after trimming only outer whitespace.
- UI follows the current Codex-like workbench: compact, direct, single-page, no wizard, nested modal, nested card, nested window, or secondary progress surface.
- Use TDD for every behavior change and commit after each task's focused tests pass.
- Run targeted local suites during implementation. Run one consolidated M6B local gate only after Task 11 is committed.
- Do not push or dispatch GitHub Actions until the centralized migration checkpoint.

---

### Task 1: Shared Speech And Digital Human Application Contracts

**Files:**
- Create: `packages/application/src/speech.ts`
- Create: `packages/application/src/digital-human/contracts.ts`
- Create: `packages/application/src/digital-human/defaults.ts`
- Create: `packages/application/src/digital-human/index.ts`
- Modify: `packages/application/src/standard/contracts.ts`
- Modify: `packages/application/src/standard/defaults.ts`
- Modify: `packages/application/src/asset-based/contracts.ts`
- Modify: `packages/application/src/asset-based/defaults.ts`
- Modify: `packages/application/src/index.ts`
- Create: `packages/application/test/digital-human-contracts.test.ts`
- Modify: `packages/application/test/standard-contracts.test.ts`
- Modify: `packages/application/test/asset-based-contracts.test.ts`

**Interfaces:**
- Consumes: `CapabilitySelection`, `ResourceRef`, and `standardSafeJsonRecordSchema`.
- Produces: `draftSpeechSchema`, `normalizedSpeechSchema`, `normalizeSpeechInput()`, `digitalHumanDraftInputSchema`, `digitalHumanInputSchema`, `DigitalHumanInputV1`, and `createDigitalHumanInput()`.

- [ ] **Step 1: Write failing shared-speech and Digital Human contract tests**

Cover custom mode, supplied-script product mode, product-name-only mode, both
text fields with script priority, outer-whitespace normalization, unknown keys,
wrong resource owners, duplicate character/product resources, invalid bounds,
missing selections, defaults, and deep freezing. Preserve Standard and
AssetBased normalized speech output exactly.

```ts
const product = createDigitalHumanInput({
  character: CHARACTER,
  mode: "product",
  product: PRODUCT,
  product_name: "  OnePix Camera  ",
  schema_version: 1,
  script: "  Use this exact narration.  ",
}, {
  defaultPresenter: { model_id: "wan2.7-image", provider_id: "dashscope" },
  defaultVideo: {
    model_id: "wan2.7-r2v-2026-06-12",
    provider_id: "dashscope",
  },
});

expect(product).toMatchObject({
  mode: "product",
  product_name: "OnePix Camera",
  script: "Use this exact narration.",
});
expect(Object.isFrozen(product)).toBe(true);
```

- [ ] **Step 2: Run the tests and verify the intended red state**

Run:

```bash
pnpm vitest run packages/application/test/digital-human-contracts.test.ts packages/application/test/standard-contracts.test.ts packages/application/test/asset-based-contracts.test.ts
```

Expected: FAIL because the shared speech module and Digital Human exports do not
exist. Existing Standard and AssetBased tests remain otherwise unchanged.

- [ ] **Step 3: Implement shared speech schemas and strict Digital Human input**

Use this public contract shape:

```ts
export const digitalHumanInputSchema = z.discriminatedUnion("mode", [
  z.object({
    character: resourceRefSchema,
    mode: z.literal("custom"),
    schema_version: z.literal(1),
    script: normalizedNarrationSchema,
    speech: normalizedSpeechSchema,
    user_direction: normalizedDirectionSchema,
    video: normalizedCapabilityUseSchema,
  }).strict(),
  z.object({
    character: resourceRefSchema,
    mode: z.literal("product"),
    presenter: normalizedCapabilityUseSchema,
    product: resourceRefSchema,
    product_name: normalizedProductNameSchema,
    schema_version: z.literal(1),
    script: normalizedOptionalNarrationSchema,
    speech: normalizedSpeechSchema,
    user_direction: normalizedDirectionSchema,
    video: normalizedCapabilityUseSchema,
  }).strict(),
]).superRefine(assertDigitalHumanResourceOwnership);
```

`normalizeSpeechInput()` owns the current defaults
`zh-CN-YunjianNeural`, speed `1.2`, and null reference audio. Product input must
have a non-empty normalized script or product name. Character and product must
be distinct. All resources must share the character task ID.

- [ ] **Step 4: Run focused tests and package typecheck**

Run:

```bash
pnpm vitest run packages/application/test/digital-human-contracts.test.ts packages/application/test/standard-contracts.test.ts packages/application/test/asset-based-contracts.test.ts
pnpm typecheck
```

Expected: PASS with no Standard or AssetBased output change.

- [ ] **Step 5: Commit Task 1**

```bash
git add packages/application/src packages/application/test
git commit -m "feat: add digital human application contracts"
```

---

### Task 2: Secure Single-Image Import And Prepared-Task Authorization

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/resource-import-service.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/test/resource-import-service.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Modify: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Consumes: `digitalHumanInputSchema` from Task 1 and existing prepared-task resource tracking.
- Produces: `window.onePix.resource.select(taskId, "image")` returning one imported image or `{}` on cancellation; Digital Human task-start authorization over exact selected resources.

- [ ] **Step 1: Write failing IPC and import tests**

Assert that `kind: "image"` opens a single-file JPG/JPEG/PNG/WebP picker,
imports exactly one stable regular file, rejects video/audio extensions,
symlinks, TOCTOU changes, cancellation with paths, multiple returned paths, and
cross-task references. Assert Digital Human start rejects unselected character,
product, or speech-reference resources.

```ts
await expect(service.select(TASK_ID, "image")).resolves.toEqual({
  displayName: "character.webp",
  resource: CHARACTER,
});
expect(dialog.options).toEqual({
  filters: [{ extensions: ["jpg", "jpeg", "png", "webp"], name: "Images" }],
  properties: ["openFile"],
});
```

- [ ] **Step 2: Run focused tests and confirm failure**

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because `resource:select` accepts only `audio` and task-start
authorization does not parse `digital-human@1.0.0`.

- [ ] **Step 3: Extend the existing single-resource boundary**

Change the request discriminator to:

```ts
const resourceSelectRequestSchema = z.object({
  kind: z.enum(["audio", "image"]),
  task_id: taskIdSchema,
}).strict();
```

Keep one implementation of stable file opening. Choose media type and dialog
filter from an immutable kind descriptor; do not call `selectAssets()` and take
index zero. In `#validatePreparedPipelineRequest`, parse Digital Human input and
authorize `character`, product-mode `product`, and `speech.reference_audio` by
exact resource identity.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add packages/contracts apps/desktop/src/main apps/desktop/src/preload apps/desktop/test
git commit -m "feat: add secure single image task import"
```

---

### Task 3: Digital Human Pipeline State, Services, And Progress

**Files:**
- Create: `packages/pipelines/src/digital-human/contracts.ts`
- Create: `packages/pipelines/src/digital-human/services.ts`
- Create: `packages/pipelines/src/digital-human/progress.ts`
- Create: `packages/pipelines/src/digital-human/steps/state.ts`
- Create: `packages/pipelines/src/digital-human/index.ts`
- Modify: `packages/pipelines/src/index.ts`
- Create: `packages/pipelines/test/digital-human-contracts.test.ts`

**Interfaces:**
- Consumes: `DigitalHumanInputV1`, `ArtifactRef`, `ResourceRef`, `NormalizedProbe`, `PipelineStepRuntime`, and existing Standard publication types.
- Produces: `DigitalHumanContextV1`, `digitalHumanContextSchema`, `digitalHumanOutputSchema`, `DigitalHumanServices`, `digitalHumanProgress`, deterministic intended IDs, and state parsers used by Tasks 4-6.

- [ ] **Step 1: Write failing context, output, service-shape, and progress tests**

Test strict null-initial state, task ownership, artifact kinds, deterministic
paths, warning order, output rejection before finalization, and monotonic exact
progress totals.

```ts
expect(digitalHumanProgress).toEqual({
  compose_presenter: [25, 50],
  finalize: [95, 100],
  generate_talking_video: [70, 95],
  resolve_script: [10, 25],
  setup_environment: [0, 10],
  synthesize_speech: [50, 70],
});
```

- [ ] **Step 2: Run the contract test and confirm missing-module failure**

```bash
pnpm vitest run packages/pipelines/test/digital-human-contracts.test.ts
```

Expected: FAIL because the Digital Human pipeline package does not exist.

- [ ] **Step 3: Implement strict state and focused service ports**

Define these semantic operations:

```ts
export interface DigitalHumanServices {
  readonly assets: {
    composePresenter(request: ComposePresenterRequest, signal: AbortSignal,
      runtime: PipelineStepRuntime): Promise<PublishedImage>;
    generateTalkingVideo(request: GenerateTalkingVideoRequest, signal: AbortSignal,
      runtime: PipelineStepRuntime): Promise<MeasuredPublishedVideo>;
    materializeCharacter(request: MaterializeCharacterRequest,
      signal: AbortSignal): Promise<PublishedImage>;
    synthesizeSpeech(request: DigitalHumanSpeechRequest, signal: AbortSignal,
      runtime: PipelineStepRuntime): Promise<MeasuredPublishedAudio>;
  };
  readonly clock: Clock;
  readonly content: {
    productScript(request: ProductScriptRequest,
      signal: AbortSignal): Promise<unknown>;
  };
  readonly media: {
    probe(reference: ArtifactRef | ResourceRef,
      signal: AbortSignal): Promise<NormalizedProbe>;
  };
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
  readonly workspace: StandardWorkspacePort;
}
```

Use one state parser per transition so no step mutates context in place.

- [ ] **Step 4: Run focused test and package typecheck**

```bash
pnpm vitest run packages/pipelines/test/digital-human-contracts.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add packages/pipelines/src packages/pipelines/test/digital-human-contracts.test.ts
git commit -m "feat: define digital human pipeline state"
```

---

### Task 4: Setup And Script Resolution Steps

**Files:**
- Create: `packages/pipelines/src/digital-human/prompts.ts`
- Create: `packages/pipelines/src/digital-human/steps/setup-environment.ts`
- Create: `packages/pipelines/src/digital-human/steps/resolve-script.ts`
- Create: `packages/pipelines/src/digital-human/steps/index.ts`
- Create: `packages/pipelines/test/digital-human-planning.test.ts`

**Interfaces:**
- Consumes: Task 3 state parsers and `DigitalHumanServices.content.productScript()`.
- Produces: `setupDigitalHumanEnvironmentStep`, `resolveDigitalHumanScriptStep`, and a context with exact `resolved_script` plus deterministic intended artifact identities.

- [ ] **Step 1: Write failing setup and script tests**

Cover workspace preparation, custom script preservation, supplied product script
priority, product-name-only generation, deterministic prompt text, malformed or
empty provider output, diagnostics-shaped output, cancellation, resource-owner
rejection, and no text call when a script exists.

```ts
await resolveDigitalHumanScriptStep.run(contextWith({
  mode: "product",
  product_name: "OnePix Camera",
  script: "Exact supplied script",
}), runtime);

expect(content.productScript).not.toHaveBeenCalled();
expect(next.resolved_script).toBe("Exact supplied script");
```

- [ ] **Step 2: Run the focused test and verify failure**

```bash
pnpm vitest run packages/pipelines/test/digital-human-planning.test.ts
```

Expected: FAIL because both steps are missing.

- [ ] **Step 3: Implement deterministic setup and content resolution**

Setup creates intended IDs and paths exactly once:

```ts
const intended = {
  narration: intendedArtifact("digital-human.narration", "audio",
    "audio/narration.wav"),
  presenter: intendedArtifact("digital-human.presenter", "image",
    "images/presenter.png"),
  video: intendedArtifact("digital-human.video", "video", "video/final.mp4"),
};
```

`resolve_script` returns normalized user text directly unless product script is
empty. Product-name generation uses a versioned prompt, temperature zero, and a
strict bounded plain-text response. It never sends resource identity or paths.

- [ ] **Step 4: Run focused pipeline tests and typecheck**

```bash
pnpm vitest run packages/pipelines/test/digital-human-contracts.test.ts packages/pipelines/test/digital-human-planning.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 4**

```bash
git add packages/pipelines/src/digital-human packages/pipelines/test/digital-human-planning.test.ts
git commit -m "feat: add digital human planning steps"
```

---

### Task 5: Presenter Composition And Speech Steps

**Files:**
- Create: `packages/pipelines/src/digital-human/steps/compose-presenter.ts`
- Create: `packages/pipelines/src/digital-human/steps/synthesize-speech.ts`
- Modify: `packages/pipelines/src/digital-human/steps/index.ts`
- Create: `packages/pipelines/test/digital-human-assets.test.ts`

**Interfaces:**
- Consumes: Task 3 asset ports, intended artifacts, and Task 4 resolved script.
- Produces: verified presenter-image and narration-audio publications in pipeline context.

- [ ] **Step 1: Write failing presenter and speech tests**

Cover custom character materialization, ordered character/product composition,
prompt identity, exact intended output, wrong artifact kind, wrong task, wrong
path, missing probe, local speech, workflow speech, cancellation, and resume
without duplicate calls.

```ts
expect(assets.composePresenter).toHaveBeenCalledWith(expect.objectContaining({
  character: CHARACTER,
  output: INTENDED_PRESENTER,
  product: PRODUCT,
  script: "Product narration",
}), expect.any(AbortSignal), expect.any(Object));
```

- [ ] **Step 2: Run the focused test and verify missing-step failure**

```bash
pnpm vitest run packages/pipelines/test/digital-human-assets.test.ts
```

Expected: FAIL because the production steps do not exist.

- [ ] **Step 3: Implement presenter and narration transitions**

Custom mode calls only `materializeCharacter`. Product mode calls only
`composePresenter` and sends references in character-then-product order. Speech
uses the resolved script and existing normalized speech settings. Parse every
publication before storing it and require exactly the intended artifact ID,
kind, task, and path.

```ts
const narration = await services.assets.synthesizeSpeech({
  output: context.intended.narration,
  script: context.resolved_script,
  speech: context.input.speech,
  task_id: runtime.taskId,
}, runtime.signal, runtime);
```

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/pipelines/test/digital-human-assets.test.ts packages/pipelines/test/digital-human-planning.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 5**

```bash
git add packages/pipelines/src/digital-human packages/pipelines/test/digital-human-assets.test.ts
git commit -m "feat: compose digital human presenter and speech"
```

---

### Task 6: Talking Video, Finalization, And Definition

**Files:**
- Create: `packages/pipelines/src/digital-human/steps/generate-talking-video.ts`
- Create: `packages/pipelines/src/digital-human/steps/finalize.ts`
- Create: `packages/pipelines/src/digital-human/definition.ts`
- Modify: `packages/pipelines/src/digital-human/steps/index.ts`
- Modify: `packages/pipelines/src/digital-human/index.ts`
- Create: `packages/pipelines/test/digital-human-video.test.ts`
- Create: `packages/pipelines/test/digital-human-definition.test.ts`

**Interfaces:**
- Consumes: verified presenter/narration publications and Task 3 services.
- Produces: `createDigitalHumanDefinition()`, strict final output, six exact step identities, and snapshot-bound trace metadata.

- [ ] **Step 1: Write failing video, persistence, and definition tests**

Test exact presenter/audio roles, direct and workflow selections, provider
parameters, workflow cancellation at submit/collect boundaries, final probe
identity, persistence warning downgrade, non-persistence failure propagation,
step order, definition identity, progress, context schema, and output schema.

```ts
expect(createDigitalHumanDefinition().steps.map(({ id }) => id)).toEqual([
  "setup_environment",
  "resolve_script",
  "compose_presenter",
  "synthesize_speech",
  "generate_talking_video",
  "finalize",
]);
```

- [ ] **Step 2: Run the tests and verify failure**

```bash
pnpm vitest run packages/pipelines/test/digital-human-video.test.ts packages/pipelines/test/digital-human-definition.test.ts
```

Expected: FAIL because the final steps and definition are missing.

- [ ] **Step 3: Implement final video and definition**

The talking-video request always contains the presenter image and narration
audio in semantic fields; provider-specific role mapping stays behind the asset
port. Finalization accepts only a positive video probe whose artifact matches
the intended output. Convert only metadata persistence failure into:

```ts
{
  code: "PERSISTENCE_WARNING",
  message: "Digital Human metadata could not be saved",
  retryable: false,
}
```

Build the definition with `digital-human`, `1.0.0`, strict context/input/output
schemas, exact steps, and optional captured provider-snapshot trace metadata.

- [ ] **Step 4: Run all Digital Human pipeline tests and typecheck**

```bash
pnpm vitest run packages/pipelines/test/digital-human-*.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 6**

```bash
git add packages/pipelines/src/digital-human packages/pipelines/test/digital-human-*.test.ts
git commit -m "feat: complete digital human pipeline"
```

---

### Task 7: Production Utility Services And Workflow Metadata

**Files:**
- Create: `apps/desktop/src/utility/digital-human/services.ts`
- Modify: `apps/desktop/src/utility/provider/workflow-catalog.ts`
- Modify: `packages/provider-adapters/src/workflow/compiler.ts`
- Regenerate: `resources/workflows/compiled/catalog.json`
- Create: `apps/desktop/test/digital-human-services.test.ts`
- Modify: `apps/desktop/test/workflow-catalog-filesystem.test.ts`
- Modify: provider-adapter workflow compiler/catalog tests owning generated metadata

**Interfaces:**
- Consumes: `UtilityStandardTaskServiceFactory`, `ProviderRegistryLease`, `DigitalHumanServices`, Standard artifact publication, and immutable workflow catalog entries.
- Produces: `createUtilityDigitalHumanTaskServiceFactory()` returning a snapshot-bound definition and services; `digital-combination` advertised as video capability.

- [ ] **Step 1: Write failing service and catalog tests**

Cover lazy text resolution, direct image with ordered references, image workflow,
local/workflow speech, direct R2V with presenter plus reference audio, video
workflow with presenter/narration artifacts, submission registration before
collect, cancellation, result kind checks, provider error mapping, and stale
snapshot rejection. Assert generated catalog capability:

```ts
expect(entry("digital-combination").descriptor.capabilities).toEqual(["video"]);
expect(entry("digital-customize").descriptor.capabilities).toEqual(["image"]);
```

- [ ] **Step 2: Run focused desktop and provider tests**

```bash
pnpm vitest run apps/desktop/test/digital-human-services.test.ts apps/desktop/test/workflow-catalog-filesystem.test.ts packages/provider-adapters/test/workflow-bundle.test.ts
```

Expected: FAIL because the service factory is absent and compiled capability
metadata classifies `digital-combination` as image.

- [ ] **Step 3: Implement the snapshot-bound production factory**

Return this exact task context:

```ts
export interface UtilityDigitalHumanTaskContext {
  readonly definition: DigitalHumanDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: DigitalHumanServices;
  readonly snapshot: ProviderConfigSnapshot;
}
```

Use `standardTaskServices.create(lease)` as the publication and provider bridge.
Resolve text only inside `productScript()`. For selections without `workflow_id`,
issue strict direct image/video requests. For workflow selections, submit with
task-owned resources/artifacts, register the external task through
`PipelineStepRuntime`, collect, require exactly one intended image or video, and
cancel on abort. Republish provider artifacts under deterministic intended IDs.

- [ ] **Step 4: Regenerate and verify workflow resources**

Regenerate from the reviewed sources, then verify canonical output:

```bash
pnpm workflow:compile:write
pnpm workflow:compile:check
pnpm vitest run apps/desktop/test/digital-human-services.test.ts apps/desktop/test/workflow-catalog-filesystem.test.ts packages/provider-adapters/test/workflow-bundle.test.ts
pnpm typecheck
```

Expected: generated resources are canonical and all focused tests pass. Do not
write generated JSON by hand.

- [ ] **Step 5: Commit Task 7**

```bash
git add apps/desktop/src/utility/digital-human apps/desktop/src/utility/provider apps/desktop/test resources/workflows packages/provider-adapters scripts
git commit -m "feat: wire digital human provider services"
```

---

### Task 8: Utility Registration, Offline Fixture, IPC Output, And Playback

**Files:**
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Create: `apps/desktop/src/utility/digital-human/fixture-services.ts`
- Modify: `apps/desktop/test/utility-runtime.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Create: `apps/desktop/test/digital-human-fixture-services.test.ts`

**Interfaces:**
- Consumes: Task 6 definition/output and Task 7 production factory.
- Produces: production `providerTasks` registration, deterministic offline `localTasks` registration, E2E capability audit, and exact final-video playback authorization.

- [ ] **Step 1: Write failing registration, fixture, and output tests**

Assert start/resume resolves exact `digital-human@1.0.0`, rejects other versions,
uses the same local fixture services after interruption, records text/image/
speech/video operations with `network:false` and `paid:false`, and authorizes
only the final video from a valid Digital Human output.

```ts
expect(capabilityAudit.map(({ operation }) => operation)).toEqual([
  "image.generate",
  "speech.synthesize",
  "video.generate",
]);
```

Product-name-only adds `text.generate` before image. Custom mode omits both text
and image provider calls and materializes the character fixture.

- [ ] **Step 2: Run focused tests and verify failure**

```bash
pnpm vitest run apps/desktop/test/digital-human-fixture-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/ipc-handlers.test.ts
```

Expected: FAIL because registration, fixture services, and output union are
missing.

- [ ] **Step 3: Implement registration and deterministic fixture behavior**

Production registration calls `createUtilityDigitalHumanTaskServiceFactory()`.
Fixture registration returns `createDigitalHumanDefinition()` plus services
that deterministically publish reviewed image/audio/video fixture bytes. Use a
cancellable `[onepix-fixture-delay-once]` marker at video generation for E2E
cancel/resume. Extend Main diagnostics to parse Standard, AssetBased, or Digital
Human input without weakening production dispatch.

Extend playback parsing with:

```ts
const playableOutputSchema = standardOutputSchema
  .or(assetBasedOutputSchema)
  .or(digitalHumanOutputSchema);
```

Keep the common exact task/digest/size/final-item authorization checks.

- [ ] **Step 4: Run focused tests, typecheck, and production scan**

```bash
pnpm vitest run apps/desktop/test/digital-human-fixture-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/ipc-handlers.test.ts
pnpm typecheck
node scripts/run-m6a-production-scan.mjs
```

Expected: PASS; production scan still finds no fixture capability in packaged
execution.

- [ ] **Step 5: Commit Task 8**

```bash
git add apps/desktop/src/utility apps/desktop/src/main apps/desktop/test
git commit -m "feat: register digital human desktop runtime"
```

---

### Task 9: Codex-Style Avatar Task Form

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/digital-human-request.ts`
- Create: `apps/desktop/src/renderer/src/features/tasks/DigitalHumanForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Create: `apps/desktop/test/digital-human-request.test.ts`
- Modify: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- Consumes: `window.onePix.resource.select(taskId, "image")`, `createDigitalHumanInput()`, existing task prepare/start/subscribe/cancel/resume, and `TaskActivity`.
- Produces: an `Avatar` source option and one-page Product/Custom form submitting exact `digital-human@1.0.0` requests.

- [ ] **Step 1: Write failing request-builder and renderer tests**

Test exact pipeline identity, strict defaults, Product/Custom field switching,
one character and product selection, supplied script priority, title-only
product submission, preparation recovery, start double-click guard, source lock
while active, shared cancel/resume, no nested dialog/card, and no visible path.

```tsx
await user.click(screen.getByRole("button", { name: "Avatar" }));
await user.click(screen.getByRole("button", { name: "Select character" }));
await user.click(screen.getByRole("button", { name: "Create video" }));

expect(api.task.start).toHaveBeenCalledWith(expect.any(String),
  expect.objectContaining({
    pipeline_id: "digital-human",
    pipeline_version: "1.0.0",
  }));
```

- [ ] **Step 2: Run renderer tests and verify failure**

```bash
pnpm vitest run apps/desktop/test/digital-human-request.test.ts apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL because the Avatar route and form do not exist.

- [ ] **Step 3: Implement the compact single-page route**

Use `UserRound`, `Image`, and `Play` Lucide icons. Add `Avatar` to the existing
source segmented control. Inside one unframed form, render Product/Custom as a
second compact segmented control, character role row, conditional product role
row, narration text area, conditional product-name input, existing compact
speech fields, one error line, and one Create video button. Reuse the parent's
single `TaskActivity`; do not add a modal, drawer, nested card, or local progress
panel.

Use exact narrow-route defaults:

```ts
const defaultPresenter = {
  model_id: "wan2.7-image",
  provider_id: "dashscope",
};
const defaultVideo = {
  model_id: "wan2.7-r2v-2026-06-12",
  provider_id: "dashscope",
};
```

Keep role names, not paths, in renderer state and visible output.

- [ ] **Step 4: Run renderer tests, typecheck, and build**

```bash
pnpm vitest run apps/desktop/test/digital-human-request.test.ts apps/desktop/test/renderer-app.test.tsx
pnpm typecheck
pnpm build
```

Expected: PASS.

- [ ] **Step 5: Commit Task 9**

```bash
git add apps/desktop/src/renderer apps/desktop/test
git commit -m "feat: add digital human avatar workflow"
```

---

### Task 10: legacy source implementation Characterization And Offline Dual Run

**Files:**
- Create: `scripts/m6b/digital-human-characterization.mjs`
- Create: `scripts/m6b/run-digital-human-typescript.mjs`
- Create: `scripts/m6b/run-digital-human-python.py`
- Create: `scripts/run-m6b-characterization.mjs`
- Create: `tests/fixtures/m6b/digital-human-character.input.json`
- Create: `tests/fixtures/m6b/digital-human-character.output.json`
- Create: `tests/fixtures/m6b/digital-human-product.input.json`
- Create: `tests/fixtures/m6b/digital-human-product.output.json`
- Create: `tests/fixtures/m6b/digital-human-custom.input.json`
- Create: `tests/fixtures/m6b/digital-human-custom.output.json`
- Create: `tests/fixtures/m6b/security-differences.json`
- Create: `tests/fixtures/m6b/manifest.json`
- Create: `tests/contract/m6b-characterization.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: the pinned `<removed-legacy-source>` tree, M0 scenario identities, Task 6 definition, and Task 8 offline services.
- Produces: `pnpm m6b:characterize`, reviewed normalized fixtures, exact output/trace comparison, and zero-network/zero-paid audit.

- [ ] **Step 1: Write failing characterization contract tests**

Assert the three exact scenario IDs, canonical key ordering, resource/path
normalization, reviewed difference codes, manifest digests, two isolated TS
runs, and no environment credential or network dependency.

```ts
expect(manifest.scenarios.map(({ id }) => id)).toEqual([
  "digital-human.character",
  "digital-human.custom",
  "digital-human.product",
]);
expect(manifest.network_calls).toBe(0);
expect(manifest.paid_provider_calls).toBe(0);
```

- [ ] **Step 2: Run the contract test and verify failure**

```bash
pnpm vitest run tests/contract/m6b-characterization.test.ts
```

Expected: FAIL because scripts and fixtures are missing.

- [ ] **Step 3: Implement isolated baseline and TS runners**

The legacy source implementation runner captures current semantic decisions only: role requirements,
script priority, product-name generation branch, presenter composition branch,
speech-before-video ordering, and final output identity. The TS runner executes
the real definition with deterministic services. Normalize IDs, times, digests,
and task roots using explicit context maps. Record these reviewed differences:

```json
[
  "single-image-per-role",
  "opaque-task-resources",
  "separate-product-text-and-image-operations",
  "unified-direct-and-workflow-stage-order",
  "verified-task-owned-publication"
]
```

Run each TS scenario twice in a fresh temporary root and require exact normalized
output and trace equality.

- [ ] **Step 4: Generate reviewed fixtures, then verify check mode**

```bash
node scripts/run-m6b-characterization.mjs --write --accept-reviewed-output
pnpm m6b:characterize
pnpm vitest run tests/contract/m6b-characterization.test.ts
```

Expected: `M6B_CHARACTERIZATION_PASS` with all three scenarios,
`network=0`, and `paid=0`.

- [ ] **Step 5: Commit Task 10**

```bash
git add scripts/m6b scripts/run-m6b-characterization.mjs tests/fixtures/m6b tests/contract/m6b-characterization.test.ts package.json
git commit -m "test: characterize digital human migration"
```

---

### Task 11: Electron E2E And Candidate-Bound Consolidated Gate

**Files:**
- Create: `tests/e2e/digital-human.electron.spec.ts`
- Create: `scripts/m6b/gate.mjs`
- Create: `scripts/run-m6b-gate.mjs`
- Create: `scripts/run-m6b-production-scan.mjs`
- Create: `tests/contract/m6b-gate-runner.test.ts`
- Create: `docs/migration/m6b-completion-audit.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: all Tasks 1-10, existing Playwright Electron fixtures, candidate-bound M6A gate semantics, package verification, and production scans.
- Produces: `pnpm m6b:gate` and `test-results/m6b/<candidate>/local/gate.json` with exact candidate and all local phases.

- [ ] **Step 1: Write failing Electron and gate tests**

The Electron test must run product supplied-script success, custom success,
product-name generation, cancellable delay, Utility crash then resume, final
playback, one visible window, no visible absolute path, and capability audit.
Capture 1280x800 and 390x844 screenshots and assert no horizontal overflow,
overlap, blank main region, or clipped source/mode controls.

The gate contract must reject dirty worktrees, bind a 40-character commit, stop
on first failure, avoid `gh`, push, and workflow dispatch, and run these exact
phases:

```ts
expect(M6B_GATE_PHASES.map(({ id }) => id)).toEqual([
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
pnpm playwright test tests/e2e/digital-human.electron.spec.ts
pnpm vitest run tests/contract/m6b-gate-runner.test.ts
```

Expected: FAIL because the E2E fixture route and M6B gate do not exist.

- [ ] **Step 3: Implement E2E fixtures, production scan, and gate runner**

Use no shell in the gate process runner. Write evidence atomically with mode
`0600`. Inspect `git rev-parse --verify HEAD` and
`git status --porcelain=v1 --untracked-files=all` before any phase. Default
evidence path is:

```ts
resolve(repositoryRoot, "test-results", "m6b", candidate, "local", "gate.json")
```

The production scan must reject fixture markers or deterministic providers from
packaged execution and reject legacy-source runtime imports from production JS/TS.

- [ ] **Step 4: Run focused E2E and gate contracts**

```bash
pnpm build
pnpm playwright test tests/e2e/digital-human.electron.spec.ts
pnpm vitest run tests/contract/m6b-gate-runner.test.ts
node scripts/run-m6b-production-scan.mjs
pnpm typecheck
```

Expected: product/custom/recovery E2E passes, gate contract passes, production
scan prints `M6B_PRODUCTION_SCAN_PASS`, and typecheck passes.

- [ ] **Step 5: Review the complete M6B diff and commit the candidate**

```bash
git diff --check
git status --short
git add tests/e2e/digital-human.electron.spec.ts scripts/m6b/gate.mjs scripts/run-m6b-gate.mjs scripts/run-m6b-production-scan.mjs tests/contract/m6b-gate-runner.test.ts docs/migration/m6b-completion-audit.md package.json
git commit -m "test: add m6b local completion gate"
```

Expected: clean committed candidate. Do not amend earlier task commits merely to
reduce commit count.

- [ ] **Step 6: Run the one consolidated local gate**

```bash
pnpm m6b:gate
```

Expected: `M6B_GATE_LOCAL_PASS phases=12`. Verify the evidence `candidate`
equals `git rev-parse HEAD`, every phase is `PASS`, and `git status --short` is
empty. Do not push or trigger remote CI.

- [ ] **Step 7: Record completion and next stage**

Update the active plan only after Step 6 evidence passes: mark M6B locally
complete, keep M6 overall in progress, and set M6C Image-to-Video design as the
next task. Report the exact commit and evidence path.

---

## Completion Audit

Before claiming M6B complete, verify all of these against current-state evidence:

- [ ] `digital-human@1.0.0` is registered in production and offline fixture modes.
- [ ] Custom, product supplied-script, and product-name-only inputs are strict and task-owned.
- [ ] Characterization includes all three M0 Digital Human scenario identities.
- [ ] Direct and workflow image/speech/video paths are covered without UI orchestration.
- [ ] Cancellation and resume do not duplicate registered external work.
- [ ] Playback authorization accepts only the exact final Digital Human video.
- [ ] Avatar UI is one-page, compact, responsive, and shares one task activity surface.
- [ ] Production sources contain no legacy-source runtime or fixture-provider path.
- [ ] Candidate-bound local evidence contains all 12 passing phases.
- [ ] The candidate is clean and no remote CI was dispatched.
