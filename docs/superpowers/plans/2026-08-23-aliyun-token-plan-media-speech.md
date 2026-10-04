# Alibaba Token Plan Media And Speech Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the unified Agent-only Token Plan profile with image generation/editing, asynchronous video, TTS, and synchronous ASR through deterministic onePix pipelines.

**Architecture:** Token Plan media reuses the existing direct-media and direct-speech lifecycle kernels while retaining Token Plan-specific protocol bindings and fixed authority. ASR adds a narrow provider-neutral model port and deterministic Pipeline stage; every media input is task-owned and every output is locally verified and committed.

**Tech Stack:** strict TypeScript, Zod, Vitest, Provider Registry, injected HTTP/media/resource/finalizer ports, FFprobe-backed media validation, JSON task artifacts.

**Spec:** `docs/superpowers/specs/2026-08-23-aliyun-token-plan-provider-design.md`

## Global Constraints

- This plan starts only after `2026-08-23-aliyun-token-plan-foundation-text-vision.md` passes its gate.
- The existing `aliyun-token-plan-personal` profile and one encrypted credential are extended; do not create per-capability profiles.
- Token Plan remains `agent-interactive` only and media is executed only through `pipeline.execute`.
- Image/video/audio URLs never cross Renderer IPC; committed task-owned artifacts are the only outputs.
- Async video submission is persisted once and recovered without duplicate submission.
- No vendor SDK, shell, curl, local path input, arbitrary URL input, or silent model fallback is allowed.
- Every behavior change follows RED → GREEN → refactor and ends with a focused commit.

---

### Task 1: Add Token Plan Media Catalog Bindings

**Files:**
- Modify: `packages/provider-adapters/src/token-plan/catalog.ts`
- Modify: `packages/provider-adapters/src/token-plan/contracts.ts`
- Modify: `packages/provider-adapters/test/fixtures/token-plan-personal-catalog-2026-08-23.json`
- Modify: `packages/provider-adapters/test/token-plan-catalog.test.ts`
- Create: `packages/provider-adapters/src/token-plan/media-parameters.ts`
- Test: `packages/provider-adapters/test/token-plan-media-parameters.test.ts`

**Interfaces:**
- Consumes: unified Token Plan catalog from the foundation plan.
- Produces: exact image, video, and TTS model descriptors and parameter validators.

- [ ] **Step 1: Write failing catalog and validator tests**

Assert exact models and modalities:

```ts
const expected = {
  "qwen-image-3.0-pro": ["image"],
  "wan2.7-image": ["image"],
  "wan2.7-image-pro": ["image"],
  "qwen-audio-3.0-tts-plus": ["speech"],
  "happyhorse-1.1-t2v": ["video"],
  "happyhorse-1.1-i2v": ["video"],
  "happyhorse-1.1-r2v": ["video"],
};
```

Test accepted/rejected image sizes, reference counts, video resolution/ratio/
duration, input roles, TTS format/sample rate/voice, unknown parameters, NaN,
and prototype pollution.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-catalog.test.ts packages/provider-adapters/test/token-plan-media-parameters.test.ts --reporter=dot
```

Expected: FAIL because the media models and validators are absent.

- [ ] **Step 3: Add immutable bindings and closed validators**

Add reviewed operation constants:

```ts
export const TOKEN_PLAN_IMAGE_PATH =
  "/api/v1/services/aigc/multimodal-generation/generation";
export const TOKEN_PLAN_VIDEO_PATH =
  "/api/v1/services/aigc/video-generation/video-synthesis";
export const TOKEN_PLAN_TASK_PATH = "/api/v1/tasks";
export const TOKEN_PLAN_TTS_PATH =
  "/api/v1/services/audio/tts/SpeechSynthesizer";
