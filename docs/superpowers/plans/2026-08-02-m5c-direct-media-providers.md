# M5C Direct Media Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add production DashScope Vision/Image/Video, OpenAI Image, Seedream Image, Seedance Video, and Kling Video through exact Provider Registry bindings, task-owned media inputs, persistent async recovery, verified local artifacts, and the existing flat desktop settings flow.

**Architecture:** Extend the M5B Registry with Vision, Image, and Video factories plus immutable direct-media protocol bindings. Keep vendor schemas isolated while sharing task ownership, bounded media transport, async binding persistence, retry semantics, output policy, media probing, and artifact commit in Utility. Main owns schema-versioned profiles and encrypted credentials; Renderer receives only safe profiles and compact controls.

**Tech Stack:** TypeScript 7, Node.js 24, Electron 43, React 19, Zod 4, Undici 7, Vitest 4, Playwright 1.61, pnpm 11, Python 3.11 characterization through the sibling Pixelle-Video uv environment, FFmpeg/ffprobe.

## Global Constraints

- Product identity remains `onePix` / `一素`; do not introduce alternate product spellings.
- Release code and packages must not invoke or bundle Python, vendor SDKs, or depend on `../Pixelle-Video` at runtime.
- Domain, application, pipeline, model-port, and Agent contracts must not depend on Electron, React, provider SDKs, or concrete storage.
- Renderer cannot access Node.js, unrestricted IPC, credentials, JWTs, local paths, data URLs, signed result URLs, provider response bodies, or provider transports.
- Agent planning may inspect safe model and parameter metadata, but execution must remain a validated deterministic Pipeline operation.
- Production execution never falls back to fixtures, another model, another provider, or a workflow when the exact direct capability is unavailable.
- Provider and model selection is exact by provider ID, model ID, model version, and adapter identity; no model-name substring routing or mutable `latest` alias.
- Every input media item is a task-owned typed `ResourceRef`; generic parameters cannot carry resources, paths, URLs, data URLs, task IDs, model IDs, or provider routes.
- Non-idempotent async submission is never retried after transmission unless the exact protocol has fixture-backed idempotency or external-ID reconciliation.
- Every image and video output is bounded, probed, and atomically committed as a task-owned local artifact before the port returns.
- Settings remain one compact page with at most one inline-expanded row and no modal, wizard, secondary settings route, nested window, or card inside a card.
- Implementation tasks run focused local tests only. Run one consolidated M5C local gate after all tasks pass; do not push or trigger GitHub Actions during task iteration.

---

## File Structure

New code is grouped by responsibility rather than vendor SDK shape:

```text
packages/model-ports/src/generation/{image,video}.ts
  task-owned typed direct-media input contracts
packages/model-ports/src/provider/{snapshot,credential}.ts
  profile schema v3, result origins, credential kinds

packages/provider-adapters/src/direct-media/
  strict protocol bindings, parameters, async runtime, task bindings
packages/provider-adapters/src/node/{media-http-transport,kling-jwt}.ts
  bounded media requests and request-scoped JWT authorization
packages/provider-adapters/src/dashscope/
  Vision, Image, Video schemas, adapters, registration
packages/provider-adapters/src/openai-image/
  Image generation/edit schemas, adapter, registration
packages/provider-adapters/src/volcengine-ark/
  Seedream/Seedance schemas, adapters, registration
packages/provider-adapters/src/kling/
  video schemas, adapter, registration

packages/persistence/src/direct-media-task-binding-persistence.ts
  atomic Utility task-binding document storage
apps/desktop/src/utility/provider/direct-media-resources.ts
  ResourceRef resolution, output policy, probing, ArtifactStore publication
apps/desktop/src/utility/provider/direct-media-recovery.ts
  exact retired-snapshot reconstruction for accepted tasks

reference/python/tests/characterization/providers/
  seven legacy provider mappings and unified-client routing
scripts/run-m5c-*.mjs
  focused milestone suites, repeat checks, gate, and candidate audit
```

Existing large composition files are modified only at their established Registry, settings, IPC, Standard service, and package-script boundaries.

---

### Task 1: Characterize All Seven Python Direct-Media Providers

**Files:**
- Create: `reference/python/tests/characterization/providers/test_vision_provider_contract.py`
- Modify: `reference/python/tests/characterization/providers/test_image_provider_contract.py`
- Modify: `reference/python/tests/characterization/providers/test_video_provider_contract.py`
- Modify: `reference/python/tests/characterization/support/provider_trace.py`
- Create: `reference/python/tests/fixtures/providers/vision-success.json`
- Create: `reference/python/tests/fixtures/providers/openai-image-success.json`
- Create: `reference/python/tests/fixtures/providers/seedream-image-success.json`
- Create: `reference/python/tests/fixtures/providers/dashscope-video-success.json`
- Create: `reference/python/tests/fixtures/providers/kling-video-success.json`

**Interfaces:**
- Consumes: immutable sibling modules `vlm_dashscope.py`, `image_dashscope.py`, `image_gpt.py`, `image_seedream.py`, `video_dashscope.py`, `video_seedance.py`, `video_kling.py`, `image_client.py`, and `video_client.py`.
- Produces: deterministic redacted traces for exact request fields, model routing, task/status extraction, outputs, retries, and errors for every M5C provider.

- [ ] **Step 1: Write failing characterization cases for missing providers**

Use boundary fakes that record SDK/HTTP calls without network access. Assert exact request maps, including this Kling baseline:

```py
assert trace["request"] == {
    "endpoint": "/v1/videos/image2video",
    "model_name": "kling-v3",
    "mode": "pro",
    "duration": "5",
    "sound": "on",
    "prompt": "camera move",
    "image": "$MEDIA",
}
assert trace["polling"] == [
    {"status": "submitted"},
    {"status": "processing"},
    {"status": "succeed"},
]
```

Cover DashScope Vision content order; DashScope image generate/edit; OpenAI base64 and URL results; Seedream size adjustment, image inputs, and empty result; DashScope video model-family routing and media combinations; Seedance submit/poll; Kling JWT claims, text/image endpoint, duration/sound rules; and unified-client model routing.

- [ ] **Step 2: Run the provider characterization suite and verify RED**

Run: `uv run --project ../Pixelle-Video pytest -c reference/python/pytest.ini reference/python/tests/characterization/providers -q`

Expected: FAIL because Vision, OpenAI Image, Seedream, DashScope Video, Kling, and unified routing are not fully characterized.

- [ ] **Step 3: Add strict fakes, fixtures, and redacted trace normalization**

Extend `ProviderTraceCapture` only with explicit media placeholders and status records:

```py
MEDIA = "$MEDIA"

def redact_media_value(value: object) -> object:
    if isinstance(value, str) and value.startswith(("data:image/", "data:video/")):
        return MEDIA
    return redact_provider_value(value)
```

Keep the autouse network denial active and never snapshot API keys, JWTs, signed query strings, or absolute paths.

- [ ] **Step 4: Run Python GREEN and Ruff**

Run: `uv run --project ../Pixelle-Video pytest -c reference/python/pytest.ini reference/python/tests/characterization/providers -q`

Run: `uv run --project ../Pixelle-Video ruff check reference/python/tests/characterization/providers reference/python/tests/characterization/support/provider_trace.py`

Expected: both commands PASS and all seven providers plus unified routing appear in the trace assertions.

- [ ] **Step 5: Commit the characterization baseline**

```bash
git add reference/python/tests/characterization reference/python/tests/fixtures/providers
git commit -m "test: characterize direct media providers"
```

---

### Task 2: Add Task-Owned Image And Video Inputs

**Files:**
- Modify: `packages/model-ports/src/generation/image.ts`
- Modify: `packages/model-ports/src/generation/video.ts`
- Modify: `packages/model-ports/src/generation/index.ts`
- Modify: `packages/model-ports/src/index.ts`
- Modify: `packages/pipelines/src/standard/steps/produce-assets.ts`
- Modify: `apps/desktop/src/utility/standard/deterministic-capabilities.ts`
- Test: `packages/model-ports/test/generation.test.ts`
- Test: `tests/contract/m4-boundaries.contract.test.ts`
- Test: `packages/pipelines/test/standard-produce-assets.test.ts`

