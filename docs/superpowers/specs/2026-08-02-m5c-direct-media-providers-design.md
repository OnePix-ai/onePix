# M5C Direct Media Providers Design

**Date:** 2026-08-02
**Status:** Approved design, written specification pending user review
**Milestone:** M5C Direct Media Providers
**Parent design:** `docs/superpowers/specs/2026-07-28-m5-provider-adapters-design.md`
**Entry candidate:** `efaa6161a075565ef0c22a7b3900b344e27fcbba`

## 1. Purpose

M5C adds production vision, image, and video adapters to the common Provider
Registry completed in M5A and extended in M5B. It migrates every direct-media
provider named by the legacy source implementation reference: DashScope Vision, DashScope Image,
DashScope Video, OpenAI Image, Seedream Image, Seedance Video, and Kling Video.

The deterministic pipeline remains the only execution authority. A future
Agent may inspect safe capability and parameter metadata, then select an exact
provider and model in a validated plan. It does not receive credentials, local
paths, data URLs, signed result URLs, raw provider payloads, or a second media
execution path.

M5B candidate `efaa6161a075565ef0c22a7b3900b344e27fcbba` passed its complete local
gate. Trusted cross-platform CI remains deliberately deferred until the unified
M5B-M8 candidate, in accordance with the standing local-first migration
strategy.

## 2. Required Outcomes

M5C must deliver:

- exact Registry resolution for production Vision, Image, and Video ports;
- strict task-owned media inputs instead of local paths in generic parameters;
- fixture-backed HTTP implementations with no vendor SDK in production;
- versioned, model-specific parameter schemas and protocol bindings;
- complete characterization of all seven legacy source implementation provider mappings;
- synchronous vision plus synchronous and asynchronous image execution with
  bounded response decoding;
- persistent asynchronous video submission, polling, recovery, and guarded
  cancellation;
- verified local materialization of every generated image and video;
- typed Utility, Main, preload, Renderer, and Standard pipeline integration;
- four compact provider setup rows for DashScope, OpenAI Image, Volcengine Ark,
  and Kling;
- focused local verification per vertical slice and one consolidated M5C gate.

Production execution must not invoke legacy source implementation, load a vendor SDK, read a sibling
repository, silently change providers, or return a remote URL to the Renderer.

## 3. Scope And Non-Goals

### 3.1 Included

- DashScope multimodal Vision analysis over the reviewed multimodal generation
  protocol.
- DashScope image generation and image editing for explicitly registered
  synchronous and asynchronous protocol variants.
- OpenAI image generation and editing for explicitly registered Image API
  model variants.
- Volcengine Ark Seedream image generation and editing.
- DashScope Wan video families required by the reference behavior: text to
  video, first-frame image to video, first-and-last-frame video, continuation,
  reviewed reference-to-video inputs, and reviewed video-edit inputs.
- Volcengine Ark Seedance text-to-video and image-to-video.
- Kling text-to-video and image-to-video for characterized model variants.
- Provider-specific output policies, base64 decoding, media probing, artifact
  publication, asynchronous task ownership, and restart recovery.
- Safe starter configuration and direct-media selection in the existing
  Standard image and video paths.

### 3.2 Excluded

- M5D Edge TTS and ComfyUI Speech registration.
- M5E genuine-provider RC evidence and the complete M5 release gate.
- Streaming vision or progressive image previews.
- Image sets, multiple selected outputs, or a media gallery. The current ports
  return exactly one task-owned artifact.
- Callbacks or a local public callback server. Async providers are polled.
- Unrestricted provider endpoints or output hosts, model-name guessing, or
  runtime discovery of undocumented protocol shapes. Explicit exact HTTPS
  custom profiles remain within the M5 profile policy.
- Agent Runtime, Memory, RAG, Tools, Skills, autonomous approvals, and model
  selection policy. They remain M9 work above the deterministic pipeline.
- GitHub Actions for individual M5C implementation tasks.

## 4. Chosen Delivery Strategy

M5C uses vertical provider slices on top of a small shared direct-media kernel:

1. Characterize the legacy source implementation mappings and add the missing task-owned input
   contracts, Registry factories, resource resolver, materializers, and async
   binding store.
2. Implement DashScope Vision and DashScope Image first to prove multimodal
   input, synchronous output, and the DashScope protocol variants.
3. Implement OpenAI Image and Seedream Image through the shared direct-image
   materialization boundary while retaining vendor-specific request schemas.
4. Implement DashScope Video, Seedance, and Kling through the shared async task
   lifecycle while retaining vendor-specific submit, poll, cancel, and output
   parsers.
5. Activate Utility, Standard, typed desktop settings, and the consolidated
   local M5C gate.

Rejected alternatives:

- Implementing all seven adapters in parallel would obscure protocol and
  recovery defects behind a broad change set.