```

Use model-specific Zod schemas and canonical parameter projection. Keep
unknown values out of provider request bodies.

- [ ] **Step 4: Run tests and typecheck**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-catalog.test.ts packages/provider-adapters/test/token-plan-media-parameters.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/catalog.ts packages/provider-adapters/src/token-plan/contracts.ts packages/provider-adapters/src/token-plan/media-parameters.ts packages/provider-adapters/test/fixtures/token-plan-personal-catalog-2026-08-23.json packages/provider-adapters/test/token-plan-catalog.test.ts packages/provider-adapters/test/token-plan-media-parameters.test.ts
git commit -m "feat: add token plan media catalog"
```

### Task 2: Extract Configurable DashScope Media Kernels

**Files:**
- Modify: `packages/provider-adapters/src/dashscope/image-adapter.ts`
- Modify: `packages/provider-adapters/src/dashscope/video-adapter.ts`
- Modify: `packages/provider-adapters/src/dashscope/registration.ts`
- Create: `packages/provider-adapters/src/dashscope/media-kernel-authority.ts`
- Test: `packages/provider-adapters/test/dashscope-image.test.ts`
- Test: `packages/provider-adapters/test/dashscope-video.test.ts`
- Test: `packages/provider-adapters/test/dashscope-registration.test.ts`

**Interfaces:**
- Produces: internal `DashScopeMediaKernelAuthority` with exact adapter/provider/origin/path/model-policy callbacks.
- Preserves: byte-equivalent ordinary DashScope requests and failure mappings.

- [ ] **Step 1: Add failing equivalence and foreign-authority tests**

Snapshot current ordinary DashScope request targets/bodies/results. Assert the
kernel rejects an authority with an unreviewed host, path, adapter, provider,
or output policy.

- [ ] **Step 2: Run and confirm RED for the new authority contract**

```bash
pnpm exec vitest run packages/provider-adapters/test/dashscope-image.test.ts packages/provider-adapters/test/dashscope-video.test.ts packages/provider-adapters/test/dashscope-registration.test.ts --reporter=dot
```

Expected: FAIL only on the new authority tests; existing characterization stays green.

- [ ] **Step 3: Extract the minimal shared kernel**

Move only shared lifecycle behavior: task-owned resource resolution, request
deadlines, submit/poll/cancel, task binding persistence, result download,
probing, materialization, and normalized errors. Keep ordinary DashScope and
Token Plan request/response builders, identities, model switches, paths, and
result-host policies in separate binding modules.

- [ ] **Step 4: Prove no ordinary behavior drift**

```bash
pnpm exec vitest run packages/provider-adapters/test/dashscope-image.test.ts packages/provider-adapters/test/dashscope-video.test.ts packages/provider-adapters/test/dashscope-registration.test.ts --reporter=dot
pnpm test:direct-media-providers
pnpm typecheck
```

Expected: PASS with unchanged ordinary DashScope fixtures.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/dashscope/media-kernel-authority.ts packages/provider-adapters/src/dashscope/image-adapter.ts packages/provider-adapters/src/dashscope/video-adapter.ts packages/provider-adapters/src/dashscope/registration.ts packages/provider-adapters/test/dashscope-image.test.ts packages/provider-adapters/test/dashscope-video.test.ts packages/provider-adapters/test/dashscope-registration.test.ts
git commit -m "refactor: extract dashscope media kernels"
```

### Task 3: Implement Token Plan Image Generation And Editing

**Files:**
- Create: `packages/provider-adapters/src/token-plan/image-adapter.ts`
- Create: `packages/provider-adapters/src/token-plan/image-codec.ts`
- Modify: `packages/provider-adapters/src/token-plan/registration.ts`
- Create: `packages/provider-adapters/test/token-plan-image.test.ts`
- Create: `packages/provider-adapters/test/fixtures/token-plan-image.json`
- Modify: `apps/desktop/src/utility/provider/direct-media-composition.ts`

**Interfaces:**
- Consumes: configurable media kernel and Task 1 bindings.
- Produces: Token Plan registration `createImage` and direct-media recovery/materialization integration.

- [ ] **Step 1: Write failing image conformance tests**

Cover prompt-only and reference-image requests for all three models, exact sync
target/body, model-specific limits, response URL extraction from
`output.choices[*].message.content[*].image`, redirects, unsupported origins,
oversized/invalid image output, cancellation, task ownership, artifact commit,
and zero raw URL/path leakage.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-image.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
```

