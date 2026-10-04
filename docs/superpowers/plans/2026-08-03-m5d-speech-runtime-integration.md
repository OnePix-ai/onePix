# M5D Speech And Runtime Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Register production Edge and ComfyUI Speech through task-bound Provider Registry leases, remove production deterministic fallback, and prove the complete path with candidate-bound local evidence.

**Architecture:** Stable Speech contracts remain in `@onepix/model-ports`; `@onepix/provider-adapters` owns Registry registrations, Workflow-to-Speech orchestration, and Provider failure normalization. `@onepix/media/node` owns closed FFmpeg audio processing, while Electron Utility owns Edge runtime isolation, task artifact publication, ProviderHost composition, and Standard task overlays.

**Tech Stack:** TypeScript 7, Zod 4, Electron Utility Process, React 19, Vitest 4, Playwright, `ws@8.21.0`, FFmpeg/ffprobe, pnpm 11.

## Global Constraints

- Production execution has no deterministic Speech fallback and ignores `ONEPIX_SPEECH_ADAPTER`.
- Deterministic Speech is constructed only when the existing explicit fixture capability flag is true.
- Edge uses only `https://speech.platform.bing.com`, no credential, no proxy, no result origin, and no Renderer-provided URL/header/SSML.
- ComfyUI direct Speech binds only the reviewed `resources/workflows/compiled/comfyui/tts-edge.json` bundle and the M5B Workflow runtime.
- Started and resumed tasks use one exact persisted `ProviderRegistryLease`; settings changes affect only newly started tasks.
- Audio output is task-owned, bounded to 64 MiB and 3,600 seconds, and verified after any conversion.
- Provider failures contain no source text, SSML, trusted client material, full URL, path, raw body, runtime exception, or external task reference.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`, `esbuild`, and `electron-winstaller`.
- No task runs `git push`, workflow dispatch, or GitHub Actions. Cross-platform CI remains deferred until all local migration work is complete.
- Use test-first red-green-refactor cycles and commit only after the task's focused tests and typecheck pass.

---

## File Map

### Provider Contracts And Settings

- `packages/model-ports/src/provider/snapshot.ts`: add the closed Edge endpoint and preserve all existing endpoint credential rules.
- `packages/contracts/src/ipc.ts`: allow credential-free Edge profiles without weakening HTTPS or ComfyUI Renderer contracts.
- `apps/desktop/src/main/provider-settings-catalog.ts`: own built-in Edge profile creation and idempotent existing-snapshot catalog upgrades.
- `apps/desktop/src/main/provider-settings-service.ts`: call the catalog upgrade before publishing startup settings.

### Audio Processing And Provider Adapters

- `packages/media/src/node/speech-audio-processor.ts`: closed WAV/MP3 FFmpeg conversion and final probe over owned bytes.
- `packages/provider-adapters/src/speech/contracts.ts`: injected artifact-finalizer contract used by Workflow-backed Speech.
- `packages/provider-adapters/src/speech/provider-speech-adapter.ts`: normalize M3 Speech errors and unknown failures to M5 Provider failures.
- `packages/provider-adapters/src/speech/workflow-speech-adapter.ts`: submit, collect, finalize, and cancel one reviewed Workflow as `SpeechSynthesisPort`.
- `packages/provider-adapters/src/speech/edge-registration.ts`: exact Edge profile/model registration and factory.
- `packages/provider-adapters/src/comfyui/registration.ts`: expose both Workflow and Speech from the reviewed ComfyUI registration.

### Electron Utility And Standard Runtime

- `apps/desktop/src/utility/speech/artifacts.ts`: task artifact writer, artifact reader, media processor bridge, and Workflow Speech finalizer.
- `apps/desktop/src/utility/speech/edge-runtime.ts`: isolate the reviewed Edge Read Aloud protocol over `ws`, with a pinned DNS agent, stream bounds, XML escaping, timeout, and cancellation.
- `apps/desktop/src/utility/provider/host.ts`: build Edge and Speech-capable ComfyUI registrations in immutable snapshots.
- `apps/desktop/src/utility/index.ts`: compose Speech runtime dependencies and remove the process-global adapter selector.
- `apps/desktop/src/utility/standard/services.ts`: resolve Speech from the exact task lease and map operation failures.
- `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`: compact Edge row and explicit enabled toggle without nested UI.

### Evidence

- `scripts/m5d/**`, `scripts/run-m5d-*.mjs`, and `vitest.m5d-coverage.config.ts`: candidate-bound local gate following the hardened M5C evidence model.
- `tests/contract/m5d-*.test.ts` and `tests/e2e/provider-settings.electron.spec.ts`: production boundaries and user-path proof.
- `README.md`, `docs/migration/m5d-completion-audit.md`, migration program, and SDD progress: exact local/trusted status.

---

### Task 1: Add The Closed Edge Provider Endpoint

**Files:**
- Modify: `packages/model-ports/src/provider/snapshot.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/model-ports/test/provider-contracts.test.ts`
- Modify: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Produces: `ProviderEndpoint` variant `{ kind: "edge-speech"; origin: "https://speech.platform.bing.com"; proxy: null }`.
- Preserves: schema version 3 and every existing HTTPS/ComfyUI credential invariant.

- [x] **Step 1: Write failing endpoint and IPC tests**

Add table-driven assertions that parse the exact Edge profile and reject a changed host, path, port, proxy, result origin, `credential_kind !== "none"`, or any `credential_ref`:

```ts
const edgeEndpoint = {
  kind: "edge-speech",
  origin: "https://speech.platform.bing.com",
  proxy: null,
} as const;

expect(providerEndpointSchema.parse(edgeEndpoint)).toEqual(edgeEndpoint);
for (const endpoint of [
  { ...edgeEndpoint, origin: "https://example.com" },
  { ...edgeEndpoint, origin: "https://speech.platform.bing.com/v1" },
  { ...edgeEndpoint, proxy: { origin: "https://proxy.example" } },
]) expect(() => providerEndpointSchema.parse(endpoint)).toThrow();
```

Assert an enabled Edge Renderer profile is valid with
`credential_configured: false`, while enabled generic HTTPS still rejects it.

- [x] **Step 2: Run the focused tests and confirm RED**

Run:

```bash
pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/contracts/test/ipc.test.ts
```

Expected: FAIL because `edge-speech` is not in `providerEndpointSchema`.

- [x] **Step 3: Implement the exact endpoint refinement**

Add a literal schema and branch endpoint-specific credential validation:

```ts
const edgeSpeechOrigin = "https://speech.platform.bing.com" as const;
const edgeSpeechEndpointSchema = z.object({
  kind: z.literal("edge-speech"),
  origin: z.literal(edgeSpeechOrigin),
  proxy: z.null(),
}).strict();

if (profile.endpoint.kind === "edge-speech") {
  rejectCredential(profile, context);
  rejectResultOrigins(profile, context);
}
```

Keep the generic HTTPS and exact-loopback ComfyUI branches byte-for-byte
equivalent in behavior. Update Renderer refinement to reject configured
credentials for both `comfyui-local` and `edge-speech`.

- [x] **Step 4: Run focused tests and typecheck**

Run:

```bash
pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/contracts/test/ipc.test.ts
pnpm typecheck
```

Expected: all selected tests PASS and typecheck exits 0.

- [x] **Step 5: Commit the endpoint contract**

```bash
git add packages/model-ports/src/provider/snapshot.ts packages/contracts/src/ipc.ts packages/model-ports/test/provider-contracts.test.ts packages/contracts/test/ipc.test.ts packages/provider-adapters/test/comfyui-workflow.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts docs/superpowers/plans/2026-08-03-m5d-speech-runtime-integration.md
git commit -m "feat: add closed edge speech endpoint"
```

---

### Task 2: Upgrade Built-In Speech Profiles Idempotently

**Files:**
- Create: `apps/desktop/src/main/provider-settings-catalog.ts`
- Create: `apps/desktop/test/provider-settings-catalog.test.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/test/provider-settings-service.test.ts`
- Modify: `apps/desktop/test/provider-settings-migration.test.ts`

**Interfaces:**
- Consumes: schema-version-3 `ProviderConfigSnapshotBody` from Task 1.
- Produces:

```ts
export interface ProviderCatalogUpgrade {
  readonly body: ProviderConfigSnapshotBody;
  readonly changed: boolean;
}

export function upgradeBuiltInProviderCatalog(
  body: ProviderConfigSnapshotBody,
  nextProfileId: () => ProviderProfileId,
): ProviderCatalogUpgrade;
```

- [x] **Step 1: Write failing catalog-upgrade tests**

Cover new install, existing M5C snapshot, enabled ComfyUI, an existing Speech
default, ambiguous Edge identities, and a second identical upgrade. Assert:

```ts
const first = upgradeBuiltInProviderCatalog(existingBody, nextProfileId);
const second = upgradeBuiltInProviderCatalog(first.body, nextProfileId);

expect(first.changed).toBe(true);
expect(first.body.profiles.find((profile) =>
  profile.provider_id === "edge-speech"
)).toMatchObject({ enabled: false, credential_kind: "none" });
expect(first.body.profiles.find((profile) =>
  profile.provider_id === "comfyui.local"
)?.models[0]?.capabilities).toEqual(["speech", "workflow"]);
expect(second).toEqual({ body: first.body, changed: false });
expect(nextProfileId).toHaveBeenCalledTimes(1);
```

Verify an existing `defaults.speech` is unchanged and one uniquely enabled
Speech model becomes the default only when no default exists.

- [x] **Step 2: Run the focused tests and confirm RED**

```bash
pnpm vitest run apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-settings-migration.test.ts
```

Expected: FAIL because the catalog upgrade module is missing.

- [x] **Step 3: Implement pure catalog upgrade logic**

Create the exact disabled Edge profile with a verified
`edge-read-aloud` Speech model. Canonicalize model capabilities in Provider
capability order and return frozen parsed data. Reject duplicate or mismatched
built-in identities:

```ts
const edgeMatches = body.profiles.filter(({ provider_id, adapter }) =>
  provider_id === "edge-speech" || adapter.id === "edge-speech"
);
if (edgeMatches.length > 1 || edgeMatches.some((profile) =>
  profile.provider_id !== "edge-speech" ||
  profile.adapter.version !== "1.0.0"
)) throw new TypeError("Built-in provider catalog is invalid");
```

Increment revision exactly once when changed. Do not inspect or modify secret
records; preserve `credential_ref` values as opaque references.

- [x] **Step 4: Integrate startup persistence**

After `migrateProviderSnapshotBody(parsed)`, call the upgrade before
`createSnapshot`. When `changed` is true, atomically write the canonical body
before assigning `#current`:

```ts
const upgraded = upgradeBuiltInProviderCatalog(
  migrateProviderSnapshotBody(parsed),
  options.nextProfileId,
);
const snapshot = deepFreeze(options.createSnapshot(upgraded.body));
if (upgraded.changed) await options.file.writeAtomic(encodeSnapshotBody(snapshot));
```

Use the same Edge starter helper for a brand-new settings file so first startup
does not require a second migration pass.

- [x] **Step 5: Run tests, restart-idempotence check, and typecheck**

```bash
pnpm vitest run apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-settings-migration.test.ts
pnpm typecheck
```

Expected: PASS; the mocked atomic writer records one upgrade write and zero
writes on the second startup.

- [x] **Step 6: Commit the settings catalog upgrade**

```bash
git add apps/desktop/src/main/provider-settings-catalog.ts apps/desktop/src/main/provider-settings-service.ts apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-settings-migration.test.ts docs/superpowers/plans/2026-08-03-m5d-speech-runtime-integration.md
git commit -m "feat: upgrade built-in speech providers"
```

---

### Task 3: Add Closed Verified Speech Audio Processing

**Files:**
- Create: `packages/media/src/node/speech-audio-processor.ts`
- Create: `packages/media/test/speech-audio-processor.test.ts`
- Modify: `packages/media/src/node/index.ts`

**Interfaces:**
- Produces:

```ts
export interface SpeechAudioProcessRequest {
  readonly budget: {
    readonly max_bytes: number;
    readonly max_duration_seconds: number;
  };
  readonly bytes: Uint8Array;
  readonly correlation_id: string;
  readonly format: "mp3" | "wav";
  readonly task_id: TaskId;
}

export interface VerifiedSpeechAudio {
  readonly bytes: Uint8Array;
  readonly channels: number;
  readonly duration_seconds: number;
  readonly format: "mp3" | "wav";
  readonly sample_rate: number;
}

export class VerifiedSpeechAudioProcessor {
  process(
    request: SpeechAudioProcessRequest,
    signal: AbortSignal,
  ): Promise<VerifiedSpeechAudio>;
}
```

- [x] **Step 1: Write failing processor tests with fake supervisor and workspace**

Assert the exact closed FFmpeg argv for WAV and MP3, copied input bytes,
64 MiB maximum, cancellation, process failure, empty candidate, wrong probe,
duration overflow, cleanup, and no path/text in diagnostics. The WAV command
must be equivalent to:

```ts
[
  "-nostdin", "-hide_banner", "-loglevel", "error",
  "-i", "pipe:0", "-map_metadata", "-1", "-vn", "-sn", "-dn",
  "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le",
  candidate.path,
]
```

The MP3 branch uses `libmp3lame`, `96k`, one channel, and 24 kHz. Both run
with `shell: false` through `MediaProcessSupervisor` and re-probe the candidate.

- [x] **Step 2: Run the processor test and confirm RED**

```bash
pnpm vitest run packages/media/test/speech-audio-processor.test.ts
```

Expected: FAIL because `VerifiedSpeechAudioProcessor` is missing.

- [x] **Step 3: Implement owned processing**

Snapshot and copy the plain request, validate task/correlation IDs and bounds,
create one `TaskMediaWorkspace`, pass source bytes as bounded binary stdin,
read the single candidate with no-follow checks, verify magic/container via
ffprobe, and always clean the workspace unless termination failure requires
deferred recovery.

Return only copied final bytes and measured metadata. Convert even when the
source may already match so the final container and codec are deterministic.

- [x] **Step 4: Run focused media regression and typecheck**

```bash
pnpm vitest run packages/media/test/speech-audio-processor.test.ts packages/media/test/media-executor.test.ts packages/media/test/process-supervisor.test.ts
pnpm typecheck
```

Expected: PASS with no real process spawn in the unit suite.

- [x] **Step 5: Commit the audio processor**

```bash
git add packages/media/src/node/speech-audio-processor.ts packages/media/src/node/index.ts packages/media/test/speech-audio-processor.test.ts docs/superpowers/plans/2026-08-03-m5d-speech-runtime-integration.md
git commit -m "feat: verify speech audio outputs"
```

---

### Task 4: Add Provider Speech Normalization And Workflow Bridge

**Files:**
- Create: `packages/provider-adapters/src/speech/contracts.ts`
- Create: `packages/provider-adapters/src/speech/provider-speech-adapter.ts`
- Create: `packages/provider-adapters/src/speech/workflow-speech-adapter.ts`
- Create: `packages/provider-adapters/src/speech/index.ts`
- Create: `packages/provider-adapters/test/provider-speech-adapter.test.ts`
- Create: `packages/provider-adapters/test/workflow-speech-adapter.test.ts`
- Modify: `packages/provider-adapters/src/index.ts`

**Interfaces:**
- Produces:

```ts
export interface WorkflowSpeechArtifactFinalizerPort {
  finalize(
    input: {
      readonly artifact: GenerationArtifactRef;
      readonly budget: SpeechBudget;
      readonly correlation_id: string;
      readonly format: SpeechFormat;
      readonly task_id: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly artifact: SpeechSynthesisResult["artifact"];
    readonly channels: number;
    readonly duration_seconds: number;
    readonly format: SpeechFormat;
    readonly sample_rate: number;
  }>;
}

export class ProviderSpeechAdapter implements SpeechSynthesisPort {
  constructor(options: {
    readonly adapter: AdapterIdentity;
    readonly inner: SpeechSynthesisPort;
    readonly model_id: string;
    readonly provider_id: string;
  });
}

export class WorkflowSpeechAdapter implements SpeechSynthesisPort {
  constructor(options: {
    readonly adapter: AdapterIdentity;
    readonly finalizer: WorkflowSpeechArtifactFinalizerPort;
    readonly port: WorkflowExecutionPort;
    readonly selection: CapabilitySelection;
  });
}
```

- [x] **Step 1: Write failing Provider normalization tests**

For every `SpeechDiagnostic.code`, cancellation state, retry flag, malformed
result, unknown thrown value, and secret-bearing detail, assert exact
`ProviderOperationError.failure`. Example:

```ts
await expect(adapter.synthesize(request, signal)).rejects.toMatchObject({
  failure: {
    adapter: EDGE_ADAPTER,
    code: "NETWORK_UNAVAILABLE",
    correlation_id: request.correlation_id,
    detail: "Speech provider operation failed",
    model_id: "edge-read-aloud",
    phase: "connect",
    provider_id: "edge-speech",
    retryable: true,
  },
});
```

Assert the serialized failure excludes source text, bearer strings, URLs,
paths, and the original exception message.

- [x] **Step 2: Write failing Workflow Speech lifecycle tests**

Assert exact submit parameters `text`, `voice`, `speed`, empty artifacts,
optional resource ownership, submit/collect correlation, exactly one audio
artifact, finalizer call, final result schema, reference-audio rejection for a
bundle without that binding, and one cancel after post-submit abort.

Use a deferred collect to prove abort calls:

```ts
expect(port.cancel).toHaveBeenCalledWith({
  correlation_id: request.correlation_id,
  external_task_ref: submission.external_task_ref,
  task_id: request.task_id,
}, expect.any(AbortSignal));
```

- [x] **Step 3: Run both tests and confirm RED**

```bash
pnpm vitest run packages/provider-adapters/test/provider-speech-adapter.test.ts packages/provider-adapters/test/workflow-speech-adapter.test.ts
```

Expected: FAIL because the Speech modules do not exist.

- [x] **Step 4: Implement strict failure normalization**

Parse the request first to obtain a safe correlation ID, call the inner port,
parse its result, and convert only recognized Speech diagnostics. Unknown
values become fixed `UPSTREAM_UNAVAILABLE` or `OUTPUT_INVALID` summaries; an
aborted signal always wins and maps to `CANCELLED`.

- [x] **Step 5: Implement Workflow submit/collect/finalize/cancel**

Keep the external task reference in method-local state only. Use
`AbortSignal.timeout(5_000)` for best-effort cancellation, preserve an existing
`ProviderOperationError`, and map finalizer failures to `DOWNLOAD_FAILED`.
Require one audio artifact owned by the request task and an empty diagnostics
array before finalization.

- [x] **Step 6: Run focused tests, registry regression, and typecheck**

```bash
pnpm vitest run packages/provider-adapters/test/provider-speech-adapter.test.ts packages/provider-adapters/test/workflow-speech-adapter.test.ts packages/provider-adapters/test/registry.test.ts
pnpm typecheck
```

Expected: PASS.

- [x] **Step 7: Commit Provider Speech core**

```bash
git add packages/provider-adapters/src/speech packages/provider-adapters/src/index.ts packages/provider-adapters/test/provider-speech-adapter.test.ts packages/provider-adapters/test/workflow-speech-adapter.test.ts docs/superpowers/plans/2026-08-03-m5d-speech-runtime-integration.md
git commit -m "feat: add provider speech adapters"
```

---

### Task 5: Register ComfyUI Speech Through The Reviewed Workflow

**Files:**
- Modify: `packages/provider-adapters/src/comfyui/registration.ts`
- Modify: `packages/provider-adapters/src/comfyui/index.ts`
- Delete: `packages/model-ports/src/speech/comfyui-adapter.ts`
- Modify: `packages/model-ports/src/speech/index.ts`
- Modify: `packages/model-ports/test/speech.test.ts`
- Modify: `packages/provider-adapters/test/comfyui-workflow.test.ts`
- Modify: `packages/provider-adapters/test/registry.test.ts`
- Modify: `apps/desktop/test/provider-workflow-host.test.ts`

**Interfaces:**
- Consumes: `WorkflowSpeechAdapter` and
  `WorkflowSpeechArtifactFinalizerPort` from Task 4.
- Produces: `ComfyUiRegistrationDependencies extends ComfyUiAdapterDependencies`
  with required `speechFinalizer` when the pinned model declares `speech`.

- [x] **Step 1: Write failing exact-registration tests**

Build a profile whose model capabilities are `['speech', 'workflow']` and a
catalog containing the reviewed `tts-edge` bundle. Assert descriptor
capabilities, `createSpeech`, `resolveSpeech`, exact bundle selection, model
identity pinning, and rejection when `tts-edge` is absent, duplicated,
wrong-provider, wrong-adapter, wrong-model, or lacks an audio output.

Assert a disabled legacy ComfyUI profile can build dormant registration with
both declared model capabilities and no live runtime creation.

- [x] **Step 2: Run ComfyUI and Registry tests and confirm RED**

```bash
pnpm vitest run packages/provider-adapters/test/comfyui-workflow.test.ts packages/provider-adapters/test/registry.test.ts apps/desktop/test/provider-workflow-host.test.ts
```

Expected: FAIL because ComfyUI descriptor declares only `workflow` and has no
`createSpeech`.

- [x] **Step 3: Extend registration without duplicating Workflow runtime**

Pin one `tts-edge` bundle using exact descriptor identity and canonical JSON.
Create a helper that constructs `ComfyUiWorkflowAdapter` from the same pinned
profile, model, bundle, concurrency, bindings, resources, transport, and
materializer used by `createWorkflow`:

```ts
createSpeech(model, context) {
  assertOperationalSpeechContext(context.profile, model, pinnedProfile, profileJson);
  return new WorkflowSpeechAdapter({
    adapter: ADAPTER,
    finalizer: dependencies.speechFinalizer,
    port: createWorkflowPort(model, ttsEdgeBundle, context),
    selection: {
      model_id: model.model_id,
      provider_id: model.provider_id,
      workflow_id: ttsEdgeBundle.descriptor.workflow_id,
    },
  });
}
```

Do not change explicit `resolveWorkflow` behavior for `tts-index2` or other
catalog entries.

After the Workflow-backed adapter passes, remove the exported legacy M3
`ComfyUiSpeechAdapter` and `ComfyUiExactOriginTransport` implementation whose
generic `/api/prompt` body bypasses reviewed bundles. Preserve request/result
contracts and migrate useful cancellation/redaction assertions to the new
Workflow Speech tests.

- [x] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/provider-adapters/test/comfyui-workflow.test.ts packages/provider-adapters/test/registry.test.ts packages/model-ports/test/speech.test.ts apps/desktop/test/provider-workflow-host.test.ts
pnpm typecheck
```

Expected: PASS.

- [x] **Step 5: Commit ComfyUI Speech registration**

```bash
git add packages/provider-adapters/src/comfyui/registration.ts packages/provider-adapters/src/comfyui/index.ts packages/model-ports/src/speech/comfyui-adapter.ts packages/model-ports/src/speech/index.ts packages/model-ports/test/speech.test.ts packages/provider-adapters/test/comfyui-workflow.test.ts packages/provider-adapters/test/registry.test.ts apps/desktop/test/provider-workflow-host.test.ts
git commit -m "feat: register comfyui speech workflow"
```

---

### Task 6: Add Exact Edge Speech Registration

**Files:**
- Create: `packages/provider-adapters/src/speech/edge-registration.ts`
- Create: `packages/provider-adapters/test/edge-speech-registration.test.ts`
- Modify: `packages/provider-adapters/src/speech/index.ts`
- Modify: `packages/provider-adapters/test/registry.test.ts`

**Interfaces:**
- Consumes: M3 `EdgeSpeechAdapter`, `NetworkCapability`,
  `SpeechTransportPort`, `VerifiedEdgeSpeechProbePort`, and
  `SpeechArtifactWriterPort`.
- Produces:

```ts
export interface EdgeSpeechRegistrationDependencies {
  readonly artifactWriter: SpeechArtifactWriterPort;
  readonly connectionProbe: (signal: AbortSignal) => Promise<void>;
  readonly network: NetworkCapability;
  readonly probe: VerifiedEdgeSpeechProbePort;
  readonly transport: SpeechTransportPort;
}

export function createEdgeSpeechRegistration(
  profile: SafeProviderProfile,
  dependencies: EdgeSpeechRegistrationDependencies,
): ProviderAdapterRegistration;
```

- [x] **Step 1: Write failing registration matrix tests**

Assert the exact descriptor, model catalog, remote-safe probe, `createSpeech`,
retry values from profile limits, result adapter identity, and disposal.
Reject every drift dimension: provider ID, adapter version, endpoint kind or
origin, credential, result origin, unverified model, wrong capability,
duplicate model, output modality, and parameter schema.

- [x] **Step 2: Run tests and confirm RED**

```bash
pnpm vitest run packages/provider-adapters/test/edge-speech-registration.test.ts packages/provider-adapters/test/registry.test.ts
```

Expected: FAIL because `createEdgeSpeechRegistration` is missing.

- [x] **Step 3: Implement pinned registration and Provider wrapper**

Build `EdgeSpeechAdapter` only from captured own dependencies. Use profile
limits exactly:

```ts
retry: {
  base_delay_ms: profile.limits.retry_base_delay_ms,
  max_attempts: Math.min(profile.limits.max_attempts, 3),
  max_elapsed_ms: profile.limits.total_timeout_ms,
}
```

Wrap it in `ProviderSpeechAdapter` so operation failures cross the Registry
boundary only as safe Provider errors. The registration owns no credential and
performs no I/O during construction.

- [x] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run packages/provider-adapters/test/edge-speech-registration.test.ts packages/provider-adapters/test/registry.test.ts packages/model-ports/test/speech.test.ts
pnpm typecheck
```

Expected: PASS.

- [x] **Step 5: Commit Edge registration**

```bash
git add packages/provider-adapters/src/speech/edge-registration.ts packages/provider-adapters/src/speech/index.ts packages/provider-adapters/test/edge-speech-registration.test.ts packages/provider-adapters/test/registry.test.ts
git commit -m "feat: register edge speech provider"
```

---

### Task 7: Isolate The Edge Runtime And Artifact Finalization In Utility

**Files:**
- Create: `apps/desktop/src/utility/speech/artifacts.ts`
- Create: `apps/desktop/src/utility/speech/edge-runtime.ts`
- Create: `apps/desktop/test/utility-speech-artifacts.test.ts`
- Create: `apps/desktop/test/utility-edge-speech-runtime.test.ts`
- Modify: `apps/desktop/src/utility/speech/adapters.ts`
- Modify: `apps/desktop/package.json`
- Modify: `pnpm-lock.yaml`
- Create: `resources/third-party/ws/LICENSE`
- Create: `resources/third-party/ws/NOTICE.md`
- Create: `resources/third-party/ws/SOURCE.json`

**Interfaces:**
- Consumes: `VerifiedSpeechAudioProcessor` from Task 3 and Provider Speech
  ports from Tasks 4-6.
- Produces:

```ts
export interface UtilityEdgeSpeechRuntime {
  readonly connectionProbe: (signal: AbortSignal) => Promise<void>;
  readonly network: NetworkCapability;
  readonly transport: SpeechTransportPort;
  dispose(): void;
}

export function createUtilityEdgeSpeechRuntime(options: {
  readonly authorizeOrigin: (
    origin: string,
    signal: AbortSignal,
  ) => Promise<AuthorizedOrigin>;
  readonly clientFactory?: EdgeTtsClientFactory;
  readonly limits: ProviderExecutionLimits;
}): UtilityEdgeSpeechRuntime;

export function createUtilityWorkflowSpeechFinalizer(options: {
  readonly artifactStore: ArtifactStore;
  readonly ids: Pick<UtilityStandardIds, "nextArtifactId">;
  readonly processor: VerifiedSpeechAudioProcessor;
}): WorkflowSpeechArtifactFinalizerPort;
```

- [x] **Step 1: Write failing artifact bridge tests**

Assert exact ArtifactStore correlation, one source record, source byte copy,
processor request bounds, converted publication path, final ArtifactRef, task
ownership, missing/duplicate record rejection, digest mismatch, cancellation,
and no publication after failed processing.

- [x] **Step 2: Write failing Edge runtime tests**

Inject a fake client and pinned origin authorization. Assert:

- WAV maps to `riff-24khz-16bit-mono-pcm`;
- MP3 maps to `audio-24khz-96kbitrate-mono-mp3`;
- `<>&\"'` source characters are escaped before runtime SSML creation;
- speed and voice are exact;
- chunks are copied and bounded to 64 MiB;
- empty and truncated streams reject;
- abort/timeout destroys stream and closes client once;
- success closes client once;
- the pinned DNS agent rejects a different hostname and serves only the
  authorized address set;
- logger stays disabled and raw runtime errors never escape.

- [x] **Step 3: Run Utility tests and confirm RED**

```bash
pnpm vitest run apps/desktop/test/utility-speech-artifacts.test.ts apps/desktop/test/utility-edge-speech-runtime.test.ts
```

Expected: FAIL because both Utility modules are missing.

- [x] **Step 4: Install the pinned runtime without changing allowBuilds**

Run:

```bash
pnpm --filter @onepix/desktop add msedge-tts@2.0.7 --save-exact
```

Then run `pnpm ignored-builds`. `msedge-tts` must not appear as an approved
build and `pnpm-workspace.yaml` must remain unchanged. Inspect the installed
package to confirm `dist/` exists before any lifecycle script. Copy the exact
MIT license and record package/version/source/integrity in
`resources/third-party/msedge-tts/`.

The `msedge-tts` install required an unauthorized lifecycle decision, so the
fallback was selected: the dependency was removed and `EdgeTtsClientFactory`
was implemented over the existing M3 `EdgeRawProtocolFramePort` with exact
`ws@8.21.0` and `@types/ws@8.18.1` desktop dependencies. `allowBuilds` was not
widened.

- [x] **Step 5: Implement the Utility artifact bridge**

Move the existing artifact writer out of `adapters.ts` into `artifacts.ts`.
Add the Workflow finalizer that reads an exact task-owned artifact, calls the
processor, and publishes final bytes through that writer. Preserve existing
artifact ID/digest/path semantics.

- [x] **Step 6: Implement the runtime facade and pinned agent**

Keep all `ws` imports in `edge-runtime.ts`. Snapshot methods as own functions,
keep logging disabled, construct a fresh client per attempt, authorize the
literal origin before socket creation, and pass an HTTPS agent whose `lookup`
can return only the authorized addresses. Race metadata connection and stream
completion against one profile deadline and the caller signal.

- [x] **Step 7: Run tests, dependency policy, build, and typecheck**

```bash
pnpm vitest run apps/desktop/test/utility-speech-artifacts.test.ts apps/desktop/test/utility-edge-speech-runtime.test.ts apps/desktop/test/utility-speech-adapters.test.ts
pnpm ignored-builds
pnpm typecheck
pnpm --filter @onepix/desktop build
```

Expected: all commands PASS; `allowBuilds` still lists only the three approved
packages.

- [x] **Step 8: Commit Utility Speech runtime**

```bash
git add apps/desktop/src/utility/speech apps/desktop/test/utility-speech-artifacts.test.ts apps/desktop/test/utility-edge-speech-runtime.test.ts apps/desktop/test/utility-speech-adapters.test.ts apps/desktop/package.json pnpm-lock.yaml resources/third-party/ws
git commit -m "feat: compose verified edge speech runtime"
```

---

### Task 8: Compose Speech Registrations In ProviderHost

**Files:**
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/provider/index.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/test/provider-workflow-host.test.ts`
- Modify: `apps/desktop/test/utility-runtime.test.ts`

**Interfaces:**
- Consumes: Edge registration, Edge runtime, ComfyUI Speech finalizer, exact
  Provider snapshots.
- Produces: `UtilityProviderHostDependencies.speech` with factories captured by
  each immutable Registry build.

- [x] **Step 1: Write failing ProviderHost composition tests**

Add enabled and disabled Edge profiles and Speech-capable ComfyUI profiles.
Assert preparation is side-effect free, connection test is explicit, Edge
runtime is not created for other adapters, dormant Edge does not open a socket,
`retainCurrent().resolveSpeech()` returns exact ports, activation retires old
registrations only after their last lease, and restore rebuilds the persisted
snapshot.

- [x] **Step 2: Run host tests and confirm RED**

```bash
pnpm vitest run apps/desktop/test/provider-workflow-host.test.ts apps/desktop/test/utility-runtime.test.ts
```

Expected: FAIL with unsupported `edge-speech@1.0.0` or missing ComfyUI Speech
dependencies.

- [x] **Step 3: Extend ProviderHost dependency shape**

Add closed injected factories:

```ts
readonly speech: {
  readonly artifactWriter: SpeechArtifactWriterPort;
  readonly createEdgeRuntime: (
    profile: SafeProviderProfile,
  ) => UtilityEdgeSpeechRuntime;
  readonly probe: VerifiedEdgeSpeechProbePort;
  readonly workflowFinalizer: WorkflowSpeechArtifactFinalizerPort;
};
```

Build `createEdgeSpeechRegistration()` for exact Edge identities. Extend
dormant registration so descriptor capabilities match model capabilities and
factory readiness validation remains exact.

- [x] **Step 4: Compose real Utility dependencies**

Create one shared `VerifiedSpeechAudioProcessor` factory over the verified
FFmpeg runtime and Utility media root. Pass its probe to Edge and its
artifact-backed finalizer to ComfyUI. Authorize Edge through the existing
`ProviderEndpointPolicy` and never through global `fetch` or environment proxy
variables.

- [x] **Step 5: Run host tests, build, and typecheck**

```bash
pnpm vitest run apps/desktop/test/provider-workflow-host.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/utility-edge-speech-runtime.test.ts
pnpm typecheck
pnpm --filter @onepix/desktop build
```

Expected: PASS.

- [x] **Step 6: Commit ProviderHost Speech composition**

```bash
git add apps/desktop/src/utility/provider/host.ts apps/desktop/src/utility/provider/index.ts apps/desktop/src/utility/index.ts apps/desktop/test/provider-workflow-host.test.ts apps/desktop/test/utility-runtime.test.ts
git commit -m "feat: compose speech provider snapshots"
```

---

### Task 9: Bind Standard Speech To The Exact Task Lease

**Files:**
- Modify: `apps/desktop/src/utility/standard/services.ts`
- Modify: `apps/desktop/src/utility/standard/content-service.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/speech/adapters.ts`
- Modify: `apps/desktop/test/standard-services.test.ts`
- Modify: `apps/desktop/test/utility-speech-adapters.test.ts`
- Modify: `apps/desktop/test/utility-runtime.test.ts`
- Modify: `tests/integration/standard-provider.test.ts`
- Modify: `tests/integration/standard-media.test.ts`

**Interfaces:**
- Consumes: `lease.defaults.speech` and `lease.resolveSpeech()`.
- Produces: a task-local `StandardAssetPort` whose direct Speech port belongs to
  the same lease as Text, direct media, and Workflow capabilities.

- [x] **Step 1: Write failing two-snapshot Speech tests**

Create leases A and B with distinct Speech ports and defaults. Start Task A,
activate B, start Task B, and assert exact results/selections. Add cases for:

- missing Speech default with local mode: fixed `CONFIG_MISSING` at first
  Speech call;
- missing Speech default with Workflow mode: Workflow Speech succeeds;
- `resolveSpeech` Provider failure: safe mapped Standard error;
- operation-time Provider failure: safe mapped Standard error;
- fixture mode: deterministic Speech works and writes the fixture audit;
- production mode: deterministic factory and old selector are never called.

- [x] **Step 2: Run Standard tests and confirm RED**

```bash
pnpm vitest run apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-runtime.test.ts tests/integration/standard-provider.test.ts
```

Expected: FAIL because task assets still close over process-global Speech.

- [x] **Step 3: Replace the shared production Speech port**

Keep deterministic Speech only in the fixture branch. In task creation:

```ts
const speechSelection = lease.defaults.speech;
const taskSpeech = speechSelection === undefined
  ? unavailableSpeech("Speech provider is not configured")
  : resolveTaskSpeech(lease, speechSelection);
```

Create task assets with `taskSpeech`; do not include
`localSpeechRegistration()` in production. Wrap `synthesizeSpeech` so
operation-time `ProviderOperationError` uses `mapProviderFailure()` before it
crosses the Pipeline boundary.

- [x] **Step 4: Remove the production environment selector**

Delete `readUtilitySpeechAdapterSetting` use and any process startup read of
`ONEPIX_SPEECH_ADAPTER`. Retain only an explicit deterministic factory used by
fixture composition and focused M3 tests. Search must return no production
reference:

```bash
rg -n 'ONEPIX_SPEECH_ADAPTER|localSpeechRegistration' apps packages scripts electron-builder.yml
```

Expected: no match outside tests that assert its rejection/removal.

- [x] **Step 5: Run focused tests, integration, and typecheck**

```bash
pnpm vitest run apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-runtime.test.ts tests/integration/standard-provider.test.ts packages/model-ports/test/speech.test.ts
pnpm typecheck
```

Expected: PASS.

- [x] **Step 6: Commit task-bound Standard Speech**

```bash
git add apps/desktop/src/utility/standard/services.ts apps/desktop/src/utility/standard/content-service.ts apps/desktop/src/utility/index.ts apps/desktop/src/utility/speech/adapters.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-speech-adapters.test.ts apps/desktop/test/utility-runtime.test.ts tests/integration/standard-provider.test.ts tests/integration/standard-media.test.ts
git commit -m "feat: bind standard speech to task leases"
```

---

### Task 10: Add The Compact Edge Settings Flow

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/provider-settings.test.tsx`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `apps/desktop/test/fixtures/renderer-layout-electron-main.cjs`
- Modify: `tests/e2e/provider-settings.electron.spec.ts`

**Interfaces:**
- Consumes: credential-free Edge Renderer profile contract and Provider IPC.
- Produces: one inline Edge editor with enable, timeout, concurrency, test,
  save, and status controls.

- [x] **Step 1: Write failing component tests**

Assert Edge displays a read-only `Microsoft Edge Speech` service value and
does not render `origin`, `proxy_origin`, `result_origins`, `api_key`, access
key, secret key, Workflow refresh, or nested dialog controls. Assert every
provider row now has one explicit checkbox/toggle bound to `enabled`.

Exercise disabled-to-enabled save, failed save, connection pending/success,
concurrent row operations, and canonical committed profile replacement.

- [x] **Step 2: Run component tests and confirm RED**

```bash
pnpm vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL because Edge is treated as generic HTTPS and no enabled control
is rendered.

- [x] **Step 3: Implement Edge-specific compact editing**

Add `isEdgeSpeech(profile)`. Make validation, credential handling, test-button
availability, and draft creation treat Edge like a closed credential-free
provider while preserving its endpoint object exactly.

Render the enabled control as the existing compact checkbox/toggle style:

```tsx
<label className="provider-checkbox provider-enabled-control">
  <input
    checked={enabled}
    disabled={busy}
    onChange={(event) => setEnabled(event.currentTarget.checked)}
    type="checkbox"
  />
  <span>Enabled</span>
</label>
```

Do not add a modal, wizard, nested card, separate Speech page, or explanatory
feature copy.

- [x] **Step 4: Add layout constraints and E2E assertions**

Use existing spacing, <=8px radii, stable action dimensions, wrapping labels,
and a constrained read-only service value. In Playwright, expand Edge, enable,
save, test, collapse, and verify no overlap at desktop and narrow viewport.
Network calls remain fixture-controlled.

- [x] **Step 5: Run component, E2E, build, and typecheck**

```bash
pnpm vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx
pnpm playwright test tests/e2e/provider-settings.electron.spec.ts --workers=1
pnpm typecheck
pnpm --filter @onepix/desktop build
```

Expected: PASS with no console or page errors.

- [x] **Step 6: Commit the settings flow**

```bash
git add apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/fixtures/renderer-layout-electron-main.cjs tests/e2e/provider-settings.electron.spec.ts
git commit -m "feat: add compact edge speech settings"
```

---

### Task 11: Prove End-To-End Speech Runtime Boundaries

**Files:**
- Create: `tests/contract/m5d-speech-runtime.contract.test.ts`
- Create: `tests/contract/m5d-production-boundaries.test.ts`
- Create: `tests/integration/m5d-speech-runtime.test.ts`
- Modify: `tests/e2e/quick-create.electron.spec.ts`
- Modify: `scripts/verify-package.mjs`
- Modify: `scripts/verify-package.runtime.mjs`
- Modify: `tests/contract/package-config.test.ts`
- Modify: `electron-builder.yml`
- Modify: `apps/desktop/electron.vite.config.ts`
- Modify: `resources/third-party/ws/LICENSE`
- Modify: `resources/third-party/ws/NOTICE.md`
- Modify: `resources/third-party/ws/SOURCE.json`

**Interfaces:**
- Consumes: complete Tasks 1-10 runtime.
- Produces: offline proof of Edge/Comfy Registry resolution, task lease
  isolation, packaged dependency legality, and zero production fallback.

- [x] **Step 1: Write failing contract boundary tests**

Assert production source/package inputs:

- contain the exact Edge adapter/runtime and reviewed Comfy bundle;
- contain no `ONEPIX_SPEECH_ADAPTER`, deterministic production registration,
  raw ComfyUI `/api/prompt` Speech path, legacy source implementation, sibling-repository path,
  fixture runtime, arbitrary Edge origin, or credential literal;
- include pinned `ws@8.21.0`, `@types/ws@8.18.1`, and exact MIT evidence;
- package the exact `resources/third-party/ws/` license evidence on
  every desktop target;
- preserve exact `allowBuilds`;
- reject a mutated package fixture containing each forbidden material.

- [x] **Step 2: Write failing offline integration scenarios**

Use fake Edge client and ComfyUI fixture transport to prove:

1. Edge WAV local Speech completes and publishes measured task audio.
2. ComfyUI `tts-edge` direct Speech submits the reviewed graph, materializes
   MP3, converts to requested WAV, and publishes measured task audio.
3. Reference audio on direct `tts-edge` fails without fallback.
4. Explicit Workflow Speech still accepts a matching reviewed Workflow.
5. Task A remains on snapshot A after B activates.
6. Resume restores A from `ProviderSnapshotStore`.
7. Cancel closes Edge and cancels an owned ComfyUI prompt.
8. Twenty in-process runs produce identical safe summaries and zero external
   connections.

- [x] **Step 3: Run contract/integration tests and confirm RED**

```bash
pnpm vitest run tests/contract/m5d-speech-runtime.contract.test.ts tests/contract/m5d-production-boundaries.test.ts tests/integration/m5d-speech-runtime.test.ts
```

Expected: FAIL until package/source lists and integration composition include
all M5D material.

- [x] **Step 4: Update package verification and E2E fixture**

Add exact M5D production source paths to package verification. Include runtime
dependency and notice in package checks without authorizing build scripts.
Extend Quick Create fixture to activate configured Speech through Provider IPC
and assert completed audio/video output plus exact provider snapshot trace.

- [x] **Step 5: Run focused tests and native package smoke**

```bash
pnpm vitest run tests/contract/m5d-speech-runtime.contract.test.ts tests/contract/m5d-production-boundaries.test.ts tests/integration/m5d-speech-runtime.test.ts tests/contract/package-config.test.ts
ONEPIX_M4_FIXTURE_CAPABILITIES=1 pnpm playwright test tests/e2e/quick-create.electron.spec.ts --workers=1
pnpm --filter @onepix/desktop build
pnpm package:current
```

Expected: every command PASS without external provider traffic.

- [x] **Step 6: Commit runtime boundary proof**

```bash
git add tests/contract/m5d-speech-runtime.contract.test.ts tests/contract/m5d-production-boundaries.test.ts tests/integration/m5d-speech-runtime.test.ts tests/e2e/quick-create.electron.spec.ts scripts/verify-package.mjs tests/contract/package-config.test.ts electron-builder.yml
git commit -m "test: prove m5d speech runtime boundaries"
```

---

### Task 12: Seal The Candidate-Bound M5D Local Gate

**Files:**
- Create: `scripts/m5d/evidence.mjs`
- Create: `scripts/m5d/package-material.mjs`
- Create: `scripts/m5d/provider-source-paths.mjs`
- Create: `scripts/m5d-audit.mjs`
- Create: `scripts/m5d-audit.runtime.mjs`
- Create: `scripts/run-m5d-tests.mjs`
- Create: `scripts/run-m5d-tests.runtime.mjs`
- Create: `scripts/run-m5d-coverage.mjs`
- Create: `scripts/run-m5d-repeat.mjs`
- Create: `scripts/run-m5d-gate.mjs`
- Create: `vitest.m5d-coverage.config.ts`
- Create: `docs/migration/m5d-completion-audit.md`
- Modify: `package.json`
- Modify: `scripts/verify-package.mjs`
- Modify: `tests/contract/package-config.test.ts`
- Modify: `README.md`
- Modify: `docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md`
- Modify: `.superpowers/sdd/progress.md`

**Interfaces:**
- Consumes: hardened M5C evidence primitives and complete M5D implementation.
- Produces: `pnpm m5d:gate` and `pnpm m5d:audit` with exact candidate-local
  status.

- [x] **Step 1: Write failing evidence and production-material tests**

Extend M5C evidence tests or add M5D cases proving rejection of missing,
extra, stale, symlinked, wrong-order, wrong-generation, wrong-safe-snapshot,
wrong-commit, wrong-hash, dirty-checkout, pre-package-only, and externally
connected evidence.

Require exact phase order:

```ts
[
  "check",
  "speech-contracts",
  "focused-tests",
  "coverage",
  "repeat",
  "e2e",
  "desktop-build",
  "package-verification",
  "native-smoke",
  "production-scan",
]
```

- [x] **Step 2: Run evidence tests and confirm RED**

```bash
pnpm vitest run tests/contract/m5d-evidence.test.ts tests/contract/m5d-production-boundaries.test.ts tests/contract/package-config.test.ts
```

Expected: FAIL because M5D gate scripts and source lists are absent.

- [x] **Step 3: Implement the focused suite and coverage gate**

Include model Speech tests, Provider Speech/Registry/ComfyUI/Edge tests,
Utility runtime/artifact/host/Standard tests, settings tests, and M5D
contract/integration tests. Set thresholds:

```ts
thresholds: {
  branches: 80,
  functions: 85,
  lines: 85,
  statements: 85,
}
```

The repeat runner emits twenty machine-readable reports with
`external_connections: 0`, `paid_operations: 0`, exact safe result digest, and
candidate metadata.

- [x] **Step 4: Implement the consolidated gate and audit**

Reuse M5C canonical JSON, SHA-256, safe snapshot, generation claim, freshness,
and exact-file-set validation. `m5d:gate` must reject a dirty worktree and bind
all phase records to exact committed HEAD. Run the bounded full-regression
`check` before installing the M5A root preload, capture clean snapshots before
and after it, and require the guarded gate to consume that exact in-memory
result as phase 1. The remaining nine phases stay under M5A network audit.
`m5d:audit` may report only:

```json
{
  "local_status": "LOCAL_PASS",
  "trusted_ci_status": "DEFERRED_NOT_RUN"
}
```

It must never call `gh`, `git push`, or a workflow dispatch command.

- [x] **Step 5: Update documentation without overstating M5**

Document M5D local completion criteria and exact commands. State that M5
remains incomplete until M5E and deferred trusted evidence pass. Record the
standing local-first CI strategy and leave all GitHub workflows untouched.

- [x] **Step 6: Commit the gate before generating final evidence**

```bash
git add scripts/m5d scripts/m5d-audit.mjs scripts/m5d-audit.runtime.mjs scripts/run-m5d-check.runtime.mjs scripts/run-m5d-tests.mjs scripts/run-m5d-tests.runtime.mjs scripts/run-m5d-coverage.mjs scripts/run-m5d-repeat.mjs scripts/run-m5d-gate.mjs vitest.m5d-coverage.config.ts docs/migration/m5d-completion-audit.md package.json tests/contract/package-config.test.ts README.md docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md docs/superpowers/plans/2026-08-03-m5d-speech-runtime-integration.md .superpowers/sdd/progress.md tests/contract/m5a-audit.test.ts tests/contract/m5c-production-boundaries.test.ts tests/contract/m5d-evidence.test.ts tests/contract/m5d-production-boundaries.test.ts tests/unit/toolchain-config.test.ts apps/desktop/test/utility-edge-speech-websocket.test.ts tests/e2e/quick-create.electron.spec.ts
git commit -m "test: seal m5d speech runtime integration"
```

- [x] **Step 7: Run the exact consolidated local gate**

From a clean committed checkout:

```bash
pnpm m5d:gate
pnpm m5d:audit
git status --short --branch
```

Expected:

- every exact phase passes on the same HEAD;
- coverage is at least 80% branches and 85% functions, lines, and statements;
- all twenty repeats report zero external connections and paid operations;
- build, package verification, native smoke, and production scan pass;
- audit reports `LOCAL_PASS / DEFERRED_NOT_RUN`;
- worktree remains clean and no GitHub Actions run was triggered.

---

## Final Local Review

After Task 12, inspect the complete M5D diff and evidence as if reviewing an
untrusted release candidate:

```bash
git log --oneline 37b3b48..HEAD
git diff --check 37b3b48..HEAD
git diff --stat 37b3b48..HEAD
rg -n 'ONEPIX_SPEECH_ADAPTER|localSpeechRegistration|/api/prompt' apps packages scripts
pnpm m5d:audit
```

The only acceptable remaining `/api/prompt` references are M5B ComfyUI
workflow protocol tests or implementation paths unrelated to the deleted M3
Speech bypass. Any production selector/fallback match must be removed before
M5D is considered locally complete.