- Implementing one complete vendor at a time would duplicate media decoding,
  task persistence, resource ownership, and output security before those
  boundaries stabilize.
- Limiting M5C to text-to-image and text-to-video would omit the reference
  application's image editing and image-to-video behavior.
- Reusing the legacy source implementation SDKs through a sidecar would violate the pure JS/TS client
  boundary and make packaging and recovery nondeterministic.

## 5. Architecture

```text
React Renderer
  -> typed preload IPC
  -> Electron Main: safe profile + encrypted credential reference
  -> Utility immutable Provider Registry lease
  -> exact model protocol binding
  -> VisionAdapter | ImageAdapter | AsyncVideoAdapter
  -> task-owned ResourceResolver
  -> injected ProviderHttpTransport + ProviderMediaHttpTransport
  -> DirectMediaTaskBindingStore for accepted async submissions
  -> DirectMediaMaterializer + media probe + ArtifactStore
  -> VisionAnalysisPort | ImageGenerationPort | VideoGenerationPort
  -> Standard services
  -> deterministic Pipeline
```

Shared code owns only cross-provider invariants: strict operation deadlines,
concurrency, abort handling, credential leases, task bindings, bounded base64
decode, URL policy, staging, media verification, and artifact commit. Request
and response schemas, routes, headers, status values, and parameter mappings
remain provider-specific modules.

No generic adapter walks an arbitrary JSON body to find a URL or task ID. Every
accepted response shape is an explicit strict schema.

## 6. Public Port And Registry Changes

### 6.1 Task-Owned Direct-Media Inputs

The current Image and Video requests cannot represent reference media without
placing local paths or data URLs in `parameters`. M5C makes those inputs typed:

```ts
type ImageGenerationInput = {
  readonly kind: "reference_image";
  readonly resource: ResourceRef;
};

type VideoGenerationInput =
  | { readonly kind: "first_frame"; readonly resource: ResourceRef }
  | { readonly kind: "last_frame"; readonly resource: ResourceRef }
  | { readonly kind: "first_clip"; readonly resource: ResourceRef }
  | { readonly kind: "reference_image"; readonly resource: ResourceRef }
  | { readonly kind: "reference_video"; readonly resource: ResourceRef }
  | { readonly kind: "reference_audio"; readonly resource: ResourceRef }
  | { readonly kind: "driving_audio"; readonly resource: ResourceRef };
```

`ImageGenerationRequest` gains required `inputs`, bounded to zero through 16
reference images. `VideoGenerationRequest` gains required `inputs`, bounded to
zero through 16 typed items. Existing direct text-generation call sites pass an
empty array. Every resource must belong to `request.task_id`, match the declared
media kind, and be unique by resource identity and input role where the role is
singular.

The provider-neutral schema accepts the union, but the selected model's strict
parameter schema and internal protocol binding further restrict counts and
combinations. For example, a first-frame-only model rejects `last_frame`, and a
Wan continuation model rejects `first_frame` plus `first_clip`. Unsupported
combinations fail before credential acquisition or network I/O.

Generic `parameters` remains strict JSON and cannot contain `ResourceRef`, file
paths, URLs, data URLs, Authorization values, task IDs, model IDs, or provider
route overrides.

### 6.2 Registry Factories

`ProviderAdapterRegistration` gains:

```ts
createVision?(
  model: ModelDescriptor,
  context: ProviderAdapterContext,
): VisionAnalysisPort;

createImage?(
  model: ModelDescriptor,
  context: ProviderAdapterContext,
): ImageGenerationPort;

createVideo?(
  model: ModelDescriptor,
  context: ProviderAdapterContext,
): VideoGenerationPort;
```

`resolveVision`, `resolveImage`, and `resolveVideo` use the same exact checks as
Text and Workflow: enabled profile, verified model, matching provider, exact
model ID and version, matching adapter identity, declared capability, and a
registered factory. Defaults fail Registry construction when they cannot be
resolved exactly.

The Registry never selects a provider by searching a model name for `wan`,
`gpt`, `seedream`, `seedance`, or `kling`. An internal immutable
`DirectMediaModelBinding` maps the exact provider/model/version/adapter tuple to
one reviewed protocol variant and parameter validator. This binding is not
exposed to the Renderer or Agent catalog.

### 6.3 Lease Stability

Each direct-media adapter is created from an immutable Registry lease. The
lease fixes endpoint, output origins, proxy, credential reference, timeout,
concurrency, model version, parameter schema, and protocol binding for the
operation. Saving settings activates a candidate snapshot for new tasks only.
An accepted async task keeps its original snapshot identity and recovery data
until terminal reconciliation.

### 6.4 Provider Profile Schema Version 3