Expected: FAIL because `createImage` is absent.

- [ ] **Step 3: Implement the strict image adapter**

Build the exact official multimodal request shape. Resolve reference images
through task-owned resources. Parse one reviewed upstream image result, fetch
through the guarded media transport, validate redirect origin at every hop,
probe dimensions/content, and atomically commit one image artifact.

- [ ] **Step 4: Run tests and direct-media gate**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-image.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
pnpm test:direct-media-providers
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/image-adapter.ts packages/provider-adapters/src/token-plan/image-codec.ts packages/provider-adapters/src/token-plan/registration.ts packages/provider-adapters/test/token-plan-image.test.ts packages/provider-adapters/test/fixtures/token-plan-image.json apps/desktop/src/utility/provider/direct-media-composition.ts apps/desktop/test/utility-provider-host.test.ts
git commit -m "feat: add token plan image adapter"
```

### Task 4: Implement Token Plan Asynchronous Video

**Files:**
- Create: `packages/provider-adapters/src/token-plan/video-adapter.ts`
- Create: `packages/provider-adapters/src/token-plan/video-codec.ts`
- Modify: `packages/provider-adapters/src/token-plan/registration.ts`
- Create: `packages/provider-adapters/test/token-plan-video.test.ts`
- Create: `packages/provider-adapters/test/fixtures/token-plan-video.json`
- Modify: `apps/desktop/src/utility/provider/direct-media-composition.ts`

**Interfaces:**
- Produces: `createVideo`, exact video input-role catalog, async recovery, and guarded cancellation.
- Consumes: existing `DirectMediaTaskBindingStore` and configurable DashScope lifecycle kernel.

- [ ] **Step 1: Write failing async lifecycle tests**

Test T2V/I2V/R2V request shapes, `X-DashScope-Async: enable`, task ID
persistence before poll, RUNNING/SUCCEEDED/FAILED mapping, 15-second bounded
poll policy through injected clock, restart recovery without resubmit, guarded
cancel, expired task, output-host/download/probe/commit, and exact input roles.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-video.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
```

Expected: FAIL because Token Plan Video bindings and factory are absent.

- [ ] **Step 3: Implement the video adapter**

Use fixed submit and `/api/v1/tasks/{task_id}` targets. Persist one accepted
upstream task binding before the first poll. Build model-specific input and
parameter objects; reject unsupported roles rather than dropping them. Reuse
only the shared lifecycle/materialization kernel.

- [ ] **Step 4: Run tests and direct-media gate**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-video.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
pnpm test:direct-media-providers
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/video-adapter.ts packages/provider-adapters/src/token-plan/video-codec.ts packages/provider-adapters/src/token-plan/registration.ts packages/provider-adapters/test/token-plan-video.test.ts packages/provider-adapters/test/fixtures/token-plan-video.json apps/desktop/src/utility/provider/direct-media-composition.ts apps/desktop/test/utility-provider-host.test.ts
git commit -m "feat: add token plan video adapter"
```

### Task 5: Add A DashScope Binary TTS Codec

**Files:**
- Modify: `packages/provider-adapters/src/tts/binding.ts`
- Modify: `packages/provider-adapters/src/tts/catalog.ts`
- Modify: `packages/provider-adapters/src/tts/adapter.ts`
- Modify: `packages/provider-adapters/src/tts/request.ts`
- Modify: `packages/provider-adapters/src/tts/response.ts`
- Create: `packages/provider-adapters/src/tts/provider-codecs/dashscope-token-plan.ts`
- Modify: `packages/provider-adapters/src/tts/provider-codecs/index.ts`
- Test: `packages/provider-adapters/test/direct-tts-adapter.test.ts`
- Test: `packages/provider-adapters/test/tts-binding-catalog.test.ts`

**Interfaces:**
- Produces: codec ID `dashscope-token-plan-binary` and fixed binary request/response mapping.
- Preserves: all seven existing TTS providers byte-for-byte.

- [ ] **Step 1: Write failing codec tests**

Assert the exact TTS POST body, Bearer placement, binary body acceptance,
content-type/status validation, maximum bytes, abort cleanup, and rejection of
the codec on non-Token-Plan binding identities.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/direct-tts-adapter.test.ts packages/provider-adapters/test/tts-binding-catalog.test.ts packages/provider-adapters/test/tts-request-codecs.test.ts packages/provider-adapters/test/tts-response-codecs.test.ts --reporter=dot
```

