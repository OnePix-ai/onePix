# M5D Speech And Runtime Integration Design

**Date:** 2026-08-03
**Status:** Approved under the standing migration direction
**Milestone:** M5D Speech + Runtime Integration
**Parent design:** `docs/superpowers/specs/2026-07-28-m5-provider-adapters-design.md`

## 1. Purpose

M5D completes production Speech integration through the common Provider
Registry. It replaces the remaining M3 Utility environment selector and M4
production placeholder with task-bound Provider capabilities while preserving
the deterministic Speech adapter only for explicit offline fixtures.

M5D adds two production paths:

- Edge Read Aloud Speech as a fixed-origin, credential-free Provider;
- ComfyUI Speech backed by the reviewed `tts-edge` Workflow bundle and the
  M5B Workflow runtime.

Both paths continue through `SpeechSynthesisPort`, verified media inspection,
task-owned artifact publication, and the deterministic Standard Pipeline. The
Renderer and future Agent planning layers receive only safe descriptors and
selections. They do not receive sockets, workflow graphs, provider objects,
filesystem paths, or unrestricted request parameters.

M5D completes the Speech and runtime-integration slice only. M5E remains
responsible for the complete M5 evidence and release-candidate gate.

## 2. Current State And Exact Gaps

The repository already provides:

- strict `SpeechSynthesisPort` requests, results, diagnostics, cancellation,
  and task-owned artifact publication;
- deterministic, Edge protocol, and legacy ComfyUI Speech adapters from M3;
- `ProviderRegistrySnapshot.resolveSpeech()` and task-scoped Registry leases;
- immutable ComfyUI Workflow bundles, including
  `resources/workflows/compiled/comfyui/tts-edge.json`;
- ComfyUI submit, collect, materialize, cancellation, and task binding from
  M5B;
- verified FFmpeg resolution and media probing from M3;
- Standard local and Workflow Speech call paths from M4.

The remaining gaps are concrete:

1. `apps/desktop/src/utility/index.ts` constructs Speech outside the Provider
   Registry and defaults to deterministic behavior through
   `ONEPIX_SPEECH_ADAPTER`.
2. `createUtilityStandardServices()` shares that process-wide Speech port and
   installs a `localSpeechRegistration()` placeholder in production.
3. No production registration supplies `createSpeech`, so a configured
   `defaults.speech` cannot resolve.
4. M3 Edge has a tested protocol state machine but no production Utility
   network composition.
5. M3 ComfyUI Speech uses an isolated generic `/api/prompt` transport rather
   than the reviewed M5B Workflow bundle and runtime.
6. Provider settings contain no Edge profile and existing ComfyUI profiles do
   not declare a direct Speech capability.
7. Speech operation failures are not yet normalized through the M5 Provider
   failure taxonomy.

The Provider Registry manager, snapshot persistence, task retain/restore, and
final lease release behavior are already correct and are reused without a
second lifecycle.

## 3. Required Outcomes

M5D must deliver all of the following:

- exact Registry registration and resolution for Edge and ComfyUI Speech;
- one immutable Speech selection per started or resumed task;
- deterministic fixtures available only behind the existing explicit fixture
  capability flag;
- no production environment-variable adapter selector or silent fallback;
- fixed-origin, credential-free Edge configuration with bounded network use;
- ComfyUI Speech through the reviewed Workflow runtime, not a parallel raw
  graph or generic prompt endpoint;
- removal of the legacy M3 ComfyUI `/api/prompt` Speech transport after the
  reviewed Workflow-backed replacement passes its contract tests;
- requested WAV or MP3 output with verified duration, sample rate, channels,
  byte bounds, and task ownership;
- cancellation that closes streams/sockets and cancels an owned Workflow when
  applicable;
- safe Provider failure mapping without prompt, URL, token, path, raw body, or
  external task reference leakage;
- deterministic startup migration for existing Provider snapshots;
- compact inline settings consistent with the current onePix/Codex-style
  surface, with no modal, wizard, nested window, or separate Speech settings
  page;
- offline tests and gates that never contact Edge, ComfyUI, or a paid service.

## 4. Non-Goals