Direct-media output policy and Kling's two-field authentication must be part of
the immutable profile identity. `ProviderConfigSnapshotBody.schema_version`
therefore advances from 2 to 3. HTTPS profiles gain:

```ts
type ProviderCredentialKind = "bearer" | "kling-access-secret";

interface SafeHttpsProviderProfileV3 {
  readonly credential_kind: ProviderCredentialKind;
  readonly credential_ref?: CredentialRef;
  readonly result_origins: readonly string[];
}
```

`result_origins` contains zero through eight unique, sorted, exact HTTPS
origins. It contains no paths, wildcards, suffix matches, credentials, query
strings, fragments, or IP-literal exceptions. A custom direct-media endpoint
defaults to its own exact origin and can add only explicit exact origins. Local
ComfyUI profiles have `credential_kind: "none"` and an empty result-origin list
through the local endpoint variant.

The version-2 to version-3 migration is deterministic and atomic: HTTPS
profiles become `credential_kind: "bearer"` and receive their endpoint origin
as the sole result origin; local ComfyUI profiles become `none` with no result
origins. Built-in M5B provider-specific output policies remain valid and do not
silently widen from migrated profile data. A versioned direct-media protocol
binding may also carry a reviewed built-in vendor output policy when official
responses use dynamic provider-owned object-storage hosts. That policy is part
of the protocol digest and cannot be edited in settings. Persistence occurs
only after the complete version-3 snapshot validates and hashes successfully.

### 6.5 Credential Contracts

Existing providers retain raw bearer secret bytes behind one opaque
`credential_ref`. A Kling profile stores a strict encrypted credential envelope
containing `access_key`, `secret_key`, envelope kind, and schema version. The
safe profile exposes only `credential_kind`; neither field value crosses IPC.

The credential request contract gains a `kling-jwt-hs256` authorization
placement. `ProviderHttpTransport`, not the Kling adapter, consumes the lease,
strictly parses the encrypted envelope, creates a short-lived token with exact
`iss`, `iat`, `nbf`, and `exp` claims, injects the Bearer header, and clears
mutable secret, signing, and encoded-body buffers after send. The request-scoped
token reference is dropped immediately and is never logged or persisted. The
adapter never receives either key or an Authorization value. Token TTL is fixed
at 30 minutes with a five-second negative `nbf` clock allowance and is covered
by an injected clock in tests.

## 7. Provider And Protocol Matrix

### 7.1 DashScope Vision

- Provider profile: `dashscope`.
- Capability: `vision`.
- Protocol: synchronous
  `/api/v1/services/aigc/multimodal-generation/generation`.
- Request: one user message containing prompt text followed by ordered image or
  video content. Task-owned local inputs are encoded as bounded data URLs only
  for model variants whose characterized protocol permits them.
- Response: exact first assistant text or strict JSON content according to
  `response_format`; missing, mixed, or malformed content is rejected.
- `enable_thinking` is a model-parameter field with a reviewed default, not a
  hidden adapter constant.
- Streaming is not enabled in M5C.

The legacy source implementation `QwenVLClient` behavior is characterized for ordered text/image/video
content, model forwarding, non-stream execution, and response extraction. Its
SDK dependency, global API key mutation, and exception text are not preserved.

### 7.2 DashScope Image

- Provider profile: `dashscope`.
- Capability: `image`.
- Protocol variants are bound by exact model registration, never guessed at
  runtime. The initial inventory covers the reference synchronous multimodal
  image path and the documented asynchronous image-generation path where a
  registered model requires it.
- Text-to-image sends prompt content; image editing sends ordered task-owned
  reference images before the prompt.
- Size, count, watermark, interleave, and output-count behavior come from the
  model's strict parameter schema. M5C requests and accepts one final image.
- Async variants use the same persistent task lifecycle as video.

The reference model families `wan2.6-t2i`, `wan2.7-image`, and
`wan2.7-image-pro` are inventoried, but a model is marked `verified: true` only
when its exact current HTTP protocol and fixture are reviewed. No deprecated
alias is silently mapped to another model.

### 7.3 OpenAI Image

- Provider profile: `openai-image`.
- Capability: `image`.
- Text-to-image uses `POST /v1/images/generations`.
- Image editing uses `POST /v1/images/edits` with bounded multipart resources
  only for model registrations that declare image input support.
- The adapter requests and accepts base64 output for first-party Image API
  models. It decodes directly into task staging and does not trust a returned
  remote URL.
- Size, quality, background, output format, compression, moderation, and input
  count are model-version parameters. Unsupported dimensions fail locally.
- A custom exact HTTPS origin remains possible, but its response shape must
  pass the same strict schema and output policy. An undocumented `extra_body`
  image field from the legacy source implementation relay implementation is not a production
  contract.

The initial exact model inventory includes the characterized `gpt-image-2`
path. Later model IDs require a new reviewed binding and parameter schema; a
mutable `latest` alias does not become verified automatically.

