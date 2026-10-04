# M5 Provider Adapters Design

**Date:** 2026-07-28
**Status:** Approved
**Milestone:** M5 Provider Adapters
**First implementation slice:** M5A Provider Core + OpenAI-compatible Text

## 1. Purpose

M5 replaces deterministic provider fixtures with typed, testable remote-service
adapters while preserving the M2-M4 execution boundary. Provider adapters map a
stable onePix capability request to a vendor protocol; they do not construct
pipeline steps, change task state, write arbitrary files, or expose credentials.

The design also preserves the Agent-ready direction:

- M9 reads a safe capability catalog produced by the same Provider Registry;
- an Agent may select a provider, model, and capability in a validated
  `CreativePlan`;
- policy validation and the deterministic Pipeline still own execution;
- Agent Runtime, Memory, RAG, Tools, and Skills never receive credentials or a
  second provider execution path.

M5A proves the complete architecture with an OpenAI-compatible Text adapter.
Later M5 slices reuse that foundation for workflow, image, video, vision, and
speech providers.

## 2. Current State And Entry Conditions

The repository already contains:

- provider-neutral Text, Image, Video, Speech, and Workflow Execution ports in
  `@onepix/model-ports`;
- M2 PipelineRunner, cancellation, retries, checkpoints, trace, persistence,
  Agent contracts, Tool/Skill contracts, Memory, and Retrieval boundaries;
- M3 resource download policy, exact-origin local service capabilities, media
  verification, FFmpeg, RenderWindow, Edge TTS, and ComfyUI Speech spikes;
- M4 Standard content, visual, speech, workflow, and batch call paths;
- encrypted credential storage, atomic ordinary settings, typed IPC, and a
  minimal single-page Settings surface;
- legacy source implementation characterization for LLM, image, video, and provider error mappings.

Candidate `09bdb182657abbc05678a8ec3bf9a2f4d856b8a2` passed the complete local M4
sequence, including the 20-run canonical repeat and package smoke. M3/M4 trusted
GitHub evidence remains blocked because GitHub Actions did not start jobs while
an Actions budget restriction was active. M5 design and branch-local work may
proceed against the frozen contracts, but M5 cannot conceal or replace missing
M3/M4 trusted evidence.

## 3. Milestone Decomposition

M5 is too large for one implementation and review cycle. It is split into five
independently testable sub-milestones.

### 3.1 M5A Provider Core + OpenAI-compatible Text

- Provider and Model descriptors.
- The missing provider-neutral Vision Analysis port contract required by the
  migration program.
- Versioned Provider Registry snapshots.
- Opaque credential references and a constrained credential resolver.
- Injected HTTP transport, deadline, cancellation, idempotency-aware retry, and
  per-provider concurrency.
- Safe provider failure taxonomy and redaction.
- OpenAI-compatible Chat Completions Text adapter.
- Local Fixture Server and the complete Text error matrix.
- Utility-process composition and the minimal desktop Provider setup flow.

### 3.2 M5B Workflow Providers

- ComfyUI HTTP/WebSocket execution.
- RunningHub submission, polling, download, and cancellation.
- Workflow identity, version, capability metadata, and concurrency policy.
- Reconciliation for ambiguous asynchronous submissions.

### 3.3 M5C Direct Media Providers

- DashScope Vision, Image, and Video.
- OpenAI Image and Seedream Image.
- Seedance and Kling Video.
- Versioned model parameter schemas and characterized legacy source implementation mappings.

### 3.4 M5D Speech + Runtime Integration

- Register M3 Edge TTS and ComfyUI Speech through the common Provider Registry.
- Replace M4 production placeholders with configured capabilities.
- Preserve deterministic fixture capabilities for offline gates only.
- Apply configuration updates only to newly started tasks.

### 3.5 M5E Evidence + Release Candidate Gate

- Provider adapter line coverage of at least 85%.
- Provider adapter branch coverage of at least 80%.
- Complete Fixture Server error matrix.
- At least one genuine media Provider RC smoke covering authentication,
  submission, polling, download, and decode.