Expected: FAIL because the codec is not registered.

- [ ] **Step 3: Implement the binary codec without changing shared auth**

Map `SpeechSynthesisRequest` to:

```ts
{
  model: "qwen-audio-3.0-tts-plus",
  input: { text, voice, format, sample_rate },
}
```

The adapter streams bytes only into `DirectSpeechAudioFinalizerPort`; it never
returns them or writes a caller path. Add `longanhuan_v3.6`, `mp3`, and `24000`
as reviewed catalog defaults.

- [ ] **Step 4: Run speech gates and typecheck**

```bash
pnpm exec vitest run packages/provider-adapters/test/direct-tts-adapter.test.ts packages/provider-adapters/test/tts-binding-catalog.test.ts packages/provider-adapters/test/tts-request-codecs.test.ts packages/provider-adapters/test/tts-response-codecs.test.ts --reporter=dot
pnpm test:speech-providers
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/tts/binding.ts packages/provider-adapters/src/tts/catalog.ts packages/provider-adapters/src/tts/adapter.ts packages/provider-adapters/src/tts/request.ts packages/provider-adapters/src/tts/response.ts packages/provider-adapters/src/tts/provider-codecs/dashscope-token-plan.ts packages/provider-adapters/src/tts/provider-codecs/index.ts packages/provider-adapters/test/direct-tts-adapter.test.ts packages/provider-adapters/test/tts-binding-catalog.test.ts packages/provider-adapters/test/tts-request-codecs.test.ts packages/provider-adapters/test/tts-response-codecs.test.ts
git commit -m "feat: add token plan tts codec"
```

### Task 6: Compose Token Plan TTS In The Unified Registration

**Files:**
- Modify: `packages/provider-adapters/src/token-plan/registration.ts`
- Modify: `apps/desktop/src/utility/provider/tts-composition.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/main/provider-capability-catalog.ts`
- Test: `apps/desktop/test/utility-provider-host.test.ts`
- Test: `apps/desktop/test/provider-capability-catalog.test.ts`

**Interfaces:**
- Produces: unified Token Plan registration `createSpeech` and profile-scoped voice catalog.
- Consumes: binary codec from Task 5 and Agent-only scope from the foundation plan.

- [ ] **Step 1: Write failing composition tests**

Assert one profile creates Text, Vision, Image, Video, and Speech factories;
the TTS model is visible only in Agent catalog; Direct resolution fails; the
voice catalog is fixed and construction performs no HTTP or filesystem I/O.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-capability-catalog.test.ts --reporter=dot
```

Expected: FAIL because Token Plan registration lacks Speech.

- [ ] **Step 3: Wire the codec into the unified registration**

Do not dispatch the Token Plan profile through the ordinary `direct-tts`
template identity. Construct the shared TTS adapter behind the Token Plan
registration with its exact Token Plan binding and the profile's existing
credential/context. Publish the fixed voice catalog under the same profile ID.

- [ ] **Step 4: Run tests and typecheck**

```bash
pnpm exec vitest run apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-capability-catalog.test.ts --reporter=dot
pnpm test:speech-providers
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/registration.ts apps/desktop/src/utility/provider/tts-composition.ts apps/desktop/src/utility/provider/host.ts apps/desktop/src/main/provider-capability-catalog.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-capability-catalog.test.ts
git commit -m "feat: compose token plan speech"
```

### Task 7: Add Provider-Neutral Audio Transcription Contracts

**Files:**
- Create: `packages/model-ports/src/generation/transcription.ts`
- Modify: `packages/model-ports/src/generation/index.ts`
- Modify: `packages/model-ports/src/provider/descriptor.ts`
- Modify: `packages/provider-adapters/src/core/registry.ts`
- Modify: `packages/application/src/capability.ts`
- Test: `packages/model-ports/test/transcription.test.ts`
- Test: `packages/provider-adapters/test/registry.test.ts`

**Interfaces:**
- Produces: `AudioTranscriptionPort`, request/result schemas, capability `transcription`, and `resolveTranscription` on Registry/lease.

- [ ] **Step 1: Write failing contract and Registry tests**

Test exact strict request/result shapes, one task-owned audio resource,
task-ownership mismatch, language-hint bounds, prompt bounds, non-empty bounded
transcript, Registry capability/factory agreement, scope isolation, retain, and
unavailable errors.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/model-ports/test/transcription.test.ts packages/provider-adapters/test/registry.test.ts --reporter=dot
```