### 7.4 Seedream Image

- Provider profile: `volcengine-ark`.
- Capability: `image`.
- Protocol: Ark `POST /api/v3/images/generations` using the ImageGenerations
  request and response contract.
- Input references are bounded URL-safe data values produced only by the
  task-owned resolver.
- M5C sets non-streaming, single-image generation and requests `b64_json` when
  the exact registered model supports it. A reviewed URL-only variant uses the
  remote materializer.
- Size is validated against the exact model schema. The adapter does not
  silently upscale an unsupported request as the legacy source implementation did.
- Seed, quality, style, watermark, sequential generation, guidance, and prompt
  optimization fields are admitted only when declared by that model version.

Reference aliases such as `doubao-seedream-4-0`, `4-5`, and `5-0` are retained
in the characterization inventory, but production selection stores an exact
model or endpoint ID. Alias normalization is an explicit migration at settings
load time and is never performed during an active request.

### 7.5 DashScope Video

- Provider profile: `dashscope`.
- Capability: `video`.
- Submit: exact registered DashScope video route with
  `X-DashScope-Async: enable` when required.
- Poll: `GET /api/v1/tasks/{task_id}`.
- Queued cancel: `POST /api/v1/tasks/{task_id}/cancel`; only a persisted owned
  task in `PENDING` state may be targeted.
- Terminal states: `SUCCEEDED`, `FAILED`, `CANCELED`, and documented expiry or
  unknown states. Unrecognized states fail closed after bounded observation.
- Inputs: exact model bindings select text-only, legacy `img_url`, Wan media
  arrays, reference media, or video-edit media. The adapter does not infer a
  protocol from a model-name substring.

The characterized field set includes duration, shot type, ratio, resolution,
negative prompt, prompt extension, watermark, seed, audio, first and last
frames, first clip, driving audio, reference images, reference videos, and
reference voice where the exact model supports them.

### 7.6 Seedance Video

- Provider profile: `volcengine-ark`.
- Capability: `video`.
- Submit: `POST /api/v3/contents/generations/tasks`.
- Poll: `GET /api/v3/contents/generations/tasks/{task_id}`.
- Cancel: `DELETE /api/v3/contents/generations/tasks/{task_id}` is used only
  for an exact owned task; queued cancellation is treated as supported, while
  a running-task rejection is safe and terminal for the local cancel attempt.
- States: `queued`, `running`, `cancelled`, `succeeded`, and `failed`.
- Inputs: text and optional first-frame image content. Additional roles are
  enabled only by a future exact protocol binding.
- Parameters: duration or frames, ratio, resolution, seed, watermark,
  generated audio, and return-last-frame only where declared by the model.

The legacy source implementation submit/poll/download mapping remains the compatibility baseline.
M5C adds official cancellation and strict status handling without changing a
successful request's observable media result.

### 7.7 Kling Video

- Provider profile: `kling`.
- Capability: `video`.
- Authentication: short-lived HS256 JWT created at the credential boundary
  from separate access-key and secret-key fields. Neither key nor token enters
  adapter diagnostics or persistence.
- Submit: `POST /v1/videos/text2video` or
  `POST /v1/videos/image2video` chosen by typed inputs and exact model binding.
- Poll: `GET /v1/videos/{operation}/{task_id}`.
- States: `submitted`, `processing`, `succeed`, and `failed` as characterized.
- Output: the first validated video in `task_result.videos` is materialized.
- Parameters: exact model ID, mode, duration, sound, aspect ratio, negative
  prompt, and other reviewed model-version fields.

Kling receives an `external_task_id` derived from the onePix task and
correlation identity when the exact registered protocol supports querying by
that value. That variant can reconcile an ambiguous response through the
documented exact-ID query. Variants without this support return
`SUBMISSION_UNKNOWN` and never resubmit. M5C does not claim remote cancellation
until an official target-specific cancellation contract is fixture-backed.

## 8. Parameter Schema Policy

Every verified direct-media model has one immutable, versioned strict JSON
Schema subset and one matching runtime validator. The public schema contains
only safe planning information: property names, JSON types, enum values,
bounds, defaults, descriptions, and required fields. It cannot contain routes,
credentials, output hosts, local paths, raw request fragments, callbacks, or
arbitrary extension fields.

Rules:

- unknown parameters fail locally;
- adapter-controlled fields cannot be overridden through parameters;
- width and height map through an exact model size table or exact accepted
  dimension rule;
- unsupported dimensions, duration, aspect ratio, input count, input role,
  MIME type, and parameter combinations fail before network I/O;
- adapter defaults and the published schema defaults are identical;
- model IDs are exact configured values, not a mutable `latest` alias;
- a provider API change requires a new adapter or model binding version and new
  fixtures before activation;