- Candidate-bound audit records that cannot count missing, expired, budget
  blocked, or unrelated evidence as PASS.

M5 is complete only when M5A through M5E pass. A completed M5A is not presented
as a completed M5.

## 4. Scope

### 4.1 Included In M5A

- Stable Provider, Model, configuration, failure, and Registry contracts.
- A provider-neutral Vision Analysis request/result contract; its first real
  adapter remains M5C work.
- A new `@onepix/provider-adapters` package.
- A new `@onepix/testing` package with an in-process Fixture Server.
- OpenAI-compatible Text generation over injected HTTP.
- Provider-specific encrypted credential records.
- Provider configuration snapshots and atomic Registry activation.
- Explicit connection testing.
- M4 Standard Text capability resolution through a Registry lease.
- Typed IPC and a flat, inline Provider configuration surface.
- Unit, contract, integration, Electron E2E, coverage, and repeat gates.

### 4.2 Excluded From M5A

- ComfyUI, RunningHub, DashScope, OpenAI Image, Seedream, Seedance, Kling, and
  production Speech registration. They remain required M5B-M5D work.
- Streaming text and chat history. The current Text port is request/response.
- Agent Runtime orchestration, autonomous tool calls, Memory retrieval, RAG,
  Skills execution, and Agent approval UI. They belong to M9.
- The complete provider/model administration experience, advanced defaults,
  history, and import/export. They belong to M7.
- Signing, notarization, updater, and release recovery work. They belong to M8.

### 4.3 No Silent Fallback

Production execution never falls back from a missing or failed configured
Provider to deterministic fixtures, another model, or another Provider.
Deterministic adapters are available only when an explicit test or fixture
capability flag is active.

## 5. Chosen Approach

M5 uses a common provider substrate followed by capability-oriented vertical
slices.

1. Define Registry, descriptor, credential, transport, and failure contracts.
2. Prove them with one end-to-end Text adapter.
3. Add workflow providers with asynchronous lifecycle semantics.
4. Add direct image, video, and vision providers.
5. Register speech and connect all configured capabilities to production
   pipelines.
6. Seal the milestone with offline coverage and genuine RC evidence.

Rejected alternatives:

- Implementing one full vendor at a time would duplicate registry, retry,
  credential, and error behavior before those contracts stabilize.
- Starting with ComfyUI and RunningHub would exercise asynchronous workflow
  complexity before the common configuration and transport substrate is
  proven.
- Implementing all providers in one change would make protocol, security, and
  regression review too broad to isolate.

## 6. Architecture And Dependency Direction

```text
React Renderer
  -> typed Preload IPC
  -> Electron Main: settings + encrypted credentials
  -> versioned safe ProviderConfigSnapshot
  -> Utility ProviderRegistry snapshot
  -> capability-specific Provider Adapter
  -> injected HTTP/WebSocket transport
  -> validated response / verified download
  -> deterministic Pipeline
```

Primary ownership:

```text
packages/model-ports/
  stable descriptors, failure record, registry-facing capability contracts

packages/provider-adapters/
  provider core, protocol schemas, request/response mapping, adapter factories

packages/testing/
  fixture server, scripted protocol responses, virtual delay controls

packages/persistence/
  atomic safe Provider snapshot storage and task-bound reference accounting

apps/desktop/src/main/
  ordinary settings, encrypted credentials, typed IPC authorization

apps/desktop/src/utility/
  credential resolver client, Registry lifecycle, transport composition,
  capability injection into Standard services

apps/desktop/src/renderer/
  safe catalog, inline provider configuration, explicit connection test
```

The dependency direction is:

```text
domain
  <- application + model-ports
  <- pipelines
  <- provider-adapters
  <- Electron composition
```

`provider-adapters` may depend on `model-ports`, `application`, `domain`,
`resources`, and Zod. It must not depend on Electron, React, PipelineRunner,
Agent framework packages, unrestricted filesystem APIs, or vendor SDK types in
its exported contracts.

## 7. Stable Contracts