Expected: FAIL because the capability and port do not exist.

- [ ] **Step 3: Implement the narrow port**

Use the exact interfaces from the design. Add `createTranscription` to
`ProviderAdapterRegistration`, `resolveTranscription` to snapshot/lease, and
extend descriptor/default/catalog schemas only where transcription is a valid
capability. Do not add Electron, SDK, filesystem, or transport types to
model-ports.

- [ ] **Step 4: Run deterministic-core tests and typecheck**

```bash
pnpm exec vitest run packages/model-ports/test/transcription.test.ts packages/provider-adapters/test/registry.test.ts --reporter=dot
pnpm test:deterministic-core
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/model-ports/src/generation/transcription.ts packages/model-ports/src/generation/index.ts packages/model-ports/src/provider/descriptor.ts packages/provider-adapters/src/core/registry.ts packages/application/src/capability.ts packages/model-ports/test/transcription.test.ts packages/provider-adapters/test/registry.test.ts
git commit -m "feat: add audio transcription port"
```

### Task 8: Implement Token Plan ASR

**Files:**
- Create: `packages/provider-adapters/src/token-plan/asr-adapter.ts`
- Create: `packages/provider-adapters/src/token-plan/asr-codec.ts`
- Modify: `packages/provider-adapters/src/token-plan/catalog.ts`
- Modify: `packages/provider-adapters/src/token-plan/registration.ts`
- Create: `packages/provider-adapters/test/token-plan-asr.test.ts`
- Create: `packages/provider-adapters/test/fixtures/token-plan-asr.json`
- Modify: `apps/desktop/src/utility/provider/host.ts`

**Interfaces:**
- Produces: Token Plan `createTranscription` for `qwen-audio-3.0-asr-flash`.
- Consumes: task-owned resources and fixed multimodal-generation path.

- [ ] **Step 1: Write failing ASR conformance tests**

Cover exact request content type `input_audio`, URL-free bounded Base64,
language hints/prompt, supported media formats/duration/size, strict transcript
response, duplicate keys, oversized response, authentication/rate limit,
abort, task ownership, Direct scope rejection, and construction-time zero I/O.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-asr.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
```

Expected: FAIL because `createTranscription` is absent.

- [ ] **Step 3: Implement synchronous ASR**

Resolve/probe the audio resource, encode within documented limits, send one
strict synchronous multimodal request, and normalize only the reviewed
transcript shape. Reject file-transcription and streaming model aliases; the
Personal-plan catalog model is exactly `qwen-audio-3.0-asr-flash`.

- [ ] **Step 4: Run tests and typecheck**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-asr.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/asr-adapter.ts packages/provider-adapters/src/token-plan/asr-codec.ts packages/provider-adapters/src/token-plan/catalog.ts packages/provider-adapters/src/token-plan/registration.ts packages/provider-adapters/test/token-plan-asr.test.ts packages/provider-adapters/test/fixtures/token-plan-asr.json apps/desktop/src/utility/provider/host.ts apps/desktop/test/utility-provider-host.test.ts
git commit -m "feat: add token plan speech recognition"
```