**Interfaces:**
- Consumes: `generationResourceRefSchema`, `generationTaskIdSchema`, and existing strict Image/Video requests.
- Produces: `ImageGenerationInput`, `VideoGenerationInput`, their schemas, and required `inputs` on both request contracts.

- [ ] **Step 1: Write strict input ownership and role tests**

```ts
const firstFrame = {
  kind: "first_frame",
  resource: { schema_version: 1, id: RESOURCE_ID, task_id: TASK_ID, digest: DIGEST },
};
expect(videoGenerationRequestSchema.parse({ ...videoRequest, inputs: [firstFrame] }).inputs)
  .toEqual([firstFrame]);
expect(() => videoGenerationRequestSchema.parse({
  ...videoRequest,
  inputs: [firstFrame, firstFrame],
})).toThrow();
expect(() => imageGenerationRequestSchema.parse({
  ...imageRequest,
  inputs: [{ kind: "reference_image", resource: { ...firstFrame.resource, task_id: OTHER_TASK } }],
})).toThrow();
```

Also reject more than 16 items, duplicate singular roles, duplicate resource
identities, unknown fields, and missing `inputs`. `first_frame`, `last_frame`,
`first_clip`, and `driving_audio` are singular. `reference_image`,
`reference_video`, and `reference_audio` may repeat with distinct resources so
OpenAI Image can preserve up to 16 ordered edits; the selected protocol binding
later applies its exact per-role count and combination limits. Add a positive test
with two distinct ordered image references. Actual stored media kind is verified by
the Utility resolver in Task 6 because `ResourceRef` intentionally carries no media
metadata.

- [ ] **Step 2: Run focused contract tests and verify RED**

Run: `pnpm vitest run packages/model-ports/test/generation.test.ts tests/contract/m4-boundaries.contract.test.ts`

Expected: FAIL because direct-media input schemas and required request fields do not exist.

- [ ] **Step 3: Implement discriminated inputs and ownership refinements**

```ts
export const imageGenerationInputSchema = z.object({
  kind: z.literal("reference_image"),
  resource: generationResourceRefSchema,
}).strict();

const videoResourceInput = <Kind extends string>(kind: Kind) => z.object({
  kind: z.literal(kind),
  resource: generationResourceRefSchema,
}).strict();

export const videoGenerationInputSchema = z.discriminatedUnion("kind", [
  videoResourceInput("first_frame"),
  videoResourceInput("last_frame"),
  videoResourceInput("first_clip"),
  videoResourceInput("reference_image"),
  videoResourceInput("reference_video"),
  videoResourceInput("reference_audio"),
  videoResourceInput("driving_audio"),
]);
```

Add `inputs: z.array(...).max(16)` and a `superRefine` that checks task ownership,
resource identity uniqueness, and uniqueness only for the four singular roles.

- [ ] **Step 4: Update all direct callers to pass empty inputs and run GREEN**

Run: `pnpm vitest run packages/model-ports/test/generation.test.ts tests/contract/m4-boundaries.contract.test.ts packages/pipelines/test/standard-produce-assets.test.ts apps/desktop/test/standard-services.test.ts`

Expected: PASS; current Standard templates construct `inputs: []` without changing output behavior.

- [ ] **Step 5: Commit the input contracts**

```bash
git add packages/model-ports packages/pipelines apps/desktop/src/utility/standard tests/contract
git commit -m "feat: type direct media inputs"
```

---

### Task 3: Migrate Provider Profiles To Schema Version 3

**Files:**
- Modify: `packages/model-ports/src/provider/snapshot.ts`
- Modify: `packages/model-ports/src/provider/credential.ts`
- Modify: `packages/model-ports/src/provider/index.ts`
- Modify: `packages/provider-adapters/src/core/snapshot.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/provider-settings-migration.ts`
- Modify: `apps/desktop/src/shared/settings-sanitizer.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Test: `packages/model-ports/test/provider-contracts.test.ts`
- Test: `packages/provider-adapters/test/snapshot.test.ts`
- Test: `apps/desktop/test/provider-settings-migration.test.ts`
- Test: `apps/desktop/test/provider-settings-service.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Consumes: profile schema version 2 and legacy version 1 migration.
- Produces: `ProviderCredentialKind`, schema-version-3 profiles, canonical `result_origins`, and deterministic v1/v2-to-v3 migration.

- [ ] **Step 1: Write migration and invariant tests**

Assert HTTPS v2 profiles migrate to bearer plus endpoint result origin, local ComfyUI migrates to `none` plus no result origins, duplicate/unsorted origins canonicalize or reject exactly as specified, and enabled HTTPS profiles reject mismatched credential kinds.

```ts
expect(migrateProviderSnapshotBody(v2Body)).toMatchObject({
  schema_version: 3,
  profiles: [{
    credential_kind: "bearer",
    result_origins: ["https://api.openai.com"],
  }],
});
```

- [ ] **Step 2: Run profile suites and verify RED**

Run: `pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/snapshot.test.ts apps/desktop/test/provider-settings-migration.test.ts apps/desktop/test/provider-settings-service.test.ts packages/contracts/test/ipc.test.ts`

Expected: FAIL because schema version 3 and credential kinds are absent.

- [ ] **Step 3: Implement strict v3 schemas and two-step migration**

```ts
export const providerCredentialKindSchema = z.enum([
  "none", "bearer", "kling-access-secret",
]);

const resultOriginsSchema = z.array(exactHttpsOriginSchema).max(8)
  .refine((items) => items.every((item, index) => index === 0 || items[index - 1]! < item));
```

Parse v3 first, then v2, then v1. Migrate v1 to the v2 endpoint union in memory and immediately convert to v3. Include `credential_kind` and `result_origins` in snapshot hashing and safe IPC output.

- [ ] **Step 4: Update starters and persistence writers, then run GREEN**

Every snapshot writer emits `schema_version: 3`. Existing HTTPS starters use bearer and exact endpoint origin; ComfyUI uses none and an empty list. Run the Step 2 command and expect PASS with failed candidates leaving the active snapshot unchanged.

- [ ] **Step 5: Commit schema version 3**

```bash
git add packages/model-ports packages/provider-adapters/src/core packages/contracts apps/desktop/src/main apps/desktop/src/shared apps/desktop/test
git commit -m "feat: version provider media profiles"
```

---

### Task 4: Add Exact Direct-Media Registry Bindings

**Files:**
- Create: `packages/provider-adapters/src/direct-media/contracts.ts`
- Create: `packages/provider-adapters/src/direct-media/model-binding.ts`
- Create: `packages/provider-adapters/src/direct-media/parameters.ts`
- Create: `packages/provider-adapters/src/direct-media/index.ts`
- Modify: `packages/provider-adapters/src/core/registry.ts`
- Modify: `packages/provider-adapters/src/core/index.ts`
- Modify: `packages/provider-adapters/src/openai-compatible/registration.ts`
- Modify: `packages/provider-adapters/src/comfyui/registration.ts`
- Modify: `packages/provider-adapters/src/runninghub/registration.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Create: `packages/provider-adapters/test/direct-media-bindings.test.ts`
- Test: `packages/provider-adapters/test/registry.test.ts`
- Test: `packages/provider-adapters/test/openai-compatible-text.test.ts`
- Test: `packages/provider-adapters/test/comfyui-workflow.test.ts`
- Test: `packages/provider-adapters/test/runninghub-workflow.test.ts`

**Interfaces:**
- Consumes: schema-version-3 `SafeProviderProfile`, `ModelDescriptor`, `ProviderAdapterContext`, and Vision/Image/Video ports.
- Produces: `DirectMediaProtocolBinding`, exact parameter validators, `createVision/createImage/createVideo`, and fail-closed Registry resolution.

- [ ] **Step 1: Write exact identity and factory tests**

```ts
const binding = directMediaProtocolBindingSchema.parse({
  adapter: { id: "dashscope-media", version: "1.0.0" },
  capability: "image",
  digest: "a".repeat(64),
  input_roles: ["reference_image"],
  model_id: "wan2.7-image",
  model_version: "2026-01-01",
  operation: "dashscope-image",
  output_policy: "dashscope-managed",
  protocol: "dashscope-image-2.7-sync",
  provider_id: "dashscope",
  submission: "synchronous",
  supports_cancel: false,
  version: "1.0.0",
});
expect(registry.resolveImage(selection)).toBe(imagePort);
```

Reject model/version/adapter mismatches, duplicate binding keys, a capability without a factory, defaults to unverified models, and parameter values outside exact enum/range schemas.

Also assert each registration declares an immutable connection capability and that
`remote-safe` requires a probe. Fixture tests must prove every remote probe uses
only its reviewed non-generative endpoint. Mark OpenAI-compatible Text
`local-validation` in M5C because its current Chat Completions request can incur
cost; retaining that request as a connection test is forbidden.

- [ ] **Step 2: Run Registry tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/direct-media-bindings.test.ts packages/provider-adapters/test/registry.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts packages/provider-adapters/test/comfyui-workflow.test.ts packages/provider-adapters/test/runninghub-workflow.test.ts`