M5A introduces strict Zod schemas and corresponding TypeScript types. Public
objects reject unknown keys.

### 7.1 Provider Descriptor

```ts
interface ProviderDescriptor {
  readonly adapter: AdapterIdentity;
  readonly capabilities: readonly ProviderCapability[];
  readonly config_schema_version: 1;
  readonly display_name: string;
  readonly provider_id: string;
  readonly transport_kinds: readonly ("https" | "local-http" | "websocket")[];
}
```

`ProviderCapability` is one of `text`, `vision`, `image`, `video`, `speech`, or
`workflow`. The descriptor contains no endpoint credential, raw configuration,
or active task state.

### 7.2 Model Descriptor

```ts
interface ModelDescriptor {
  readonly adapter: AdapterIdentity;
  readonly capabilities: readonly ProviderCapability[];
  readonly input_modalities: readonly ModelModality[];
  readonly model_id: string;
  readonly output_modalities: readonly ModelModality[];
  readonly parameter_schema: StrictJsonRecord;
  readonly provider_id: string;
  readonly verified: boolean;
  readonly version: string;
}
```

Descriptors are immutable and sorted by `provider_id`, then `model_id`. M5A
loads configured model descriptors locally. Refreshing a dynamic remote catalog
is a separate explicit command and cannot occur while building a Registry
snapshot.

### 7.3 Credential Reference

```ts
type CredentialRef = string; // /^credential_[a-z0-9]{26}$/

interface CredentialPurpose {
  readonly authorization: "bearer";
  readonly kind: "provider-http";
  readonly profile_id: string;
  readonly provider_id: string;
}

interface CredentialResolverPort {
  resolve(
    reference: CredentialRef,
    purpose: CredentialPurpose,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}

interface CredentialLease {
  use<T>(
    consumer: (secret: Uint8Array) => Promise<T>,
  ): Promise<T>;
}
```

The reference is opaque. It does not encode provider, account, secret kind, or
storage location. A credential reference is immutable: saving a replacement
secret creates a new reference. Its encrypted record is bound to one
provider/profile identity, and resolution rejects a purpose carrying any other
identity or authorization scheme.

`CredentialLease` is owned by the injected transport, not by a vendor adapter.
It exposes no string value or serializable property. Its only operation passes a
temporary `Uint8Array` to a transport callback; release overwrites that byte
buffer in `finally`. Any immutable runtime string created while constructing an
HTTP header is scoped to the one request and is never retained in request
metadata, logs, traces, failures, or adapter state.

### 7.4 Provider Configuration Snapshot

```ts
interface ProviderConfigSnapshot {
  readonly defaults: {
    readonly image?: CapabilitySelection;
    readonly speech?: CapabilitySelection;
    readonly text?: CapabilitySelection;
    readonly video?: CapabilitySelection;
    readonly vision?: CapabilitySelection;
    readonly workflow?: CapabilitySelection;
  };
  readonly profiles: readonly SafeProviderProfile[];
  readonly revision: number;
  readonly schema_version: 1;
  readonly snapshot_id: string; // /^provider_snapshot_[a-f0-9]{64}$/
}
```

A safe profile contains provider identity, adapter version, exact base origin,
model descriptors, timeout, retry, proxy reference, concurrency, and a
credential reference when configured. A credential reference may be absent
only while the profile is disabled; enabling, testing, or selecting the profile
as a default requires one. The profile contains no secret value. The snapshot
ID is the full SHA-256 of canonical
`{ schema_version, revision, defaults, profiles }` JSON. A default must resolve
to one enabled verified descriptor in the same snapshot. Identical canonical
content and revision therefore produce the same identity without wall-clock or
machine-local input.

### 7.5 Typed Registry Resolution

The Registry exposes separate typed resolvers rather than a generic
`CapabilityPort<any>`.