### Task 9: Add Deterministic Transcription Pipeline Execution

**Files:**
- Create: `packages/pipelines/src/transcription/definition.ts`
- Create: `packages/pipelines/src/transcription/runner.ts`
- Modify: `packages/pipelines/src/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `packages/agent-execution/src/capability-runner.ts`
- Test: `packages/pipelines/test/transcription-pipeline.test.ts`
- Test: `packages/agent-execution/test/capability-runner.test.ts`
- Test: `apps/desktop/test/utility-runtime.test.ts`

**Interfaces:**
- Produces: versioned `audio-transcription@1.0.0` Pipeline and Agent capability command through `pipeline.execute`.
- Consumes: Agent-scoped task admission and `resolveTranscription`.

- [ ] **Step 1: Write failing Pipeline and Agent tests**

Assert deterministic stage order, exact selection, Agent scope persistence,
Direct/Batch Token Plan rejection, cancellation, sanitized failure, transcript
artifact/task result, retry/resume behavior, and no direct adapter call from
Agent code.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/pipelines/test/transcription-pipeline.test.ts packages/agent-execution/test/capability-runner.test.ts apps/desktop/test/utility-runtime.test.ts --reporter=dot
```

Expected: FAIL because the Pipeline is unregistered.

- [ ] **Step 3: Implement and register the Pipeline**

The Pipeline validates a task-owned audio input, resolves the exact scoped port,
executes ASR once, persists sanitized events and the transcript result, and
returns through the existing task coordinator. Agent planning references this
capability, but execution remains the existing `pipeline.execute` command.

- [ ] **Step 4: Run Pipeline gates and typecheck**

```bash
pnpm exec vitest run packages/pipelines/test/transcription-pipeline.test.ts packages/agent-execution/test/capability-runner.test.ts apps/desktop/test/utility-runtime.test.ts --reporter=dot
pnpm test:deterministic-core
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/pipelines/src/transcription/definition.ts packages/pipelines/src/transcription/runner.ts packages/pipelines/src/index.ts apps/desktop/src/utility/runtime.ts packages/agent-execution/src/capability-runner.ts packages/pipelines/test/transcription-pipeline.test.ts packages/agent-execution/test/capability-runner.test.ts apps/desktop/test/utility-runtime.test.ts
git commit -m "feat: execute token plan transcription pipeline"
```

### Task 10: Media And Speech Completion Gate

**Files:**
- Create: `scripts/quality/token-plan/media-speech-audit.mjs`
- Create: `scripts/run-token-plan-media-speech-gate.mjs`
- Modify: `package.json`
- Create: `docs/quality/token-plan-media-speech-completion.md`

**Interfaces:**
- Consumes: Tasks 1–9 and foundation gate.
- Produces: offline proof for image, video, TTS, ASR, scope, recovery, and artifact safety.

- [ ] **Step 1: Write a failing aggregate audit**

Require exact model/binding fixtures, ordinary DashScope equivalence, all
media/speech tests, async recovery, output-host scans, artifact probes,
Agent-only admission, no curl/SDK/path leaks, typecheck, and both existing media
and speech provider gates.

- [ ] **Step 2: Run and confirm RED**

```bash
node scripts/quality/token-plan/media-speech-audit.mjs
```

Expected: FAIL until the completion record and aggregate commands are present.

- [ ] **Step 3: Implement the aggregate gate**

Add `token-plan:media-speech:gate` and a requirement-to-evidence completion
record. Genuine provider output is optional and never embedded; offline
fixtures are authoritative for CI.

- [ ] **Step 4: Run the complete gate**

```bash
pnpm token-plan:foundation:gate
pnpm token-plan:media-speech:gate
pnpm typecheck
git diff --check
```

Expected: PASS with no dirty generated artifacts.

- [ ] **Step 5: Commit**

```bash
git add scripts/quality/token-plan/media-speech-audit.mjs scripts/run-token-plan-media-speech-gate.mjs package.json docs/quality/token-plan-media-speech-completion.md
git commit -m "test: gate token plan media and speech"
```