Expected: FAIL because bindings and factories do not exist and Image/Video/Vision always return unavailable.

- [ ] **Step 3: Implement immutable bindings and generic capability checks**

```ts
export type DirectMediaInputRole =
  | "reference_image" | "first_frame" | "last_frame" | "first_clip"
  | "reference_video" | "reference_audio" | "driving_audio";

export type DirectMediaOperation =
  | "dashscope-vision" | "dashscope-image" | "dashscope-video"
  | "openai-image" | "ark-image" | "ark-video"
  | "kling-text-video" | "kling-image-video";

export type DirectMediaOutputPolicyId =
  | "none" | "base64-only" | "same-origin"
  | "dashscope-managed" | "ark-managed" | "kling-managed";

export interface DirectMediaProtocolBinding {
  readonly adapter: AdapterIdentity;
  readonly capability: "vision" | "image" | "video";
  readonly digest: string;
  readonly input_roles: readonly DirectMediaInputRole[];
  readonly model_id: string;
  readonly model_version: string;
  readonly operation: DirectMediaOperation;
  readonly output_policy: DirectMediaOutputPolicyId;
  readonly protocol: string;
  readonly provider_id: string;
  readonly submission: "synchronous" | "async-task" | "async-external-id";
  readonly supports_cancel: boolean;
  readonly version: string;
}

export type ProviderConnectionCapability =
  | { readonly mode: "local-validation" }
  | {
      readonly mode: "remote-safe";
      probe(signal: AbortSignal): Promise<void>;
    };

export interface ProviderAdapterRegistration {
  readonly connection: ProviderConnectionCapability;
  createVision?(model: ModelDescriptor, context: ProviderAdapterContext): VisionAnalysisPort;
  createImage?(model: ModelDescriptor, context: ProviderAdapterContext): ImageGenerationPort;
  createVideo?(model: ModelDescriptor, context: ProviderAdapterContext): VideoGenerationPort;
}
```

Implement one `canResolveCapability(resolved, capability, factory)` helper used by Text, Vision, Image, Video, and Speech without weakening Workflow's exact workflow checks. Bindings are canonical-hashed strict data; functions and output hosts are not part of public descriptors.

Existing registrations must declare the capability themselves: OpenAI-compatible
Text is local validation; ComfyUI queue status and RunningHub workflow metadata
refresh remain remote-safe only after their current one-request fixture tests prove
that they cannot enqueue or execute work. Direct DashScope, Ark, and Kling
registrations begin as local validation. OpenAI Image may declare remote-safe only
after Task 11 adds its exact `GET /v1/models/gpt-image-2` probe.

- [ ] **Step 4: Run Registry GREEN and typecheck exports**

Run: `pnpm vitest run packages/provider-adapters/test/direct-media-bindings.test.ts packages/provider-adapters/test/registry.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts packages/provider-adapters/test/comfyui-workflow.test.ts packages/provider-adapters/test/runninghub-workflow.test.ts packages/model-ports/test/provider-contracts.test.ts`

Run: `pnpm typecheck`

Expected: PASS with exact direct capability resolution and no public vendor SDK type.

- [ ] **Step 5: Commit Registry support**

```bash
git add packages/provider-adapters packages/model-ports/test
git commit -m "feat: resolve direct media providers"
```

---

### Task 5: Add Bounded Media HTTP And Kling Authorization

**Files:**
- Create: `packages/provider-adapters/src/node/media-http-transport.ts`
- Create: `packages/provider-adapters/src/node/kling-jwt.ts`
- Modify: `packages/provider-adapters/src/node/http-transport.ts`
- Modify: `packages/provider-adapters/src/node/index.ts`
- Modify: `packages/provider-adapters/src/http/contracts.ts`
- Modify: `packages/model-ports/src/provider/credential.ts`
- Modify: `packages/testing/src/provider-fixture/server.ts`
- Modify: `packages/testing/src/provider-fixture/index.ts`
- Create: `packages/provider-adapters/test/media-http-transport.test.ts`
- Test: `packages/provider-adapters/test/http-transport.test.ts`
- Test: `packages/testing/test/provider-fixture.test.ts`

**Interfaces:**
- Consumes: endpoint authorization, credential leases, proxy policy, operation semantics, and task-owned upload grants.
- Produces: `ProviderMediaHttpTransport`, up-to-16-part bounded streaming multipart, DELETE requests, and transport-only `kling-jwt-hs256` placement.

- [ ] **Step 1: Write media limit, streaming, DELETE, and JWT tests**

Use a nominal grant fixture and injected clock. Assert exact claims and signature without exposing keys:

```ts
expect(decodedHeader).toEqual({ alg: "HS256", typ: "JWT" });
expect(decodedPayload).toEqual({ iss: "access-key", iat: 1_700_000_000,
  nbf: 1_699_999_995, exp: 1_700_001_800 });
expect(observed.headers.authorization).toMatch(/^Bearer [^.]+\.[^.]+\.[^.]+$/u);
expect(JSON.stringify(observed)).not.toContain("secret-key");
```

Reject forged grants, declared/actual length mismatch, 17 files, 20 MiB+1 images, aggregate overflow, CRLF filenames, redirect on submit, DELETE with a body, expired deadline, and credential-kind mismatch.

- [ ] **Step 2: Run transport tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/http-transport.test.ts packages/testing/test/provider-fixture.test.ts`

Expected: FAIL because media grants, streaming multipart, DELETE, and Kling signing are unavailable.

- [ ] **Step 3: Implement shared route/auth scope and media transport**

```ts
declare const directMediaUploadGrantBrand: unique symbol;

export interface DirectMediaUploadGrant {
  readonly [directMediaUploadGrantBrand]: true;
  readonly byte_length: number;
  readonly content_type: string;
  readonly filename: string;
  open(signal: AbortSignal): AsyncIterable<Uint8Array>;
}
```

Keep the nominal grant constructor internal to the Utility resolver. Reuse endpoint, proxy, DNS/IP, deadline, retry, and redaction code from `ProviderHttpTransport`; do not copy the security policy. Hash fixture request streams incrementally rather than buffering up to 160 MiB.

- [ ] **Step 4: Run adversarial transport GREEN**

Run the Step 2 command. Expected: PASS, including secret/JWT redaction, abort closing the stream, exact request byte counts, and no change to M5A/M5B 1 MiB control-body behavior.

- [ ] **Step 5: Commit the media transport**

```bash
git add packages/provider-adapters/src/node packages/provider-adapters/src/http packages/provider-adapters/test packages/model-ports/src/provider/credential.ts packages/testing
git commit -m "feat: add bounded provider media transport"
```

---

### Task 6: Add Task-Owned Resource Resolution And Output Materialization

**Files:**
- Create: `packages/provider-adapters/src/direct-media/materialization.ts`
- Create: `apps/desktop/src/utility/provider/direct-media-resources.ts`
- Modify: `apps/desktop/src/utility/provider/index.ts`
- Modify: `apps/desktop/src/utility/provider/workflow-resources.ts`
- Modify: `packages/resources/src/resource-policy/download.ts`
- Create: `apps/desktop/test/direct-media-resources.test.ts`
- Test: `packages/resources/test/download-policy.test.ts`

**Interfaces:**
- Consumes: task-owned `ResourceRef`, media supervisor/probes, ArtifactStore, exact result origins, protocol host rules, and `ProviderMediaHttpTransport` grants.
- Produces: `DirectMediaResourceResolver`, `DirectMediaResultMaterializer`, verified `ArtifactRef`, and probed image/video metadata.

- [ ] **Step 1: Write ownership, origin, redirect, base64, and probe tests**

```ts
await expect(materializer.materialize({
  expected_kind: "image",
  source: { kind: "base64", data: PNG_BASE64 },
  task_id: TASK_ID,
}, signal)).resolves.toMatchObject({ kind: "image", task_id: TASK_ID });