```ts
interface ProviderRegistrySnapshot {
  readonly catalog: readonly ModelDescriptor[];
  readonly snapshot_id: string;

  resolveText(selection: CapabilitySelection): TextGenerationPort;
  resolveVision(selection: CapabilitySelection): VisionAnalysisPort;
  resolveImage(selection: CapabilitySelection): ImageGenerationPort;
  resolveVideo(selection: CapabilitySelection): VideoGenerationPort;
  resolveSpeech(selection: CapabilitySelection): SpeechSynthesisPort;
  resolveWorkflow(selection: CapabilitySelection): WorkflowExecutionPort;
  retain(): ProviderRegistryLease;
}
```

M5A implements `resolveText`. Other resolvers return a typed
`CAPABILITY_UNAVAILABLE` failure until their owning slice registers a verified
adapter. Renderer and Agent consumers receive a frozen safe catalog, not the
Registry object.

### 7.6 Text Result Additions

The existing `TextGenerationPort` request remains provider-neutral. M5A adds an
optional strict usage record to `TextGenerationResult`:

```ts
interface TextTokenUsage {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly total_tokens: number;
}
```

Usage is recorded only when the Provider returns trustworthy non-negative
safe integers and `total_tokens` equals the two component counts. Missing usage
remains absent; it is never guessed. This gives M9 a stable budget input without
coupling the Text port to an Agent framework.

### 7.7 Vision Analysis Port

The migration program requires a provider-neutral VLM boundary, but the current
repository does not yet export one. M5A adds the contract so Registry and M5C do
not invent it while implementing a vendor.

```ts
type VisionInput =
  | { readonly kind: "image"; readonly resource: ResourceRef }
  | { readonly kind: "video"; readonly resource: ResourceRef };

interface VisionAnalysisRequest {
  readonly correlation_id: string;
  readonly inputs: readonly VisionInput[]; // 1..16
  readonly max_output_tokens: number; // 1..32768
  readonly prompt: string; // 1..20000 characters
  readonly response_format: "text" | "json";
  readonly selection: CapabilitySelection;
  readonly task_id: TaskId;
  readonly temperature: number; // 0..2
}

interface VisionAnalysisPort {
  analyze(
    request: VisionAnalysisRequest,
    signal: AbortSignal,
  ): Promise<VisionAnalysisResult>;
}
```

`VisionAnalysisResult` uses the same strict text/JSON response and optional
token usage shape as Text generation. Resources are resolved and media-probed
through an injected constrained resource resolver rather than direct filesystem
access by the vendor adapter. M5A delivers schemas, exports, and contract tests;
M5C delivers the first implementation.

## 8. Configuration And Credential Lifecycle

Provider ordinary settings and credentials use separate typed IPC methods.
Provider keys are removed from the existing generic Settings JSON path.

### 8.1 Renderer Rules

- The Renderer holds a secret only while the user edits the password input and
  submits it.
- Preload exposes one narrow `providerCredentials.set` method.
- A successful response contains only `credential_configured: true`.
- The input is cleared after success.
- Provider list and configuration responses never echo a secret or credential
  reference.

### 8.2 Main Rules

Main validates sender, provider identity, field limits, exact origin, and
credential size. It writes:

1. the encrypted provider credential bundle;
2. the safe ordinary Provider profile;
3. a monotonically increasing configuration revision.

The safe profile is committed last. A credential write followed by an ordinary
settings failure may leave an unreachable encrypted record, but it cannot
activate a partial profile. A later successful save or maintenance pass removes
unreferenced records.

Existing `provider_url` and encrypted `api_key` values are migrated
non-destructively into one disabled-by-default OpenAI-compatible profile. The
old values remain readable until the new profile and credential record are
successfully committed. Migration never returns the key to the Renderer.

A clean installation creates one disabled OpenAI-compatible starter profile
locally with no credential reference and no default capability. This performs
no external I/O and gives the flat Settings flow a stable row to edit.

### 8.3 Utility Rules

Main sends Utility only the safe snapshot and a constrained credential resolver
channel. A settings update uses a two-phase Registry handoff:

1. Main validates the patch and stages any encrypted credential.
2. Utility parses, canonicalizes, and builds a prepared candidate Registry
   without external I/O.