M5D does not add:

- speech recognition, voice cloning, voice catalog administration, or voice
  previews;
- arbitrary Edge endpoints, user-supplied trusted tokens, raw SSML, request
  headers, DNS overrides, or environment proxies;
- a ComfyUI graph editor or raw Workflow import through the Renderer;
- automatic provider fallback, provider racing, or model substitution;
- Agent Runtime, Memory retrieval, RAG orchestration, Tool execution, Skill
  execution, or autonomous provider choice;
- a complete provider administration redesign, which remains M7 work;
- GitHub Actions execution during each implementation task.

## 5. Chosen Architecture

M5D uses Registry-native Speech registrations and Utility-injected runtimes:

```text
Provider Settings
  -> versioned safe Provider snapshot
  -> UtilityProviderHost builds immutable registrations
  -> task retains exact ProviderRegistryLease
  -> lease.defaults.speech
  -> lease.resolveSpeech(selection)
  -> EdgeSpeechAdapter | ComfyUiWorkflowSpeechAdapter
  -> verified audio finalizer
  -> task-owned ArtifactStore record
  -> Standard deterministic Pipeline
```

The chosen approach keeps vendor/protocol behavior below stable ports:

```text
@onepix/model-ports
  Speech contracts and the existing Edge protocol adapter

@onepix/provider-adapters
  Edge and ComfyUI registration, Workflow-to-Speech bridge,
  Provider failure normalization

apps/desktop/src/utility
  network/runtime library wrapper, artifact writer, FFmpeg finalizer,
  ProviderHost composition, Standard task overlay
```

The Utility wrapper may use the pinned MIT `msedge-tts@2.0.7` runtime package.
Its types and objects do not cross the Utility composition boundary. The
package is consumed from its published JavaScript output; it is not added to
`pnpm-workspace.yaml` `allowBuilds`, and no new dependency lifecycle script is
authorized. If the published package cannot install and run with lifecycle
scripts blocked, implementation must use the existing injected Edge frame port
with `ws` rather than weakening the allowlist.

Rejected alternatives:

- Keeping `ONEPIX_SPEECH_ADAPTER` would leave configuration outside snapshots
  and could change an active task after restart.
- Retaining the legacy ComfyUI `/api/prompt` adapter would create a second
  execution path beside the reviewed M5B Workflow runtime.
- Implementing the complete undocumented Edge WebSocket protocol directly in
  Provider Adapter source would enlarge maintenance and protocol-security
  risk. The existing M3 state machine remains the fallback if the pinned
  runtime package proves unsuitable.
- Treating ComfyUI Workflow Speech as sufficient without `createSpeech` would
  leave `defaults.speech` and Standard local Speech unresolved.

## 6. Stable Configuration

### 6.1 Edge Endpoint

`ProviderEndpoint` gains one closed variant:

```ts
interface EdgeSpeechEndpoint {
  readonly kind: "edge-speech";
  readonly origin: "https://speech.platform.bing.com";
  readonly proxy: null;
}
```

The endpoint is a literal, not an arbitrary HTTPS origin. It requires:

- `credential_kind: "none"`;
- no `credential_ref`;
- empty `result_origins`;
- adapter identity `edge-speech@1.0.0`;
- provider ID `edge-speech`;
- transport kind `websocket`;
- at least one verified Speech model.

Renderer drafts cannot change the endpoint, add a proxy, add result origins,
or set a credential. This special endpoint does not weaken generic HTTPS
profile rules.

### 6.2 Built-In Edge Profile

Provider settings add a disabled starter profile:

```ts
{
  adapter: { id: "edge-speech", version: "1.0.0" },
  credential_kind: "none",
  display_name: "Edge Speech",
  enabled: false,
  endpoint: {
    kind: "edge-speech",
    origin: "https://speech.platform.bing.com",
    proxy: null,
  },
  models: [{
    capabilities: ["speech"],
    input_modalities: ["text"],
    model_id: "edge-read-aloud",
    output_modalities: ["audio"],
    verified: true,
    version: "1.0.0",
  }],
  result_origins: [],
}
```