await expect(resolver.resolve({ ...RESOURCE, task_id: OTHER_TASK }, "image", signal))
  .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
```

Cover every redirect hop, dynamic provider-owned host grammar, DNS to private IP, oversized encoded/decoded values, MIME mismatch, truncated image, invalid video streams, signed-query redaction, staging cleanup, and returned metadata from probes rather than provider claims.

- [ ] **Step 2: Run resource tests and verify RED**

Run: `pnpm vitest run apps/desktop/test/direct-media-resources.test.ts packages/resources/test/download-policy.test.ts`

Expected: FAIL because direct-media resolver/materializer contracts do not exist.

- [ ] **Step 3: Implement strict grants and atomic publication**

```ts
export interface DirectMediaResultMaterializer {
  materialize(input: {
    readonly expected_kind: "image" | "video";
    readonly source: { readonly kind: "base64"; readonly data: string }
      | { readonly kind: "url"; readonly url: string };
    readonly task_id: GenerationTaskId;
  }, signal: AbortSignal): Promise<DirectMediaMaterializedResult>;
}

export type DirectMediaMaterializedResult =
  | {
      readonly artifact: GenerationArtifactRef;
      readonly height: number;
      readonly kind: "image";
      readonly mime_type: ImageMimeType;
      readonly width: number;
    }
  | {
      readonly artifact: GenerationArtifactRef;
      readonly duration_seconds: number;
      readonly height: number;
      readonly kind: "video";
      readonly mime_type: VideoMimeType;
      readonly width: number;
    };
```

Use random task-owned staging names, strict base64 decode, bounded downloader streams, image/ffprobe validation, and `ArtifactStore` commit. Protocol host rules are immutable code data included in a digest; settings add only exact origins.

- [ ] **Step 4: Run resource GREEN and production boundary checks**

Run: `pnpm vitest run apps/desktop/test/direct-media-resources.test.ts packages/resources/test/download-policy.test.ts tests/contract/m3-media-golden.contract.test.ts`

Expected: PASS with no remote URL or path in result diagnostics.

- [ ] **Step 5: Commit resource security**

```bash
git add packages/provider-adapters/src/direct-media packages/resources apps/desktop/src/utility/provider apps/desktop/test tests/contract
git commit -m "feat: materialize direct media artifacts"
```

---

### Task 7: Persist Direct-Media Task Bindings And Recovery Envelopes

**Files:**
- Create: `packages/provider-adapters/src/direct-media/task-bindings.ts`
- Modify: `packages/provider-adapters/src/direct-media/index.ts`
- Create: `packages/persistence/src/direct-media-task-binding-persistence.ts`
- Modify: `packages/persistence/src/index.ts`
- Create: `apps/desktop/src/utility/provider/direct-media-recovery.ts`
- Create: `packages/provider-adapters/test/direct-media-task-bindings.test.ts`
- Create: `packages/persistence/test/direct-media-task-binding-persistence.test.ts`
- Create: `apps/desktop/test/direct-media-recovery.test.ts`

**Interfaces:**
- Consumes: exact safe profile/model/protocol binding, snapshot ID, task ID, and external task reference.
- Produces: `DirectMediaTaskBindingStore`, atomic filesystem persistence, owned lookup/state transition/terminal removal, and exact retired-snapshot recovery.

- [ ] **Step 1: Write persistence and tamper tests**

```ts
await store.bind({ binding, model, profile, protocol });
await expect(store.require({ ...identity, task_id: TASK_ID }))
  .resolves.toMatchObject({ binding });
await expect(store.require({ ...identity, task_id: OTHER_TASK }))
  .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
```

Reject duplicate composite identity, altered profile/protocol digest, stale schema, cross-snapshot record, missing credential ref on recovery, corrupt JSON, symlinked persistence paths, concurrent lost updates, and terminal removal before durable output/failure observation.

- [ ] **Step 2: Run binding tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/direct-media-task-bindings.test.ts packages/persistence/test/direct-media-task-binding-persistence.test.ts apps/desktop/test/direct-media-recovery.test.ts`

Expected: FAIL because direct-media binding storage does not exist.

- [ ] **Step 3: Implement schema-version-1 binding documents**

```ts
type DirectMediaBindingState = "submitted" | "polling" | "detached";

interface DirectMediaTaskBindingDocument {
  readonly bindings: readonly DirectMediaTaskRecovery[];
  readonly schema_version: 1;
}
```

Canonicalize and freeze every record; recompute profile, protocol, and snapshot digests on load. Use the existing atomic file ownership and queue pattern, with a separate `direct-media-bindings.json` under the Utility task root.

- [ ] **Step 4: Run binding GREEN and repeat concurrent updates**

Run the Step 2 command. Expected: PASS, including 20 concurrent bind/state/complete rounds with no lost or cross-task record.

- [ ] **Step 5: Commit async persistence**

```bash
git add packages/provider-adapters/src/direct-media packages/provider-adapters/test packages/persistence apps/desktop/src/utility/provider apps/desktop/test
git commit -m "feat: persist direct media tasks"
```

---

### Task 8: Add The Shared Async Direct-Media Runtime

**Files:**
- Create: `packages/provider-adapters/src/direct-media/async-runtime.ts`
- Modify: `packages/provider-adapters/src/direct-media/contracts.ts`
- Modify: `packages/provider-adapters/src/direct-media/index.ts`
- Create: `packages/provider-adapters/test/direct-media-async-runtime.test.ts`

**Interfaces:**
- Consumes: `DirectMediaTaskBindingStore`, provider-specific submit/poll/cancel callbacks, operation deadline, retry semantics, and output materializer.
- Produces: `executeAsyncDirectMedia` with accepted-task persistence, poll/recovery, exact ownership cancellation, detachment, and no duplicate submit.

- [ ] **Step 1: Write lifecycle tests with a strict fake protocol**

```ts
const result = await executeAsyncDirectMedia({
  binding: recovery,
  protocol: fakeProtocol({ statuses: ["queued", "running", "succeeded"] }),
  request,
  store,
}, signal);
expect(protocol.submit).toHaveBeenCalledTimes(1);
expect(storeEvents).toEqual(["bind:submitted", "state:polling", "complete"]);
expect(result.artifact.task_id).toBe(request.task_id);
```

Cover restart from stored binding with zero submit calls, timeout after transmitted submit returning `SUBMISSION_UNKNOWN`, safe external-ID reconciliation, polling retry only, queued cancel, running cancel rejection, unsupported cancel detachment, abort before submit, and cancellation ownership mismatch.

- [ ] **Step 2: Run async runtime tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/direct-media-async-runtime.test.ts`

Expected: FAIL because the async lifecycle coordinator does not exist.

- [ ] **Step 3: Implement lifecycle callbacks without vendor response parsing**

```ts
export interface AsyncDirectMediaProtocol<Result> {
  submit(signal: AbortSignal): Promise<AcceptedExternalTask>;
  poll(ref: string, signal: AbortSignal): Promise<AsyncPollResult<Result>>;
  cancel?(ref: string, signal: AbortSignal): Promise<"cancelled" | "unsafe">;
  reconcile?(signal: AbortSignal): Promise<AcceptedExternalTask | "unknown">;
}
```

The coordinator owns persistence and operation semantics only. Vendor modules map strict payloads into the closed poll result union and never pass raw bodies into the store.

- [ ] **Step 4: Run async GREEN and 20-run no-duplicate loop**

Run: `pnpm vitest run packages/provider-adapters/test/direct-media-async-runtime.test.ts`

Expected: PASS with the test file's 20-case deterministic matrix submitting exactly once per ambiguous non-reconcilable case.

- [ ] **Step 5: Commit the async runtime**

```bash
git add packages/provider-adapters/src/direct-media packages/provider-adapters/test/direct-media-async-runtime.test.ts
git commit -m "feat: coordinate async media providers"
```

---

### Task 9: Implement DashScope Vision

**Files:**
- Create: `packages/provider-adapters/src/dashscope/schemas.ts`
- Create: `packages/provider-adapters/src/dashscope/vision-adapter.ts`
- Create: `packages/provider-adapters/src/dashscope/registration.ts`
- Create: `packages/provider-adapters/src/dashscope/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Create: `packages/provider-adapters/test/dashscope-vision.test.ts`