3. Main atomically persists the safe ordinary Provider snapshot.
4. Utility atomically activates the already prepared Registry.

An explicit Test Connection command may perform external I/O. Registry
construction may not.

If preparation or persistence fails, Utility discards the prepared candidate
and the current Registry remains active. If Utility crashes after persistence
but before activation, Main blocks new task starts, restarts Utility, and
applies the just-persisted safe snapshot before restoring readiness. No task can
start while disk and active Registry identities differ.

For M5A, Test Connection performs an authenticated, bounded `GET /v1/models`
through the same transport and confirms the configured model ID is present. It
does not send a generation prompt. Providers that do not implement that
OpenAI-compatible endpoint are not silently treated as successfully connected.

## 9. Registry Snapshot And Task Semantics

Every task retains one Registry snapshot before the first provider resolution.

- New tasks retain the currently active snapshot.
- Standard content generation uses the snapshot's `defaults.text` selection;
  missing or invalid defaults fail with `CAPABILITY_UNAVAILABLE`.
- Before the first provider call, the safe canonical snapshot is written
  atomically to a `ProviderSnapshotStore`; task metadata/checkpoints store its
  ID and digest.
- Running and resumed tasks load that exact persisted safe snapshot rather than
  rebuilding from current Settings.
- A configuration update cannot alter provider, model, proxy, concurrency,
  timeout, or credential identity for an active task.
- Old snapshots are reference counted.
- The final lease release disposes transports, timers, and sockets.
- Credential records referenced by active or interrupted task snapshots are
  retained. Terminal tasks release their snapshot and credential references.
- An explicit user credential deletion may invalidate an interrupted task only
  after an inline warning; a later resume then fails safely with
  `CONFIG_INVALID`.
- Resume fails safely with `CONFIG_INVALID` when the safe snapshot or referenced
  credential cannot be loaded; it does not silently use the latest
  configuration.

Trace records may include:

- safe provider and model IDs;
- adapter ID and version;
- operation phase;
- correlation ID;
- snapshot ID;
- safe token usage and duration.

Trace records may not include prompts, generated text, raw bodies, credentials,
full URLs, signed query strings, machine-local paths, or vendor objects.

## 10. Provider Core

### 10.1 Injected Transport

Adapters consume injected transport ports. They do not call global `fetch`,
construct unrestricted sockets, or read proxy environment variables.

An adapter supplies a credential reference and authorization scheme in its
typed transport request. The transport alone resolves the credential lease and
constructs the Authorization header, so adapter code never receives credential
bytes or plaintext.

The HTTP transport enforces:

- exact configured HTTPS origin;
- DNS authorization whose validated address set is pinned into the actual
  connection lookup, including after every redirect;
- explicit method and path allowlists;
- bounded headers and request body;
- connection, first-byte, idle, and total deadlines;
- bounded manual 307/308 redirects only to the same configured origin and
  authorized operation path, with fresh address authorization on every hop;
- bounded response bytes;
- cancellation propagation;
- explicit HTTPS proxy configuration from the safe snapshot only, with the
  proxy origin independently address-authorized and pinned;
- TLS verification with no disable switch;
- structured request metadata that excludes secret header values.

ComfyUI local HTTP/WebSocket continues to require the M3 exact-origin
`LocalServiceCapability`; that exception is not reusable by generic downloads.

### 10.2 Operation Semantics

Each remote operation declares:

```ts
type ProviderOperationSemantics =
  | "read"
  | "idempotent-submit"
  | "non-idempotent-submit";
```

- Reads, polls, and verified downloads may use bounded exponential retry.
- An idempotent submit must carry a stable provider-supported idempotency key.
- A non-idempotent submit is never retried after an ambiguous network failure.
- Ambiguous submission returns `SUBMISSION_UNKNOWN` so a workflow adapter can
  reconcile by external task identity or fail explicitly.
- Retry delay respects `Retry-After`, cancellation, task deadline, maximum
  attempts, and the provider concurrency limit.

Provider Core owns remote-operation retry. PipelineRunner owns step-level retry
and recovery. Retry metadata prevents the two layers from forming an unbounded
loop.