Saving an enabled profile sets `defaults.speech` to this model through the
existing default-update rule. Saving another enabled Speech profile later may
replace that default explicitly and atomically.

### 6.3 ComfyUI Speech Capability

The built-in ComfyUI `workflow-runtime` model declares both `workflow` and
`speech`; the Provider descriptor does the same and supplies both
`createWorkflow` and `createSpeech`.

`createSpeech` is bound internally to the exact reviewed `tts-edge` bundle.
The binding is not selected by a Renderer-provided path or Workflow graph. The
normal Workflow mode remains available for explicit `tts-index2` and future
reviewed Speech workflows.

### 6.4 Existing Snapshot Upgrade

On settings startup, one deterministic service-level upgrade runs before the
snapshot becomes current:

1. Add the disabled Edge starter only when no `edge-speech@1.0.0` profile is
   present.
2. Add `speech` to the built-in ComfyUI `workflow-runtime` model when absent.
3. Preserve profile IDs, enabled state, endpoint, limits, and every user
   credential reference.
4. Preserve an existing `defaults.speech`; otherwise set it only when exactly
   one enabled and verified Speech model exists after upgrade.
5. Increment revision once for any changed snapshot and atomically persist the
   canonical body before publishing it as current.
6. Produce byte-identical content and no new revision on a second startup.

Malformed or ambiguous built-in identities fail closed as `CONFIG_INVALID`;
the upgrade does not guess or overwrite them.

## 7. Provider Registrations

### 7.1 Edge Registration

`createEdgeSpeechRegistration()` pins the complete profile and exposes:

- a `remote-safe` connection probe that performs one bounded, pinned-DNS
  WebSocket protocol handshake through the Utility runtime wrapper, sends only
  the fixed Speech configuration frame, and closes before synthesis;
- a `createSpeech` factory that validates the exact pinned profile/model and
  returns an `EdgeSpeechAdapter` with task-snapshot concurrency, retry, timeout,
  artifact writer, media probe, and transport dependencies;
- disposal that closes retained runtime handles without affecting another
  snapshot registration.

Registry construction performs no network I/O. Connection probing remains an
explicit user command. Synthesis performs the M3 network capability probe and
then the bounded operation.

### 7.2 Edge Runtime Wrapper

The Utility-only wrapper converts the pinned runtime package to the existing
`SpeechTransportPort` and network probe ports. For every synthesis attempt it:

1. maps `wav` to `riff-24khz-16bit-mono-pcm` and `mp3` to
   `audio-24khz-96kbitrate-mono-mp3`;
2. XML-escapes text before the runtime creates SSML;
3. applies the requested voice and normalized speed;
4. accumulates audio into copied `Uint8Array` chunks with a 64 MiB hard cap;
5. rejects empty, truncated, wrong-format, or over-limit output;
6. races connection and stream completion against the task signal and profile
   deadline;
7. destroys streams and closes the socket on cancellation, timeout, error, or
   completion;
8. never logs runtime errors, URLs, headers, SSML, text, or raw frames.

The wrapper does not expose raw SSML, file-writing APIs, voice-list responses,
or runtime objects to Provider Adapter code.

### 7.3 ComfyUI Workflow Speech Bridge

`ComfyUiWorkflowSpeechAdapter` binds one existing
`ComfyUiWorkflowAdapter` to the reviewed `tts-edge` descriptor. For each
Speech request it:

1. validates the request through the stable Speech schema;
2. submits exact parameters `text`, `voice`, and `speed` plus the optional
   task-owned reference audio when supported by the bundle;
3. collects the owned Workflow result;
4. requires exactly one task-owned audio artifact and no unsafe diagnostics;
5. inspects the materialized artifact through an injected Utility finalizer;
6. converts to the requested WAV or MP3 only when the reviewed Workflow output
   container differs;
7. returns measured metadata and the final task-owned artifact;
8. sends one bounded cancel for an owned, non-terminal Workflow when the task
   signal aborts.

The bridge never accepts a graph, node ID, output URL, filename, external task
reference, or arbitrary parameter object from the Speech request.