**Interfaces:**
- Consumes: Vision port, DashScope bearer profile, exact multimodal binding, resource resolver, media transport, concurrency scope, and safe failure mapper.
- Produces: `createDashScopeRegistration` with exact Vision models and synchronous `/multimodal-generation/generation` analysis.

- [ ] **Step 1: Write strict Vision protocol tests**

Assert prompt-first ordered image/video content, exact model forwarding, `enable_thinking`, max tokens, temperature, text/JSON result parsing, usage, concurrency, abort, 401/403/429/5xx, duplicate keys, oversized body, missing choice, mixed content, and redaction.

```ts
expect(requestJson.input.messages[0]!.content.map((item) => Object.keys(item)[0]))
  .toEqual(["text", "image", "video"]);
expect(result).toMatchObject({ response_format: "text", response: "scene" });
```

- [ ] **Step 2: Run DashScope Vision tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/dashscope-vision.test.ts`

Expected: FAIL because the DashScope registration and adapter are absent.

- [ ] **Step 3: Implement strict request/response schemas and adapter**

Use only exact registered models and the path `/api/v1/services/aigc/multimodal-generation/generation`. Parse the first assistant content item according to requested response format; JSON text is parsed with duplicate-key rejection and strict JSON bounds.

```ts
const parsed = dashScopeVisionResponseSchema.parse(parseProviderJson(response.body));
const text = parsed.output.choices[0]!.message.content[0]!.text;
return request.response_format === "text"
  ? visionAnalysisResultSchema.parse({ adapter: ADAPTER, diagnostics: [], response: text, response_format: "text", usage: usageOf(parsed) })
  : visionAnalysisResultSchema.parse({ adapter: ADAPTER, diagnostics: [], response: parseStrictProviderJson(text), response_format: "json", usage: usageOf(parsed) });
```

- [ ] **Step 4: Run Vision GREEN and Registry integration**

Run: `pnpm vitest run packages/provider-adapters/test/dashscope-vision.test.ts packages/provider-adapters/test/registry.test.ts`

Expected: PASS with no SDK dependency and no media payload in failures.

- [ ] **Step 5: Commit DashScope Vision**

```bash
git add packages/provider-adapters/src/dashscope packages/provider-adapters/src/index.ts packages/provider-adapters/test/dashscope-vision.test.ts
git commit -m "feat: add dashscope vision adapter"
```

---

### Task 10: Implement DashScope Image

**Files:**
- Create: `packages/provider-adapters/src/dashscope/image-adapter.ts`
- Modify: `packages/provider-adapters/src/dashscope/schemas.ts`
- Modify: `packages/provider-adapters/src/dashscope/registration.ts`
- Create: `packages/provider-adapters/test/dashscope-image.test.ts`

**Interfaces:**
- Consumes: Image port, exact DashScope image bindings, resource resolver, sync/async transports, async runtime, and image materializer.
- Produces: text-to-image and reference-image editing for registered synchronous and asynchronous DashScope variants.

- [ ] **Step 1: Write model-variant and output tests**

Cover `wan2.6-t2i`, `wan2.7-image`, and `wan2.7-image-pro` binding selection; exact prompt/reference order; size/count/watermark; one-output enforcement; sync URL; async task poll; queued cancel; malformed results; unsupported dimensions/input combinations before network; and signed-output policy.

```ts
await adapter.generate({ ...request, width: 1024, height: 1024, inputs: [] }, signal);
expect(fixture.requests().map(({ path }) => path)).toEqual([
  "/api/v1/services/aigc/image-generation/generation",
  "/api/v1/tasks/task-image-1",
]);
```

- [ ] **Step 2: Run DashScope Image tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/dashscope-image.test.ts`

Expected: FAIL because image variants are not registered.

- [ ] **Step 3: Implement exact variant mapping and one-image materialization**

Keep sync and async response schemas separate. The adapter chooses by immutable binding, never model-name text. An async accepted task is persisted before polling; the returned width/height/MIME come from the image probe.

```ts
switch (binding.protocol) {
  case "dashscope-image-2.6-sync":
  case "dashscope-image-2.7-sync":
    return generateSynchronousImage(binding, request, signal);
  case "dashscope-image-2.7-async":
    return executeAsyncImage(binding, request, signal);
  default:
    return assertNever(binding.protocol);
}
```

- [ ] **Step 4: Run Image GREEN and characterization cross-check**

Run: `pnpm vitest run packages/provider-adapters/test/dashscope-image.test.ts packages/provider-adapters/test/direct-media-async-runtime.test.ts`

Expected: PASS with one submit under every recovery case.

- [ ] **Step 5: Commit DashScope Image**

```bash
git add packages/provider-adapters/src/dashscope packages/provider-adapters/test/dashscope-image.test.ts
git commit -m "feat: add dashscope image adapter"
```

---

### Task 11: Implement OpenAI Image

**Files:**
- Create: `packages/provider-adapters/src/openai-image/schemas.ts`
- Create: `packages/provider-adapters/src/openai-image/adapter.ts`
- Create: `packages/provider-adapters/src/openai-image/registration.ts`
- Create: `packages/provider-adapters/src/openai-image/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Create: `packages/provider-adapters/test/openai-image.test.ts`

**Interfaces:**
- Consumes: Image port, bearer transport, multipart media transport, resource resolver, base64 materializer, and exact `gpt-image-2` binding.
- Produces: a non-generative `GET /v1/models/gpt-image-2` authentication probe, `POST /v1/images/generations`, and documented `POST /v1/images/edits` without `extra_body` relay fields.

- [ ] **Step 1: Write generation/edit/base64 tests**

Assert the connection capability is `remote-safe` and its probe makes exactly one
`GET /v1/models/gpt-image-2` request, validates the returned exact model ID, and
never sends a request to an image-generation/edit endpoint. Also assert exact JSON
generation fields; multipart edit fields and up to 16 ordered image parts;
size/quality/background/output format/compression/moderation enums; `b64_json` only
for first-party binding; malformed/oversized base64; URL rejection; 401/403/429/5xx;
abort; and no prompt/secret diagnostics.

```ts
expect(request.path).toBe("/v1/images/generations");
expect(requestJson).toEqual({
  model: "gpt-image-2", n: 1, prompt: "paper collage",
  quality: "high", response_format: "b64_json", size: "1024x1024",
});
```

- [ ] **Step 2: Run OpenAI Image tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/openai-image.test.ts`

Expected: FAIL because the adapter is absent.

- [ ] **Step 3: Implement strict generation and multipart edit adapters**

Use a separate strict GET probe and separate strict request builders for generation
and edit. The registration owns the probe and declares `remote-safe`; profile data
cannot select that mode. Do not pass arbitrary parameter keys. Materialize base64
directly and reject remote output for the first-party protocol binding.

```ts
const response = request.inputs.length === 0
  ? await http.request(openAiImageGenerationRequest(request, context), signal)
  : await mediaHttp.request(await openAiImageEditRequest(request, resources, context, signal), signal);
const image = openAiImageResponseSchema.parse(parseProviderJson(response.body)).data[0]!;
if (image.b64_json === undefined) throw outputInvalid(request);
return imageResult(await materializer.materialize({
  expected_kind: "image",
  source: { kind: "base64", data: image.b64_json },
  task_id: request.task_id,
}, signal));
```

- [ ] **Step 4: Run OpenAI Image GREEN**

Run: `pnpm vitest run packages/provider-adapters/test/openai-image.test.ts packages/provider-adapters/test/media-http-transport.test.ts`

Expected: PASS with one non-generative GET for the connection probe and fixture
request hashes matching exact canonical JSON/multipart bytes.

- [ ] **Step 5: Commit OpenAI Image**

```bash
git add packages/provider-adapters/src/openai-image packages/provider-adapters/src/index.ts packages/provider-adapters/test/openai-image.test.ts
git commit -m "feat: add openai image adapter"
```