### 10.3 Concurrency

Each Registry snapshot owns fair FIFO semaphores by provider and capability.
Waiting for a permit observes cancellation and deadline. A released or failed
operation always returns its permit. RunningHub's characterized frame ordering
remains owned by M4; the M5 semaphore only bounds remote work.

## 11. Provider Failure Contract

All adapter failures are converted to a strict safe record before crossing the
Provider Core boundary.

```ts
type ProviderFailureCode =
  | "CONFIG_INVALID"
  | "CAPABILITY_UNAVAILABLE"
  | "AUTHENTICATION_FAILED"
  | "PERMISSION_DENIED"
  | "RATE_LIMITED"
  | "QUOTA_EXCEEDED"
  | "NETWORK_UNAVAILABLE"
  | "TIMEOUT"
  | "UPSTREAM_UNAVAILABLE"
  | "UPSTREAM_REJECTED"
  | "SUBMISSION_UNKNOWN"
  | "OUTPUT_INVALID"
  | "DOWNLOAD_FAILED"
  | "CANCELLED";

interface ProviderFailure {
  readonly adapter: AdapterIdentity;
  readonly code: ProviderFailureCode;
  readonly correlation_id: string;
  readonly detail: string;
  readonly model_id?: string;
  readonly phase:
    | "configure"
    | "connect"
    | "submit"
    | "poll"
    | "download"
    | "decode"
    | "cancel";
  readonly provider_id: string;
  readonly retry_after_ms?: number;
  readonly retryable: boolean;
}
```

Adapters may reject only with a `ProviderOperationError` containing a parsed
`ProviderFailure`. Provider Core catches every unknown thrown value and replaces
it with a generic safe failure. The existing capability port success signatures
remain unchanged.

Required mappings:

| Condition | Failure |
|---|---|
| Invalid local profile | `CONFIG_INVALID`, not retryable |
| Unregistered capability/model | `CAPABILITY_UNAVAILABLE`, not retryable |
| HTTP 401 | `AUTHENTICATION_FAILED`, not retryable |
| HTTP 403 | `PERMISSION_DENIED`, not retryable |
| HTTP 429 | `RATE_LIMITED`, retryable within policy |
| Explicit exhausted account quota | `QUOTA_EXCEEDED`, not retryable |
| DNS/connectivity failure | `NETWORK_UNAVAILABLE`, retryable within policy |
| Deadline exceeded | `TIMEOUT`, retryable only when operation semantics allow |
| HTTP 5xx | `UPSTREAM_UNAVAILABLE`, retryable within policy |
| Valid rejection response | `UPSTREAM_REJECTED`, based on provider contract |
| Ambiguous non-idempotent submit | `SUBMISSION_UNKNOWN`, not blindly retried |
| Malformed successful response | `OUTPUT_INVALID`, not retryable |
| Download/decode/probe failure | `DOWNLOAD_FAILED`, based on concrete cause |
| User/task abort | `CANCELLED`, not retryable |

`detail` passes the existing recursive credential, path, URL, and raw-response
sanitizer and is capped at 1,024 characters. It cannot contain Authorization,
cookies, API keys, JWTs, signed URLs, absolute paths, external task references,
or raw response bodies.

## 12. OpenAI-compatible Text Adapter

M5A implements one protocol flavor:

- exact configured HTTPS origin;
- fixed `POST /v1/chat/completions` path;
- bearer authorization resolved internally by the injected transport;
- non-streaming response;
- one user message containing the existing versioned Standard prompt;
- configured model ID;
- `temperature` and `max_output_tokens` mapping;
- JSON object response mode only for descriptors that declare it supported.

The adapter fixes `stream: false` and `n: 1`. It does not accept an arbitrary
request path, raw headers, vendor extension object, or renderer-provided request
body.

For text output, exactly one assistant textual content value is accepted. For
JSON output, assistant content is parsed as JSON and then validated through
`strictJsonValueSchema`; a JSON string is rejected because the current
`TextGenerationResult` requires a non-string JSON value. Tool calls, refusal
objects without usable content, multiple ambiguous choices, truncated JSON, and
non-finite usage counts return `OUTPUT_INVALID`.