- `verified: true` means the exact model binding, request, response, error,
  output, and cancellation behavior has passing offline contract coverage.

## 9. Resource Resolution And Upload

Adapters receive `ResourceRef`, never filesystem paths. An injected
`DirectMediaResourceResolver`:

1. proves task ownership and expected media kind;
2. opens the resource from task-owned storage;
3. enforces per-kind byte, pixel, duration, and MIME limits;
4. probes image, video, or audio content before encoding;
5. yields a bounded stream or bounded data URL to the adapter;
6. zeroes or releases temporary encoded buffers after the request settles.

Provider bindings choose one reviewed input transport: JSON data URL,
multipart upload, bare base64, or provider-owned upload. A local `file://` URL
is never sent over direct HTTP. Public input URLs from user parameters are not
accepted. Base64 limits are applied to decoded and encoded size before a full
request body is allocated.

The existing `ProviderHttpTransport` keeps its 1 MiB control-body and
single-file limits for M5A/M5B traffic. M5C adds an injected
`ProviderMediaHttpTransport` that reuses the same endpoint authorization,
credential injection, proxy, redirect, deadline, retry, and response controls.
It accepts media only through a nominal `DirectMediaUploadGrant` created by the
task-owned resolver. Adapters cannot create a grant from bytes or paths.

The media transport supports bounded canonical JSON bodies and streaming
multipart with up to 16 named files. It requires a known content length for
every part, rejects chunk growth beyond that length, and never buffers an
entire video solely to calculate a multipart boundary. Product limits are:

- 20 MiB per image and 64 MiB aggregate image input;
- 20 MiB per audio input;
- 128 MiB per video or first-clip input and 160 MiB aggregate media input;
- 20 MiB decoded per data URL and 64 MiB total encoded JSON media body;
- 64 MiB decoded image output; and
- 2 GiB streamed video output.

An exact provider/model binding may declare a lower limit. It cannot raise a
product limit. A model that requires a larger or unsupported input transport
fails locally with `CONFIG_INVALID`; it does not fall back to a public upload
service or an arbitrary URL.

Kling's legacy JPEG normalization is implemented as an explicit, deterministic
media transform only for protocol variants that require bare JPEG base64. It
preserves orientation, applies fixed color conversion and quality rules, and
is covered by pixel-dimension and byte-limit tests.

## 10. Async Task Persistence And Recovery

`DirectMediaTaskBindingStore` follows the atomic, versioned persistence rules
already proven by `WorkflowTaskBindingStore`. A record contains only:

```ts
interface DirectMediaTaskBinding {
  readonly adapter: AdapterIdentity;
  readonly capability: "image" | "video";
  readonly external_task_ref: string;
  readonly model_id: string;
  readonly operation: DirectMediaOperation;
  readonly profile_digest: string;
  readonly provider_id: string;
  readonly protocol_digest: string;
  readonly snapshot_id: ProviderSnapshotId;
  readonly state: "submitted" | "polling" | "detached";
  readonly submitted_at: string;
  readonly task_id: GenerationTaskId;
}

interface DirectMediaTaskRecovery {
  readonly binding: DirectMediaTaskBinding;
  readonly model: ModelDescriptor;
  readonly profile: SafeProviderProfile;
  readonly protocol: DirectMediaProtocolBinding;
}
```

The identity key is the canonical composite of adapter identity, provider,
model, operation, protocol digest, snapshot, and external task reference. A
record is persisted atomically immediately after a valid accepted submission
returns an external task ID and before the first poll.

`DirectMediaOperation` is a closed internal enum of reviewed operations such as
DashScope image, DashScope video, Ark video, Kling text-to-video, and Kling
image-to-video. The recovery envelope contains the exact safe profile, model,
and protocol binding required to reconstruct the retired Registry snapshot. It
contains no credential bytes, JWT, prompt, input media, provider response,
signed output URL, or local path. `profile_digest`, `protocol_digest`, and the
canonical snapshot ID are recomputed on load and must match before any request.

Recovery rules:

- a resumed task with a valid binding polls the existing external task and
  never submits again;
- the original snapshot is restored from task recovery data, and a current
  profile cannot replace its endpoint, credential, model, or output policy;
- the persisted credential reference must still resolve; a missing or replaced
  reference fails safely and never causes submission under a current profile;
- malformed, duplicated, cross-task, cross-snapshot, or protocol-mismatched
  records fail closed;
- a definite pre-acceptance rejection maps to the provider failure taxonomy;
- timeout, disconnect, or malformed response after request transmission maps
  to `SUBMISSION_UNKNOWN` unless that exact protocol has a characterized
  idempotency or external-ID reconciliation path;
- polling may retry bounded transient failures; non-idempotent submission may
  not;