---

### Task 12: Implement Seedream Image

**Files:**
- Create: `packages/provider-adapters/src/volcengine-ark/schemas.ts`
- Create: `packages/provider-adapters/src/volcengine-ark/image-adapter.ts`
- Create: `packages/provider-adapters/src/volcengine-ark/registration.ts`
- Create: `packages/provider-adapters/src/volcengine-ark/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Create: `packages/provider-adapters/test/seedream-image.test.ts`

**Interfaces:**
- Consumes: Image port, Ark bearer profile, resource resolver, base64/URL materializer, and exact Seedream bindings.
- Produces: non-stream single-image `POST /api/v3/images/generations` with explicit exact-model alias migration outside active requests.

- [ ] **Step 1: Write Seedream parameter and divergence tests**

Cover exact `doubao-seedream-*-<date>` IDs, one-to-six reference images, `b64_json`, reviewed URL fallback, size/seed/guidance/quality/style/watermark, disabled sequential generation, no streaming, unsupported dimensions rejected instead of upscaled, and empty/multiple result rejection.

```ts
expect(requestJson).toMatchObject({
  model: "doubao-seedream-5-0-260128",
  prompt: "ink landscape",
  response_format: "b64_json",
  sequential_image_generation: "disabled",
  size: "1920x1080",
  stream: false,
});
```

- [ ] **Step 2: Run Seedream tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/seedream-image.test.ts`

Expected: FAIL because the Ark registration is absent.

- [ ] **Step 3: Implement strict Ark image schemas and adapter**

Map only declared parameters, pass task-owned inputs as bounded data URLs, request one result, and derive output metadata from the probe. Keep legacy alias normalization in settings migration and store only the exact normalized model ID.

```ts
const payload = seedreamRequestSchema.parse({
  image: await resolveReferenceDataUrls(request.inputs, resources, signal),
  model: binding.model_id,
  prompt: request.prompt,
  response_format: "b64_json",
  sequential_image_generation: "disabled",
  size: sizeFor(binding, request.width, request.height),
  stream: false,
  ...validatedSeedreamParameters(request.parameters),
});
```

- [ ] **Step 4: Run Seedream GREEN**

Run: `pnpm vitest run packages/provider-adapters/test/seedream-image.test.ts packages/provider-adapters/test/direct-media-bindings.test.ts`

Expected: PASS with zero network requests for invalid size or alias.

- [ ] **Step 5: Commit Seedream Image**

```bash
git add packages/provider-adapters/src/volcengine-ark packages/provider-adapters/src/index.ts packages/provider-adapters/test/seedream-image.test.ts
git commit -m "feat: add seedream image adapter"
```

---

### Task 13: Implement DashScope Video

**Files:**
- Create: `packages/provider-adapters/src/dashscope/video-adapter.ts`
- Modify: `packages/provider-adapters/src/dashscope/schemas.ts`
- Modify: `packages/provider-adapters/src/dashscope/registration.ts`
- Create: `packages/provider-adapters/test/dashscope-video.test.ts`

**Interfaces:**
- Consumes: Video port, exact Wan video bindings, resource resolver, async runtime/store, media transport, and video materializer.
- Produces: text, legacy first-frame, Wan media-array, reference-to-video, and video-edit operations with exact async poll/cancel behavior.

- [ ] **Step 1: Write every characterized Wan operation test**

Assert exact payloads for text-to-video, legacy `img_url`, first/last frame, first clip, driving audio, reference images/videos/voice, and video edit. Cover duration/ratio/resolution/shot type/negative prompt/prompt extension/watermark/seed/audio; invalid combinations before network; PENDING/RUNNING/SUCCEEDED/FAILED; 24-hour expiry; queued cancel; restart recovery; and protected signed download.

```ts
expect(requestJson.input.media).toEqual([
  { type: "first_frame", url: "$DATA_URL" },
  { type: "last_frame", url: "$DATA_URL" },
  { type: "driving_audio", url: "$DATA_URL" },
]);
```

- [ ] **Step 2: Run DashScope Video tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/dashscope-video.test.ts`

Expected: FAIL because the video adapter is absent.

- [ ] **Step 3: Implement exact operation builders and strict status parser**

Bind routes and payload builders by exact protocol registration. Submit once with required async header, persist task ID, poll `GET /api/v1/tasks/{id}`, and cancel only persisted owned PENDING tasks using `POST /api/v1/tasks/{id}/cancel`.

```ts
const builders: Readonly<Record<DashScopeVideoProtocol, DashScopeVideoBuilder>> = Object.freeze({
  "dashscope-video-text": buildTextVideo,
  "dashscope-video-legacy-first-frame": buildLegacyFirstFrame,
  "dashscope-video-wan-media": buildWanMedia,
  "dashscope-video-reference": buildReferenceVideo,
  "dashscope-video-edit": buildVideoEdit,
});
return executeAsyncDirectMedia({
  ...dependencies,
  protocol: createDashScopeVideoProtocol(builders[binding.protocol], request),
  request,
}, signal);
```

- [ ] **Step 4: Run DashScope Video GREEN and no-duplicate repeat**

Run: `pnpm vitest run packages/provider-adapters/test/dashscope-video.test.ts packages/provider-adapters/test/direct-media-async-runtime.test.ts`

Expected: PASS with the shared runtime's 20-case matrix proving one submit per attempt and exact terminal cleanup.

- [ ] **Step 5: Commit DashScope Video**

```bash
git add packages/provider-adapters/src/dashscope packages/provider-adapters/test/dashscope-video.test.ts
git commit -m "feat: add dashscope video adapter"
```

---

### Task 14: Implement Seedance Video

**Files:**
- Create: `packages/provider-adapters/src/volcengine-ark/video-adapter.ts`
- Modify: `packages/provider-adapters/src/volcengine-ark/schemas.ts`
- Modify: `packages/provider-adapters/src/volcengine-ark/registration.ts`
- Create: `packages/provider-adapters/test/seedance-video.test.ts`

**Interfaces:**
- Consumes: Video port, Ark bearer profile, async runtime/store, optional first-frame resource, and video materializer.
- Produces: Seedance submit/poll/queued-cancel for the Ark content-generation task protocol.

- [ ] **Step 1: Write exact Ark video lifecycle tests**

Cover text-only and first-frame content; duration or frames exclusivity; ratio/resolution/seed/watermark/generate audio/return last frame; queued/running/cancelled/succeeded/failed; output URL shapes; DELETE queued cancel; running cancel rejection; timeout; restart; malformed ID/status/content; and all safe HTTP mappings.

```ts
expect(fixture.requests().map(({ method, path }) => [method, path])).toEqual([
  ["POST", "/api/v3/contents/generations/tasks"],
  ["GET", "/api/v3/contents/generations/tasks/cgt-1"],
  ["DELETE", "/api/v3/contents/generations/tasks/cgt-1"],
]);
```

- [ ] **Step 2: Run Seedance tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/seedance-video.test.ts`

Expected: FAIL because the Ark video adapter is absent.

- [ ] **Step 3: Implement Ark task schemas and adapter callbacks**

Use strict separate submit, poll, terminal content, error, and cancel schemas. Map only the characterized statuses into the shared async union; unknown states remain polling only for a bounded configured count, then fail closed.

```ts
const protocol: AsyncDirectMediaProtocol<SeedanceTerminalResult> = {
  submit: (signal) => submitSeedance(request, signal),
  poll: (ref, signal) => pollSeedance(ref, signal),
  cancel: (ref, signal) => cancelQueuedSeedance(ref, signal),
};
return executeAsyncDirectMedia({ ...dependencies, protocol, request }, signal);
```

- [ ] **Step 4: Run Seedance GREEN**

Run: `pnpm vitest run packages/provider-adapters/test/seedance-video.test.ts packages/provider-adapters/test/media-http-transport.test.ts`

Expected: PASS with exact owned DELETE behavior and no duplicate submit.

- [ ] **Step 5: Commit Seedance Video**

```bash
git add packages/provider-adapters/src/volcengine-ark packages/provider-adapters/test/seedance-video.test.ts
git commit -m "feat: add seedance video adapter"
```

---

### Task 15: Implement Kling Video And Multi-Field Credentials