M5A does not silently degrade a requested JSON response to plain text. A model
without verified JSON-object support is filtered from that capability and
returns `CAPABILITY_UNAVAILABLE`.

The adapter identity and optional validated token usage are returned with the
existing result. Raw Provider request and response payloads are not retained.

## 13. Standard Pipeline Integration

Utility Standard composition changes from optional direct Text injection to a
Registry lease:

```text
Standard task starts
  -> retain current ProviderRegistrySnapshot
  -> resolveText(Standard content selection)
  -> StandardContentService
  -> TextGenerationPort
  -> release Registry lease at terminal task state
```

The existing deterministic capability path remains available only for explicit
fixtures. Production without a configured Text capability returns
`CAPABILITY_UNAVAILABLE`; it does not instantiate the deterministic adapter.
Production Standard content uses the retained snapshot's `defaults.text`;
configuration changes cannot alter that selection after task start.

Provider failures map to existing safe `OnePixErrorRecord` categories while
preserving retryability:

- configuration/capability failures -> configuration error;
- authentication/permission/quota -> non-retryable provider rejection;
- rate limit/network/timeout/5xx -> retryable provider transient error when
  permitted;
- invalid output -> non-retryable provider rejection;
- cancellation -> task cancelled.

The task coordinator and PipelineRunner remain the only owners of terminal
state, retry, checkpoint, progress, and event publication.

## 14. Desktop IPC And User Experience

M5A replaces provider data in generic Settings IPC with narrow typed methods:

- `provider:list`
- `provider:upsert`
- `provider:credential-set`
- `provider:test`
- `provider:catalog`

Main validates every request and sends only safe response schemas through
Preload.

The UI follows the current Codex-style workbench:

- Provider setup remains in the existing single Settings page.
- Providers appear in a compact flat list.
- At most one row expands inline.
- URL, model, timeout, concurrency, proxy, and credential controls stay in that
  row.
- Save and Test Connection are adjacent commands with inline pending, success,
  and error states.
- No nested modal, secondary settings window, wizard, decorative card stack, or
  provider-specific route is introduced.
- Keyboard focus follows list, fields, Test, then Save.
- Long provider/model names wrap or truncate with an accessible full label.
- Secret input clears after successful save and is never repopulated.

M7 may broaden filtering, defaults, and administration, but it must preserve the
same short continuous flow.

## 15. Agent-ready Integration

M5 does not implement an Agent framework. It produces the safe substrate M9
will consume:

- the frozen model catalog is serializable and contains no credentials;
- model descriptors expose capability and parameter constraints;
- every task is bound to a Registry snapshot ID;
- adapter and model versions are traceable;
- token usage is captured when trustworthy;
- Agent-selected capabilities resolve through the same Registry and Pipeline;
- Tool code cannot obtain the credential resolver or raw transport.

Memory and RAG content never becomes a provider configuration value. M9's
ContextAssembler may place retrieved content into a validated CreativePlan or
prompt through a bounded application contract, but it cannot mutate Provider
Registry state.

## 16. Testing Strategy

### 16.1 Unit

Unit tests cover:

- descriptor and snapshot schemas;
- canonical snapshot identity and monotonic revisions;
- typed Registry resolution and deterministic catalog ordering;
- lease retain/release/dispose behavior;
- new-task/old-task snapshot isolation;
- safe snapshot persistence, digest verification, reference retention, and
  resume;
- credential purpose and lifetime enforcement;
- exact-origin and request-size policy;
- cancellation and every deadline;
- FIFO concurrency and permit release;
- retry bounds, Retry-After, idempotency, and ambiguous submission;
- every Provider failure mapping;
- recursive redaction and diagnostic bounds;
- Chat Completions request and response mapping;
- Text and JSON output validation;
- trustworthy and malformed usage records.

### 16.2 Contract Fixture Server