The reviewed `tts-edge` bundle does not declare a reference-audio input. A
direct ComfyUI Speech request carrying `reference_audio` therefore fails with a
safe non-retryable capability error. It never drops the reference silently.
Users who require reference audio select a reviewed Workflow Speech capability
whose descriptor explicitly declares that input.

### 7.4 Verified Audio Finalizer

The Utility finalizer owns artifact reading, optional conversion, probing, and
publication:

- resolve exactly one ArtifactStore record by task ID, kind, and digest;
- read only that task-owned record;
- probe source bytes with the verified packaged FFmpeg runtime;
- convert only between the closed `wav` and `mp3` formats;
- enforce the Speech byte and duration budgets before publication;
- atomically publish a new artifact when conversion occurs;
- re-probe the final bytes and return only measured duration, sample rate,
  channels, format, and ArtifactRef.

No adapter receives a path or unrestricted FFmpeg argument list.

## 8. Runtime And Task Semantics

Production Utility startup no longer calls `readUtilitySpeechAdapterSetting()`
or constructs a global Speech adapter. The environment variable is removed
from production documentation, package scans, and runtime behavior.

`createUtilityStandardServices()` changes as follows:

- fixture composition constructs deterministic Speech only when
  `fixtureCapabilities` is true;
- production composition has no `localSpeechRegistration()` placeholder;
- `UtilityStandardTaskServiceFactory.create(lease)` reads the exact retained
  `lease.defaults.speech`;
- when present, it resolves one Speech port from that same lease and injects it
  into the task's `StandardAssetPort`;
- when absent, it injects a fixed unavailable port that fails only if local
  Speech is actually requested;
- Workflow Speech continues through the task's Workflow registrations and does
  not require a direct Speech default;
- Provider operation errors are mapped through the existing safe Standard
  error mapping at the Speech call boundary.

Consequences:

- Task A keeps Speech Provider A after settings activate Provider B.
- Task B uses Provider B.
- A resumed task restores and resolves its persisted Provider snapshot.
- A missing old snapshot or referenced runtime configuration fails safely; it
  never adopts current settings.
- Releasing the final task lease retires the corresponding runtime handles.

## 9. Failure And Cancellation Mapping

M3 Speech diagnostics are normalized at the Provider Adapter boundary:

| Speech condition | Provider failure |
|---|---|
| Invalid profile/model/voice/format | `CONFIG_INVALID` |
| Missing registration/default | `CAPABILITY_UNAVAILABLE` |
| Explicit task abort | `CANCELLED` |
| Network probe or socket unavailable | `NETWORK_UNAVAILABLE` |
| Profile deadline exceeded | `TIMEOUT` |
| Remote rejection or invalid voice | `UPSTREAM_REJECTED` |
| Empty/truncated/malformed media | `OUTPUT_INVALID` |
| Artifact read/conversion/publication failure | `DOWNLOAD_FAILED` |

Retryability follows the pinned profile and operation semantics. A provider
runtime's internal connection setup cannot create retries beyond the M3
adapter's bounded attempt count. PipelineRunner remains the only owner of
step-level retry and terminal task state.

Every failure passes the existing recursive Provider sanitizer. Public details
are fixed summaries capped at 1,024 characters and never include source text,
voice-catalog payloads, SSML, trusted client material, full URLs, machine-local
paths, workflow references, response bodies, or runtime exception strings.

## 10. Settings Experience

The existing inline Provider list remains the only UI surface.

The Edge row contains:

- the provider name and expand/collapse control;
- a read-only service label rather than an editable URL;
- timeout and concurrency inputs;
- one enabled toggle;
- `Test` and `Save Provider` actions;
- inline pending, success, or error status.

It contains no API key, proxy, result-origin, model-ID, modal, nested window,
wizard, or advanced panel. ComfyUI remains one compact row and gains no second
Speech configuration screen. Voice selection remains part of the creation
flow, not Provider settings.

Controls retain stable dimensions, existing icons, keyboard behavior, and the
current restrained color system. Long provider/model names wrap or truncate
without overlapping actions on desktop or mobile-width test viewports.

## 11. Testing Strategy

### 11.1 Contract And Unit Tests