**Files:**
- Create: `packages/provider-adapters/src/kling/schemas.ts`
- Create: `packages/provider-adapters/src/kling/adapter.ts`
- Create: `packages/provider-adapters/src/kling/registration.ts`
- Create: `packages/provider-adapters/src/kling/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Modify: `apps/desktop/src/main/provider-credential-service.ts`
- Modify: `apps/desktop/src/shared/provider-credential-bridge.ts`
- Create: `packages/provider-adapters/test/kling-video.test.ts`
- Test: `apps/desktop/test/provider-credential-service.test.ts`
- Test: `apps/desktop/test/provider-credential-bridge.test.ts`

**Interfaces:**
- Consumes: Kling HS256 credential placement, exact model bindings, media resolver, async runtime/store, and video materializer.
- Produces: encrypted versioned access/secret envelope, text/image video submit and exact-ID reconciliation, with no remote cancel claim.

- [ ] **Step 1: Write credential and protocol tests**

Cover strict credential envelope read/write, wrong envelope kind, corrupt UTF-8, key length bounds, no plaintext persistence, request-scoped JWT, text/image endpoints, bare JPEG base64, model-specific duration/mode/sound/aspect/negative prompt, v2.6 sound forcing pro only when characterized, external task ID, submitted/processing/succeed/failed, ambiguous response reconciliation, unsupported cancel detachment, and output parsing.

```ts
expect(submitBody).toMatchObject({
  external_task_id: EXPECTED_EXTERNAL_ID,
  model_name: "kling-v3",
  mode: "pro",
  duration: "5",
  image: expect.any(String),
});
expect(submitBody.image).not.toMatch(/^data:/u);
```

- [ ] **Step 2: Run Kling and credential tests and verify RED**

Run: `pnpm vitest run packages/provider-adapters/test/kling-video.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-credential-bridge.test.ts`

Expected: FAIL because the credential envelope and Kling adapter are absent.

- [ ] **Step 3: Implement strict credential envelope and Kling schemas**

Use a schema-version-1 encrypted JSON envelope only inside Main storage and the transport credential lease. Generate `external_task_id` as a stable lowercase base32 digest of task, correlation, operation, and protocol digest; never include prompt or local identifiers. Query by that exact ID only for a fixture-backed model binding.

```ts
const klingCredentialEnvelopeSchema = z.object({
  access_key: z.string().min(1).max(256),
  kind: z.literal("kling-access-secret"),
  schema_version: z.literal(1),
  secret_key: z.string().min(1).max(512),
}).strict();

const externalTaskId = base32Lower(sha256(canonicalProviderJson({
  correlation_id: request.correlation_id,
  operation: binding.operation,
  protocol_digest: binding.digest,
  task_id: request.task_id,
}))).slice(0, 64);
```

- [ ] **Step 4: Run Kling GREEN and redaction scan**

Run: `pnpm vitest run packages/provider-adapters/test/kling-video.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-credential-bridge.test.ts packages/provider-adapters/test/media-http-transport.test.ts`

Expected: PASS; serialized failures and captured fixture metadata contain neither access key, secret key, JWT, image bytes, nor output URL.

- [ ] **Step 5: Commit Kling Video**

```bash
git add packages/provider-adapters/src/kling packages/provider-adapters/src/index.ts apps/desktop/src/main/provider-credential-service.ts apps/desktop/src/shared/provider-credential-bridge.ts apps/desktop/test packages/provider-adapters/test/kling-video.test.ts
git commit -m "feat: add kling video adapter"
```

---

### Task 16: Compose Utility Registry, Recovery, And Standard Direct Media

**Files:**
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/provider/index.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/standard/visual-service.ts`
- Modify: `apps/desktop/src/utility/standard/services.ts`
- Modify: `apps/desktop/src/main/provider-utility-client.ts`
- Modify: `packages/contracts/src/utility.ts`
- Test: `apps/desktop/test/utility-provider-host.test.ts`
- Test: `apps/desktop/test/utility-runtime.test.ts`
- Test: `apps/desktop/test/provider-utility-client.test.ts`
- Test: `apps/desktop/test/standard-services.test.ts`
- Test: `apps/desktop/test/standard-services-adversarial.test.ts`
- Test: `packages/contracts/test/utility.test.ts`
- Test: `tests/integration/standard-provider.test.ts`

**Interfaces:**
- Consumes: all four provider registrations, media transports/resources, filesystem task bindings, schema-v3 snapshot, and Registry leases.
- Produces: production Utility Vision/Image/Video resolution, registration-owned connection capability summaries, restart recovery from original snapshot, and Standard direct image/video execution without provider branches.

- [ ] **Step 1: Write composition and lease-stability tests**

Build profiles for DashScope, OpenAI Image, Ark, and Kling. Assert exact
registrations, Standard image/video calls, current templates passing `inputs: []`,
old in-flight snapshot surviving profile update, restart using persisted recovery
profile, missing old credential failing without resubmit, and no fixture
registration outside test grants. Assert capability summaries come from the
registration snapshot, not persisted profile fields: DashScope/Ark/Kling and
OpenAI-compatible Text report `local-validation`; OpenAI Image reports
`remote-safe`. A local validation must perform zero HTTP requests, while an OpenAI
Image test performs only its reviewed model GET.

```ts
const first = host.retainCurrent();
await host.activate(snapshotB);
expect(first.resolveVideo(selectionA)).toBeDefined();
expect(host.retainCurrent().resolveVideo(selectionB)).toBeDefined();
first.release();
```

- [ ] **Step 2: Run composition tests and verify RED**

Run: `pnpm vitest run apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/standard-services-adversarial.test.ts packages/contracts/test/utility.test.ts tests/integration/standard-provider.test.ts`

Expected: FAIL because direct registrations, resources, bindings, and production Standard paths are not composed.

- [ ] **Step 3: Wire injected dependencies and exact registrations**

Construct one shared concurrency registry, control/media transports, resource resolver, materializer, and filesystem binding store. Pass dependencies into registration factories; do not import Main/Electron from provider packages. Standard resolves only by `CapabilitySelection` from its task lease.

```ts
const registrations = Object.freeze([
  createOpenAiCompatibleRegistration(dependencies),
  createComfyUiRegistration(dependencies),
  createRunningHubRegistration(dependencies),
  createDashScopeRegistration(directMediaDependencies),
  createOpenAiImageRegistration(directMediaDependencies),
  createVolcengineArkRegistration(directMediaDependencies),
  createKlingRegistration(directMediaDependencies),
]);
```

Replace the host-owned ad hoc `connectionTests` map with each immutable
registration's `connection` capability. Expose only safe metadata across Utility:

```ts
export interface ProviderConnectionCapabilitySummary {
  readonly mode: "local-validation" | "remote-safe";
  readonly profile_id: ProviderProfileId;
}

export interface ProviderConnectionTestResult {
  readonly mode: ProviderConnectionCapabilitySummary["mode"];
  readonly model_id: string;
  readonly provider_id: string;
}
```

Add `listConnectionCapabilities()` to `ProviderUtilityControl` and its Main client.
For `local-validation`, `testConnection()` revalidates the active strict profile,
credential-presence metadata, and result-origin policy without network I/O, then
returns `mode: "local-validation"`. For `remote-safe`, it runs only the
registration-owned probe. Remove the OpenAI-compatible Text Chat Completions
connection request; no generation endpoint may be reachable from either branch.

- [ ] **Step 4: Run composition GREEN and package-boundary scan**

Run the Step 2 command.

Run: `pnpm typecheck`

Expected: PASS with no production Python, fixture grant, local path, remote URL, or
provider-specific branch in Standard services, and zero generative request paths
reachable from connection validation.

- [ ] **Step 5: Commit Utility integration**

```bash
git add apps/desktop/src/utility apps/desktop/src/main/provider-utility-client.ts apps/desktop/test packages/contracts tests/integration
git commit -m "feat: integrate direct media providers"
```

---

### Task 17: Add Four Flat Provider Settings Rows And Typed IPC