`@onepix/testing` supplies an in-process server bound to an ephemeral loopback
port. Tests inject its exact local test capability; production adapters cannot
derive or reuse that authority.

The matrix includes:

- success;
- 401 and 403;
- 429 with valid, invalid, absent, and oversized Retry-After;
- 500, 502, 503, and 504;
- connection close before headers;
- partial body and stalled body;
- total timeout and cancellation during backoff;
- malformed JSON, duplicate sensitive keys, excessive nesting, and oversized
  response;
- zero, multiple, tool-call-only, and malformed choices;
- valid/invalid JSON-object content;
- redirect acceptance and rejection;
- secret-bearing upstream diagnostics.

Tests assert sanitized request shape without serializing the real Authorization
value into snapshots, reports, or failure output.

### 16.3 Integration

Integration tests cover:

- typed IPC -> encrypted credential -> safe snapshot -> Registry -> Adapter;
- explicit Test Connection;
- successful Standard title, narration, and visual-prompt generation;
- failure propagation into safe Pipeline errors;
- cancellation through Pipeline, Adapter, transport, and backoff;
- configuration update affecting only new tasks;
- failed candidate Registry construction preserving the current Registry;
- resume with an available and unavailable historical snapshot;
- zero unexpected external I/O.

### 16.4 Desktop E2E

Electron E2E covers Provider configuration, credential save, Test Connection,
model selection, a successful fixture-backed Quick Create, and inline recovery
from a fixture failure.

Screenshots at `1280x800` and `390x844` must show:

- no overlap, clipping, inaccessible action, or horizontal page scroll;
- one continuous Settings flow;
- no nested dialog;
- visible row-level pending/error/success state;
- cleared secret input after save.

The DOM and all Renderer-visible IPC responses are scanned for the submitted
secret.

### 16.5 Real Provider Smoke

Pull requests do not contact paid services. Explicit Nightly/RC jobs may use
repository secrets and must:

- bind evidence to the candidate SHA and Adapter version;
- record capability, phase outcomes, and safe timing only;
- never upload prompts, generated text/media, raw responses, credentials, or
  signed URLs;
- distinguish failed, skipped, expired, budget-blocked, and passed lanes.

M5A may smoke a real Text Provider. Full M5 acceptance additionally requires a
media Provider smoke that completes authentication, submission, polling,
download, and decode.

## 17. Verification And Gates

M5A adds:

```bash
pnpm test:m5a
pnpm test:m5a:coverage
pnpm test:m5a:canonical
pnpm test:m5a:repeat
```

The canonical gate runs the complete local fixture-backed Standard Text path.
The repeat gate runs it sequentially 20 times and binds every result to the
candidate and safe snapshot identity.

Acceptance requires:

- `@onepix/provider-adapters` lines >= 85%;
- `@onepix/provider-adapters` branches >= 80%;
- the Fixture Server matrix passes;
- no unexpected external I/O;
- `pnpm check` passes;
- M2, M3, and M4 local gates do not regress;
- desktop layout checks pass at both required viewports;
- package verification confirms no credential, fixture-only capability, or
  raw provider response is sealed into the application.

M5A is marked `LOCAL_PASS` only after its complete local sequence. M5 remains
`TRUSTED_EVIDENCE_BLOCKED` until M5A-M5E and candidate-bound trusted evidence
pass. A GitHub Actions budget or capacity restriction is a release blocker, not
a passing result.

## 18. Delivery And Review Boundaries

Each M5 sub-milestone receives its own detailed implementation plan, TDD cycles,
fresh implementation review, complete local gate, and candidate-bound evidence
record.

The first plan covers M5A only. It must leave explicit interfaces for M5B-M5E,
but it must not add placeholder runtime behavior, dormant vendor SDKs, or
unverified provider model claims.

No M5 change may:

- bypass typed IPC;
- expose a generic file, network, credential, or provider-call API;
- let Renderer or Agent code call an adapter directly;
- let an adapter write task state or arbitrary files;
- silently switch model, provider, Registry snapshot, or deterministic fixture;
- represent missing trusted evidence as completion.