- terminal completion removes the binding only after output materialization
  commits or a terminal provider failure is durably observed.

Abort before submission prevents the request. Abort after accepted submission
targets only the persisted owned task and only through a characterized cancel
operation. When remote cancellation is unsupported or unsafe, onePix stops
foreground polling, marks the binding `detached`, returns `CANCELLED`, and may
later observe the same external task for cleanup. It never submits a replacement
for a detached binding.

## 11. Output Security And Materialization

Every Image and Video result becomes a task-owned local artifact before the
port returns. There are two accepted result forms:

- bounded base64 decoded directly into task staging;
- a signed or ordinary HTTPS URL validated by a provider-specific output
  policy and downloaded through the protected materializer.

`SafeProviderProfile` gains a bounded, sorted `result_origins` list of exact
HTTPS origins. The list is part of the canonical snapshot identity. A custom
endpoint defaults to same-origin output and requires explicit additional exact
origins.

Some first-party providers return signed object-storage hosts with a dynamic,
provider-owned label. Only where official fixtures require it, an immutable
protocol binding may add a reviewed host rule with an exact registrable domain,
fixed suffix, constrained label count and character set, fixed HTTPS port, and
no user-controlled wildcard. The materializer records which exact rule granted
the request. A settings value cannot create or broaden such a rule. Unknown
hosts remain rejected even when they share a CDN or cloud vendor.

For every URL and redirect hop the materializer enforces scheme, exact origin,
DNS and IP policy, no credentials in URL, no fragments, deadline, redirect
count, response bytes, content type, and stream abort. Signed query strings are
used only in memory for the download and are never logged, persisted, exposed
over IPC, or returned in diagnostics.

Base64 payloads have encoded and decoded byte bounds, strict alphabet and
padding checks, and no diagnostic echo. All output paths use task-owned random
staging names. Image headers and dimensions or video container, streams,
duration, and dimensions are probed before `ArtifactStore` atomically commits
the file. The reported result metadata comes from the probe, not the provider
response. A failure deletes staging data and returns `OUTPUT_INVALID`,
`OUTPUT_REJECTED`, or `DOWNLOAD_FAILED` as appropriate.

## 12. Failure, Retry, And Redaction Policy

M5C uses the existing safe failure taxonomy:

- configuration and unsupported model fields: `CONFIG_INVALID` or
  `CAPABILITY_UNAVAILABLE`;
- 401: `AUTHENTICATION_FAILED`;
- 403: `PERMISSION_DENIED`;
- provider quota code: `QUOTA_EXCEEDED`;
- 429: `RATE_LIMITED`, with a bounded parsed retry delay when safe;
- connect and DNS failures: `NETWORK_UNAVAILABLE`;
- operation deadline: `TIMEOUT`;
- retryable 5xx: `UPSTREAM_UNAVAILABLE`;
- definite provider validation or moderation rejection: `UPSTREAM_REJECTED`;
- accepted-state uncertainty: `SUBMISSION_UNKNOWN`;
- malformed terminal media: `OUTPUT_INVALID` or `OUTPUT_REJECTED`;
- protected download failure: `DOWNLOAD_FAILED`;
- caller abort: `CANCELLED`; and
- unsafe target cancellation: `CANCEL_UNSAFE`.

Synchronous requests may retry only before a response when the operation is
declared idempotent by its exact protocol binding. Async poll and protected
download operations may use bounded transient retry. Non-idempotent submit is
never retried after transmission unless an exact provider idempotency contract
is characterized.

Safe diagnostics may include adapter, provider, exact model, operation phase,
correlation ID, normalized status class, bounded vendor code, attempt count,
and elapsed time. They cannot include prompts, media, API keys, JWTs,
Authorization values, request bodies, response bodies, local paths, task
binding documents, signed URLs, output filenames, DNS answers, cookies, or
proxy credentials.

## 13. Utility, Standard, And Agent-Ready Integration

Utility owns registrations, transports, protocol bindings, credential
injection, resource resolution, task persistence, materialization, and Registry
leases. Electron Main owns safe profiles and encrypted credential records.
Renderer receives only safe profile state and capability metadata.

`StandardVisualService` remains provider-neutral. It resolves the configured
Image or Video port from the task's Registry lease and supplies an empty input
list for the current text-only Standard templates. Typed reference media is
available to future templates without changing provider adapters. No service
branches on a provider ID.

The safe model catalog and strict parameter schemas are the future Agent-facing
capability surface. M9 may plan a model, dimensions, duration, and legal input
roles from this catalog, but policy validation must construct the typed request
and the deterministic pipeline must execute it. Agent Memory, RAG, Tools, and
Skills cannot call provider transports or materializers directly.

## 14. Desktop Settings Interaction

The existing Provider section gains four disabled starter rows:

- DashScope Direct Media: Vision, Image, and Video models;
- OpenAI Image;
- Volcengine Ark: Seedream Image and Seedance Video models;
- Kling Video.

The interaction stays flat and compact:

- one Settings page and one provider list;
- at most one provider row expanded inline;
- endpoint, exact result origins, credentials, proxy, timeout, concurrency,
  capabilities, and model parameter summaries in the same flow;
- capability and model lists use compact rows, not nested cards;
- secrets clear after handoff and never return over IPC;
- model names wrap or truncate with an accessible full label;
- validation, save, and result messages remain adjacent to the active row;
- no modal, wizard, secondary route, nested settings window, or card stack;
- keyboard focus remains predictable at 1280x800 and 390x844.

A generation request is never used as a connection test because it can incur
cost. `Test` is enabled only for a provider with an official, non-generative,
fixture-backed authentication probe. Otherwise the action is labeled
`Validate` and performs strict local configuration, credential-presence, and
origin-policy validation without claiming network success. A successful local
validation says `Configuration valid`, not `Connection successful`.

Saving a profile creates a candidate Registry snapshot. Activation is atomic
and affects only newly started tasks. Failed validation or Registry creation
leaves the active snapshot unchanged.

## 15. Characterization And Compatibility

Before each TypeScript adapter is implemented, M5C adds deterministic legacy source implementation
characterization for the corresponding source module:

- `vlm_dashscope.py`;
- `image_dashscope.py`;
- `image_gpt.py`;
- `image_seedream.py`;
- `video_dashscope.py`;
- `video_seedance.py`; and
- `video_kling.py`.

Characterization records exact request fields, endpoint selection, input
ordering, size mapping, model forwarding, task extraction, status parsing,
output extraction, and error classes. It also records unified-client routing
from `image_client.py` and `video_client.py` so every legacy provider choice is
accounted for.

Reviewed divergences are explicit:

- production uses HTTP, not legacy source implementation or vendor SDKs;
- provider selection is exact, not model-name substring matching;
- Seedream rejects unsupported dimensions instead of silently upscaling;
- OpenAI image editing uses the documented endpoint instead of an undocumented
  relay `extra_body` field;
- all providers surface failures instead of returning empty result lists;
- retries respect idempotency and deadlines instead of unconditional sleeps;
- output downloads use the reviewed origin policy plus redirect, byte, MIME,
  and media probes;
- task IDs and signed URLs are not logged or returned to the Renderer;
- current official queued-task cancellation is added for DashScope and
  Seedance under strict ownership.

The legacy source implementation remains an immutable development reference. Production
packages contain no legacy source implementation code, interpreter, subprocess call, import path, or
sibling-repository dependency.

## 16. Verification Strategy

### 16.1 Focused TDD Per Slice

Each implementation task runs only its affected contract, unit, integration,
or E2E files. All provider protocol tests use deterministic local fixture
servers, virtual polling time where practical, fixed credentials, and local
media fixtures. They do not contact a production provider or incur charges.

Required focused coverage includes:

- task-owned image and video input schemas, counts, roles, MIME constraints,
  and cross-task rejection;
- exact Registry factories, capability defaults, model identity, unavailable
  paths, snapshot lease stability, and registration disposal;
- version-2 to version-3 profile migration, result-origin canonicalization,
  credential-kind validation, and unchanged active snapshot on failure;
- all seven legacy source implementation request and response mappings plus unified-client routing;
- strict model parameter validation and unsupported combination rejection
  before network I/O;
- DashScope Vision text, JSON, ordered image/video inputs, malformed content,
  abort, and response bounds;
- DashScope, OpenAI, and Seedream image request variants, base64 output, URL
  output, editing inputs, dimensions, malformed data, and media verification;
- DashScope, Seedance, and Kling submit, poll, terminal states, timeout,
  ambiguous submission, restart recovery, no duplicate submit, exact-ID
  reconciliation, cancellation ownership, and unsupported cancellation;
- 401, 403, 408, 429, quota, 5xx, malformed JSON, duplicate JSON keys,
  oversized body, invalid content type, redirect, DNS/IP rejection, and abort;
- encrypted multi-field Kling credentials, short-lived JWT claims, clock
  bounds, and secret redaction;
- base64 limits, temporary-file cleanup, exact result origins, every redirect
  hop, image probe, video probe, and atomic artifact publication;
- Utility activation, Standard direct image/video execution, and no production
  fixture fallback;
- typed IPC and flat provider settings at desktop and mobile widths.

### 16.2 M5C Consolidated Local Gate

After all focused slices pass, one clean candidate runs:

- formatting, lint, strict TypeScript, dependency, export, and architecture
  boundary checks;
- all M2-M5C unit, contract, integration, Electron E2E, and package smoke tests;
- provider-adapter coverage at the inherited M5 thresholds;
- repeated async submission, recovery, cancellation, and protected download
  scenarios;