**Files:**
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/provider-settings-service.test.ts`
- Test: `apps/desktop/test/provider-configuration-coordinator.test.ts`
- Create: `apps/desktop/test/provider-settings.test.tsx`
- Test: `tests/e2e/provider-settings.electron.spec.ts`

**Interfaces:**
- Consumes: safe schema-v3 profiles, exact built-in model bindings, bearer/Kling credential inputs, atomic Registry activation, and non-generative probe metadata.
- Produces: disabled DashScope Direct Media, OpenAI Image, Volcengine Ark, and Kling Video starter rows with compact inline editing and safe Validate/Test semantics.

- [ ] **Step 1: Write starter, IPC, interaction, and layout tests**

Assert seven total starters after fresh install, exact adapter/provider/model IDs,
secrets absent from list responses, Kling two fields clearing after handoff, one
expanded row, no dialog/secondary window, result-origin editing, and connection
labels driven only by the Utility capability summary. Providers without a safe
probe, including OpenAI-compatible Text, use `Validate` and the success copy
`Configuration valid`; OpenAI Image uses `Test` and may say `Connection
successful`. Also assert unknown/missing capability metadata fails closed to
`Validate`, atomic failure preserves the active snapshot, keyboard order is stable,
and 1280x800 plus 390x844 screenshots have no overlap.

```tsx
expect(screen.getByRole("button", { name: "Validate Kling Video" })).toBeEnabled();
expect(screen.queryByRole("dialog")).toBeNull();
await user.click(screen.getByRole("button", { name: "Edit OpenAI Image" }));
expect(screen.getAllByTestId("provider-editor")).toHaveLength(1);
```

- [ ] **Step 2: Run settings tests and verify RED**

Run: `pnpm vitest run apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-settings.test.tsx packages/contracts/test/ipc.test.ts`

Expected: FAIL because direct-media starters, credential union, result origins, and compact controls are absent.

- [ ] **Step 3: Implement starters, typed credential input, and inline controls**

Use exact initial models: DashScope current reviewed Vision/Image/Video entries, `gpt-image-2`, `doubao-seedream-5-0-260128`, `doubao-seedance-2-0-260128`, and `kling-v3`. Built-in model descriptors are verified only when their exact binding tests pass. Do not expose a free-form model editor for direct providers.

```ts
const starterFactories = [
  createOpenAiStarterProfile,
  createComfyUiStarterProfile,
  createRunningHubStarterProfile,
  createDashScopeMediaStarterProfile,
  createOpenAiImageStarterProfile,
  createVolcengineArkStarterProfile,
  createKlingVideoStarterProfile,
] as const;

type ProviderCredentialInput =
  | { readonly kind: "bearer"; readonly secret: string }
  | { readonly access_key: string; readonly kind: "kling-access-secret"; readonly secret_key: string };
```

The settings list response receives `connection_mode` only from
`ProviderUtilityControl.listConnectionCapabilities()` after the snapshot is
prepared/activated. Do not persist it in schema-v3 profiles and do not accept it in
Renderer save input. The button dispatches the existing typed connection action;
Main checks the active Utility capability again before returning mode-specific copy.

- [ ] **Step 4: Run renderer and Electron E2E GREEN**

Run: `pnpm vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts packages/contracts/test/ipc.test.ts`

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts`

Expected: PASS at both viewports with one inline editor, short continuous focus
flow, no nested window, and no billable generation request. Fixture request logs
must show no HTTP for `Validate` and only the exact OpenAI model GET for `Test`.

- [ ] **Step 5: Commit the settings flow**

```bash
git add apps/desktop/src/main apps/desktop/src/preload apps/desktop/src/renderer packages/contracts apps/desktop/test tests/e2e
git commit -m "feat: configure direct media providers"
```

---

### Task 18: Add The Consolidated M5C Local Evidence Gate

**Files:**
- Create: `vitest.m5c-coverage.config.ts`
- Create: `scripts/run-m5c-tests.mjs`
- Create: `scripts/run-m5c-coverage.mjs`
- Create: `scripts/run-m5c-repeat.mjs`
- Create: `scripts/run-m5c-gate.mjs`
- Create: `scripts/m5c-audit.mjs`
- Modify: `package.json`
- Modify: `scripts/verify-package.mjs`
- Modify: `README.md`
- Modify: `.superpowers/sdd/progress.md`
- Modify: `docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md`
- Create: `tests/contract/m5c-evidence.test.ts`
- Create: `tests/contract/m5c-production-boundaries.test.ts`

**Interfaces:**
- Consumes: clean M5C candidate SHA, all focused suites, coverage, repeat scenarios, Electron E2E, build/package/smoke, and production scans.
- Produces: candidate-bound `test-results/m5c/<sha>/local` evidence, phase records, audit PASS, and no remote CI trigger.

- [ ] **Step 1: Write evidence rejection and production scan tests**

Reject missing/wrong-SHA/expired phase files, skipped required phases, coverage below 85% lines or 80% branches, absent 20-run async repeat, failed E2E/package smoke, Python/vendor SDK/runtime fixture references, test grants, secrets, signed URLs, sibling paths, and a non-clean candidate.

```ts
expect(() => auditM5c({ ...evidence, candidate_sha: OTHER_SHA }))
  .toThrow("M5C evidence is not bound to the candidate");
expect(scanProductionPackage(packageRoot)).not.toContain("Pixelle-Video");
```

- [ ] **Step 2: Run evidence tests and verify RED**

Run: `pnpm vitest run tests/contract/m5c-evidence.test.ts tests/contract/m5c-production-boundaries.test.ts`

Expected: FAIL because M5C gate and audit scripts do not exist.

- [ ] **Step 3: Implement phase-isolated local gate scripts**

Add scripts:

```json
{
  "m5c:audit": "node scripts/m5c-audit.mjs",
  "m5c:gate": "node scripts/run-m5c-gate.mjs",
  "test:m5c": "node scripts/run-m5c-tests.mjs",
  "test:m5c:coverage": "node scripts/run-m5c-coverage.mjs",
  "test:m5c:repeat": "node scripts/run-m5c-repeat.mjs"
}
```

The gate records check, Python characterization, provider contracts, focused M5C, coverage, repeat, Electron E2E, desktop build, package verification, native smoke, and production scan as separate JSON phases. It never invokes `gh`, `git push`, or a workflow dispatch.

- [ ] **Step 4: Run the complete clean local M5C gate**

Run: `pnpm m5c:gate`

Expected: PASS with all M2-M5C regression tests, at least 85% provider-adapter lines, at least 80% branches, 20/20 async repeat attempts, both settings viewports, package verification, native smoke, no residual onePix process, and candidate-bound evidence.

- [ ] **Step 5: Audit the candidate and update progress**

Run: `pnpm m5c:audit`

Expected: exit 0 with `local_status: LOCAL_PASS`, `trusted_ci_status: DEFERRED_NOT_RUN`, no blockers, and the current candidate SHA.

- [ ] **Step 6: Request final independent spec and quality reviews**

Review the complete diff against `docs/superpowers/specs/2026-08-02-m5c-direct-media-providers-design.md`. Resolve every P0-P2 finding with a focused RED/GREEN commit and rerun the affected phase plus `pnpm m5c:audit`.

- [ ] **Step 7: Commit the M5C gate and local milestone state**

```bash
git add package.json scripts vitest.m5c-coverage.config.ts tests/contract README.md .superpowers/sdd/progress.md docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md
git commit -m "test: seal m5c direct media providers"
```

Do not push or run GitHub Actions. Continue directly to M5D after the local candidate and independent reviews pass.

---

## Self-Review Result

- Spec coverage: Tasks 1-18 cover all seven providers, typed resources, Registry factories, schema-v3 profiles, credentials, control/media transports, parameter binding, async persistence/recovery/cancel, output security, Utility/Standard composition, Agent-safe metadata, flat UI, characterization, and consolidated local evidence.
- Scope: each provider adapter is independently reviewable; shared contracts precede all vendor slices; product integration follows passing protocol adapters.
- Placeholder scan: the plan contains no deferred implementation markers or unspecified error/testing steps.
- Type consistency: `DirectMediaProtocolBinding`, `DirectMediaUploadGrant`, `DirectMediaTaskBindingStore`, `AsyncDirectMediaProtocol`, `DirectMediaResourceResolver`, and `DirectMediaResultMaterializer` are introduced before first consumption.
- Execution policy: focused local tests run per task; only Task 18 runs the complete local gate; remote CI remains deferred to the unified M5B-M8 candidate.