- endpoint/profile schema accepts only the literal Edge endpoint;
- HTTPS and ComfyUI credential rules remain unchanged;
- starter and existing-snapshot upgrades are idempotent and preserve secrets
  by reference only;
- Edge registration rejects descriptor/profile/model drift;
- Edge wrapper maps formats, escapes XML, caps bytes, closes on every terminal
  path, and never logs unsafe material;
- cancellation and timeout interrupt connection and stream waits;
- Provider failures are exact, safe, and redacted;
- ComfyUI Speech selects only the reviewed `tts-edge` bundle;
- Workflow result ownership, cardinality, media kind, conversion, probe, and
  cancellation are enforced;
- Registry `resolveSpeech` and retained leases isolate snapshot A from B;
- deterministic Speech cannot be constructed in production composition.

### 11.2 Integration Tests

- an in-process fake Edge runtime exercises connection, stream, retry,
  cancellation, empty output, malformed output, and size overflow without a
  socket leaving the process;
- the existing ComfyUI fixture transport executes the compiled `tts-edge`
  Workflow through submit, collect, materialize, finalization, and publication;
- Standard local Speech resolves the task lease default and completes with
  measured audio;
- Standard Workflow Speech remains operational without `defaults.speech`;
- settings activation during Task A changes only Task B;
- resume restores the original Speech selection and snapshot identity.

### 11.3 Renderer And Electron Tests

- the Edge row is compact and omits credential/origin/proxy controls;
- enable, save, test, disabled, pending, success, and failure states work
  inline;
- Quick Create local Speech uses the configured task capability;
- no fixture capability audit or production package contains an implicit
  deterministic fallback.

### 11.4 Local Gate

M5D receives one consolidated local gate on a clean, committed candidate. It
runs focused contracts, coverage, repeat, Electron E2E, desktop build, package
verification, native smoke, and production-source/package scans. All evidence
is candidate-, safe-snapshot-, generation-, hash-, and freshness-bound using
the M5C evidence model.

The gate performs no push, Workflow dispatch, or GitHub Actions call. Trusted
three-platform CI remains deferred until all local migration development is
complete, per the standing user direction.

## 12. Security And Packaging

- Provider Registry construction remains side-effect free.
- Edge network access is possible only from the Utility runtime and only to the
  fixed service identity owned by the closed endpoint variant.
- Renderer and Agent data cannot supply URLs, headers, tokens, SSML, proxy
  agents, filenames, or byte limits.
- ComfyUI remains exact-loopback and uses M3 `LocalServiceCapability` plus M5B
  reviewed bundles.
- Runtime dependencies are pinned exactly in the lockfile and included in
  packaged third-party license evidence under
  `resources/third-party/msedge-tts/`.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`, `esbuild`, and
  `electron-winstaller`.
- Production package scans reject legacy source implementation, test/fixture transports, sibling
  repository paths, raw Workflow graphs outside reviewed resources, unsafe
  provider URLs, credential literals, and the legacy adapter selector.
- The unpacked packaged Electron smoke verifies Utility initialization and an
  offline fixture-backed Speech path without contacting Edge or ComfyUI.

## 13. Completion Criteria

M5D is locally complete only when one exact committed candidate proves:

1. Edge and ComfyUI both resolve through `ProviderRegistryLease.resolveSpeech`.
2. Standard production local Speech uses only the retained task snapshot.
3. Workflow Speech remains available independently of a direct Speech default.
4. Deterministic Speech is unreachable without the explicit fixture flag.
5. Existing settings upgrade once and remain idempotent thereafter.
6. Cancellation, timeout, retry, byte, duration, origin, credential, and
   artifact-ownership limits pass their full matrix.
7. Focused coverage meets at least 85% lines and 80% branches.
8. Twenty offline repeats report zero external connections and zero paid work.
9. Desktop build, package verification, native smoke, and production scans
   pass on the same candidate.
10. Documentation reports M5D locally complete while keeping M5 incomplete
    until M5E and deferred trusted evidence pass.

No narrower test, live manual success, uncommitted checkout, stale evidence,
or unrelated CI run may satisfy these criteria.