- packaged application scans for legacy source implementation, vendor SDKs, fixtures, test grants,
  credentials, signed URLs, and sibling-repository paths;
- desktop settings screenshots at 1280x800 and 390x844 with no overlap,
  nested window, clipped action, or broken focus flow;
- native unpacked launch with no residual onePix process after shutdown;
- candidate-bound evidence generation and audit.

The candidate is committed and integrated locally only after this gate passes.
GitHub Actions and cross-platform packaging remain deferred until the unified
M5B-M8 candidate. M5 remains incomplete until M5D and M5E also pass.

## 17. Implementation Slices

### C0: Contracts And Characterization

- Characterize all seven legacy source implementation providers and unified routing.
- Add typed direct-media inputs and update callers.
- Add Registry factories, exact protocol bindings, profile schema version 3,
  and credential contracts.
- Add resource resolver, bounded media transport, base64 decoder, remote
  materializer contract, and async binding persistence.

### C1: DashScope Vision And Image

- Implement exact multimodal Vision parsing.
- Implement registered synchronous and async DashScope image variants.
- Prove data URL inputs, result-origin controls, media probing, and Registry
  integration.

### C2: OpenAI Image And Seedream Image

- Implement OpenAI generation and documented multipart editing.
- Implement Seedream non-stream single-image execution.
- Prove direct base64 publication and reviewed URL fallback.

### C3: DashScope, Seedance, And Kling Video

- Implement each strict submit/poll/output schema.
- Persist accepted external tasks before polling.
- Prove restart recovery, unknown submission, ownership, queued cancellation,
  exact-ID reconciliation, and no duplicate submit.

### C4: Product Integration And Gate

- Register four starter profiles and typed settings flows.
- Activate direct Image and Video in Standard services.
- Add compact desktop/mobile E2E coverage.
- Run one clean M5C local gate and candidate audit.

## 18. Acceptance Criteria

M5C is accepted when:

1. All seven direct-media provider mappings are characterized and represented
   by strict TypeScript adapters with no production legacy source implementation or vendor SDK.
2. Vision, Image, and Video resolve only from exact enabled, verified Registry
   identities and immutable task leases.
3. Reference media crosses the boundary only as task-owned typed resources;
   no local path, user URL, or data URL is accepted through generic parameters.
4. Every verified model has a matching versioned parameter schema and protocol
   binding; unsupported requests fail before network I/O.
5. Async accepted tasks persist before polling, recover without resubmission,
   and return `SUBMISSION_UNKNOWN` when acceptance cannot be reconciled.
6. Cancellation targets only an exact owned task and fails closed when the
   provider operation or state is unsafe.
7. Every generated image and video is bounded, verified, atomically committed,
   and returned as a task-owned local artifact; no signed URL reaches Renderer.
8. Provider failures and diagnostics contain no credentials, prompts, media,
   request bodies, local paths, task records, or signed URLs.
9. Standard direct image and video execution uses the common Registry without
   provider branches or silent fallback.
10. The existing settings page exposes four compact inline provider rows with
    no modal, wizard, nested window, or misleading billable connection test.
11. Focused tests and one consolidated clean M5C local gate pass.
12. No GitHub Actions run is required or triggered during M5C task iteration.

## 19. Protocol References

- DashScope multimodal API:
  `https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-dashscope`
- DashScope current Wan image API:
  `https://www.alibabacloud.com/help/en/model-studio/wan-image-generation-api-reference`
- DashScope Wan 2.7 image API:
  `https://www.alibabacloud.com/help/en/model-studio/wan-image-generation-and-editing-api-reference`
- DashScope Wan 2.7 image-to-video API:
  `https://www.alibabacloud.com/help/en/model-studio/image-to-video-general-api-reference`
- DashScope async task query and cancellation:
  `https://www.alibabacloud.com/help/en/model-studio/manage-asynchronous-tasks`
- OpenAI Image model and endpoint reference:
  `https://developers.openai.com/api/docs/models/gpt-image-2`
- Volcengine Ark ImageGenerations:
  `https://api.volcengine.com/api-docs/view?action=ImageGenerations&serviceCode=ark&version=2024-01-01`
- Volcengine Ark video task creation:
  `https://api.volcengine.com/api-docs/view?action=CreateContentsGenerationsTasks&serviceCode=ark&version=2024-01-01`
- Volcengine Ark video task query:
  `https://api.volcengine.com/api-docs/view?action=GetContentsGenerationsTask&serviceCode=ark&version=2024-01-01`
- Kling official developer portal, with the current page unavailable to the
  automated reader; implementation therefore requires reviewed local fixtures
  for every accepted field and state:
  `https://app.klingai.com/global/dev/document-api/quickStart/productIntroduction/overview`
