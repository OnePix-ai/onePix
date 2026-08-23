# Alibaba Cloud Model Studio Token Plan Provider Design

**Date:** 2026-08-23
**Status:** Recommended architecture approved; detailed specification pending user review
**Product:** onePix (`一素`)
**Parent designs:**

- `docs/superpowers/specs/2026-07-28-m5-provider-adapters-design.md`
- `docs/superpowers/specs/2026-08-02-m5c-direct-media-providers-design.md`
- `docs/superpowers/specs/2026-08-14-provider-instances-llm-tts-design.md`

## 1. Purpose

This change adds first-class Alibaba Cloud Model Studio Token Plan support to
onePix for the complete Personal-plan catalog visible on 2026-08-23:

- Text generation and reasoning;
- Vision understanding;
- Image generation and editing;
- Speech synthesis;
- Speech recognition;
- Real-time speech conversation;
- Video generation;
- Provider-managed Harness tools.

It also fixes the existing Alibaba Qwen profile-creation failure shown by the
user. The fix and the Token Plan integration share one security invariant:
fixed provider API paths must be represented by the Provider template and
validated as canonical API paths, not rejected as Renderer-controlled local
filesystem paths and not accepted as arbitrary routes.

The deterministic Pipeline remains the only authority for media work. The
Agent may select a Token Plan capability, but it may not read credentials,
construct curl commands, call an arbitrary provider URL, download a result to
an arbitrary path, or bypass `pipeline.execute`.

## 2. Official Evidence And Contract Snapshot

The implementation is pinned to a reviewed evidence snapshot rather than
guessing behavior from model names.

Primary sources:

- [Token Plan overview](https://help.aliyun.com/zh/model-studio/token-plan-overview)
- [Token Plan Personal overview and model catalog](https://help.aliyun.com/zh/model-studio/token-plan-personal-overview)
- [Token Plan Personal quick start](https://help.aliyun.com/zh/model-studio/token-plan-personal-quick-start)
- [Token Plan multimodal generation](https://help.aliyun.com/zh/model-studio/token-plan-multimodal-gen)
- [Token Plan Harness tools](https://help.aliyun.com/zh/model-studio/token-plan-harness-tool)
- [OpenAI-compatible Responses API](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-responses)
- [Qwen Audio real-time conversation](https://help.aliyun.com/zh/model-studio/fun-audiochat-realtime)
- [Qwen Audio ASR synchronous API](https://help.aliyun.com/zh/model-studio/non-real-time-speech-recognition-for-fun-asr-flash)

The reviewed Token Plan invariants are:

1. Token Plan currently runs only in China North 2, Beijing.
2. A Personal Token Plan key starts with `sk-sp-` and cannot be mixed with an
   ordinary Model Studio `sk-` or workspace `sk-ws-` key.
3. The OpenAI-compatible Base URL is exactly
   `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`.
4. Image, video, and TTS use the Token Plan host with dedicated DashScope
   operation paths rather than Chat Completions.
5. Harness tools require the Responses API. Chat Completions alone does not
   activate them.
6. Personal Token Plan use is restricted to interactive programming and Agent
   tools. Automated scripts, custom-application backends, and non-interactive
   batch use are prohibited.
7. Personal plan inputs and outputs may be used for service improvement under
   the published plan terms. onePix must disclose this before enabling a
   Personal Token Plan profile.
8. The catalog and limits are commercial service data and can change. The
   implementation therefore carries a dated catalog evidence fixture and does
   not infer new models at runtime.

## 3. Scope And Non-Goals

### 3.1 Included

- One repository-owned `aliyun-token-plan-personal` Provider template.
- One encrypted `sk-sp-` credential reference shared by all capability
  adapters within that profile.
- A fixed Beijing HTTPS/WSS authority with no Renderer-editable origin or
  operation path.
- An Agent-only invocation scope enforced in Main, Utility, Registry, task
  admission, and recovery.
- Separate, typed protocol bindings for Chat Completions, Responses, image,
  video, TTS, ASR, and real-time speech.
- Task-owned input resources and locally materialized image, video, and audio
  artifacts.
- Provider task persistence, polling, cancellation, restart recovery, bounded
  decoding, credential leases, connection tests, and sanitized errors.
- A dedicated Agent planning default separate from Direct/Batch defaults.
- UI disclosure for Agent-only use, plan terms, data-use terms, and the fixed
  Beijing region.
- Fixture-backed conformance tests for every model family and protocol.

### 3.2 Excluded

- Anthropic protocol support. onePix already has a provider-neutral model port,
  and the Token Plan OpenAI-compatible protocol covers the selected design.
- Arbitrary Token Plan Base URLs, workspace IDs, result hosts, headers, paths,
  or model IDs supplied by Renderer state.
- Calling the official multimodal examples through generated Skills, shell, or
  curl. Those examples are useful protocol evidence but violate onePix's
  credential and deterministic-pipeline boundaries.
- Using a Personal Token Plan key from Direct mode, Batch mode, scheduled
  execution, background automation, or a custom service endpoint.
- Pretending a plan tier, remaining Credits value, or concurrency entitlement
  can be inferred from the model endpoint. onePix shows only provider errors
  and locally configured limits unless Alibaba publishes a supported account
  usage API for Token Plan.
- Silent fallback from Token Plan to ordinary DashScope, or vice versa.

## 4. Chosen Architecture

```text
ProviderTemplate aliyun-token-plan-personal@1
  -> ProviderProfileV5 + encrypted sk-sp credential reference
  -> invocation scopes: [agent-interactive]
  -> immutable Token Plan registration
       |-- OpenAI Chat: Text + Vision
       |-- OpenAI Responses: Harness-assisted Agent planning
       |-- DashScope sync/async: Image + Video
       |-- DashScope binary: TTS
       |-- DashScope multimodal: ASR
       `-- DashScope Realtime WSS: interactive speech
  -> Agent-scoped Registry lease
  -> exact model/capability selection
  -> pipeline.execute for every durable media operation
  -> task-owned local artifacts and JSON task records
```

One profile is used because Token Plan exposes one plan credential and one
regional authority. Capability-specific adapters remain separate because their
protocol, response, retry, streaming, artifact, and recovery semantics are not
interchangeable.

The adapter identity is `aliyun-token-plan@1.0.0`; the provider identity is
`aliyun-token-plan`. Every model descriptor in the profile uses that exact
identity. Existing `alibaba-qwen` and `dashscope-media` profiles remain ordinary
Model Studio sources with ordinary credentials and are not migrated or
reinterpreted.

## 5. Invocation Scope And Personal-Plan Compliance

### 5.1 Template Authority

`ProviderTemplate` gains a closed invocation-scope declaration:

```ts
type ProviderInvocationScope = "agent-interactive" | "direct";

interface ProviderTemplate {
  readonly invocation_scopes: readonly ProviderInvocationScope[];
  // existing fields remain
}
```

Existing templates declare both scopes. The Token Plan Personal template
declares only `agent-interactive`. Scope is repository-owned metadata, not an
editable profile config value.

Every Utility registration copies the reviewed scope from its exact template.
The Registry refuses a registration whose scope does not match template
authority.

### 5.2 Provider Snapshot V5

The provider snapshot advances from version 4 to version 5 and separates the
Agent planning selection from direct capability defaults:

```ts
interface ProviderConfigSnapshotBodyV5 {
  readonly schema_version: 5;
  readonly revision: number;
  readonly profiles: readonly SafeProviderProfileV5[];
  readonly defaults: ExactProviderCapabilityDefaults;
  readonly agent_defaults: {
    readonly planning?: CapabilitySelection;
  };
}
```

The exact Token Plan planning profile and model are user-selected. Multiple
Token Plan profiles may exist; no first-profile heuristic is allowed.

Version-4 repository-owned snapshots migrate once to V5 by copying the current
direct Text default into `agent_defaults.planning` when it resolves to an
Agent-capable Text model. Direct defaults otherwise remain byte-equivalent.
V1-V3 behavior does not return and no external legacy runtime participates.

Main enforces:

- direct defaults may resolve only a profile whose template includes `direct`;
- `agent_defaults.planning` may resolve only an enabled, verified Text model
  whose template includes `agent-interactive`;
- disabling/removing a selected profile clears only defaults that reference
  that profile;
- enabling Token Plan never replaces an existing Direct default.

### 5.3 Scoped Registry Leases

Utility exposes two internal lease factories:

- `retainCurrent()` returns a Direct-scoped lease;
- `retainAgentCurrent()` returns an Agent-interactive lease.

Ordinary profiles are visible in both leases. Token Plan Personal is visible
only in the Agent lease. Resolution performs the scope check again; filtering
the catalog alone is not a security boundary.

Agent planning obtains `retainAgentCurrent()`. Direct and Batch task starts
obtain `retainCurrent()`. Agent-created pipeline tasks carry an internal,
Main-issued `provider_invocation_scope: "agent-interactive"` admission claim.
Renderer input cannot set this field. Utility persists the claim in the JSON
task artifact and pins the matching Registry lease for start, resume, and
recovery. Thus Agent media still executes through the deterministic Pipeline
without making Token Plan usable by Direct or Batch callers.

## 6. Provider Template And Catalog

The Personal catalog evidence date is 2026-08-23.

| Model | onePix capability | Input | Output | Protocol |
| --- | --- | --- | --- | --- |
| `qwen3.8-max` | Text, Vision | Text, image, video | Text, JSON | Chat/Responses |
| `qwen3.7-max` | Text | Text | Text, JSON | Chat/Responses |
| `qwen3.7-plus` | Text, Vision | Text, image, video | Text, JSON | Chat/Responses |
| `qwen3.6-flash` | Text, Vision | Text, image, video | Text, JSON | Chat |
| `deepseek-v4-pro` | Text | Text | Text, JSON | Chat |
| `deepseek-v4-pro-0813` | Text | Text | Text, JSON | Chat |
| `deepseek-v4-flash-0731` | Text | Text | Text, JSON | Chat |
| `glm-5.2` | Text | Text | Text, JSON | Chat |
| `qwen-image-3.0-pro` | Image | Text, reference image | Image | DashScope image |
| `wan2.7-image` | Image | Text, reference image | Image | DashScope image |
| `wan2.7-image-pro` | Image | Text, reference image | Image | DashScope image |
| `qwen-audio-3.0-tts-plus` | Speech | Text | Audio | DashScope TTS |
| `qwen-audio-3.0-asr-flash` | Transcription | Audio | Text | DashScope multimodal |
| `qwen-audio-3.0-realtime-plus` | Realtime speech | Text, audio | Text, audio | DashScope Realtime WSS |
| `happyhorse-1.1-t2v` | Video | Text | Video | DashScope async video |
| `happyhorse-1.1-i2v` | Video | Text, first frame | Video | DashScope async video |
| `happyhorse-1.1-r2v` | Video | Text, reference image/video | Video | DashScope async video |

The template exposes execution limits and a closed planning-model enum. It
does not expose origin, base path, operation path, authorization placement,
result host, model IDs, or invocation scope.

Model additions, removals, aliases, and protocol changes require a reviewed
fixture update. A server `/models` response may be used only as a connection
diagnostic; it cannot silently expand the trusted multimodal catalog.

## 7. Text And Vision

### 7.1 Chat Completions

Text and ordinary Vision use:

```text
POST https://token-plan.cn-beijing.maas.aliyuncs.com
     /compatible-mode/v1/chat/completions
Authorization: Bearer <credential lease>
```

The existing strict OpenAI Chat codec is reused only for compatible Text
response shapes. A Token Plan request authority module owns the fixed host,
path, credential placement, model membership, and scope check.

Vision adds a Token Plan-specific Chat message builder. Task-owned images and
videos are read through the injected resource resolver, size-checked, and
encoded as reviewed `image_url` or video content items. No local path or
Renderer-provided URL enters the request.

Responses are bounded before JSON parsing, reject duplicate keys, accept
exactly one final assistant result, and map usage without retaining reasoning
content. JSON requests fail closed unless the selected model is verified for
structured output.

### 7.2 Responses And Harness

Harness-assisted Agent planning uses:

```text
POST /compatible-mode/v1/responses
store: false
stream: false in the first release
```

The closed Harness catalog is:

- `web_search`;
- `web_extractor`;
- `code_interpreter`;
- `web_search_image` (official Personal-plan “text-to-image search”);
- `image_search` (official Personal-plan “image-to-image search”).

Model/tool compatibility is fixed by evidence:

- `qwen3.8-max`: all five;
- `qwen3.7-plus`: all five;
- `qwen3.7-max`: Web search, extraction, and code interpreter;
- every other model: none.

Harness is opt-in per Agent request and disabled for configuration planning,
render-style planning, and any prompt that is required to be reproducible.
The request sets a bounded provider-tool count. Response parsing records a
sanitized trace containing tool type, status, and bounded citations/result
identities, never raw code-interpreter files, credentials, cookies, or
provider-private payloads.

Provider-managed Harness calls are read/compute-only evidence acquisition.
They do not become onePix executable Tools, cannot call `pipeline.execute`, and
cannot mutate local or remote state. Their output is untrusted model input and
the resulting plan still passes the normal onePix plan validator, Skill/Tool
allowlist, budgets, approval gates, and exact capability digest.

## 8. Image Generation And Editing

Image execution uses the official synchronous route:

```text
POST /api/v1/services/aigc/multimodal-generation/generation
```

The Token Plan image adapter reuses the existing DashScope media kernel for
deadlines, task-owned references, bounded JSON, URL policy, download,
materialization, media probing, and artifact commit. It adds Token Plan-specific
model bindings and the fixed Token Plan host.

The adapter supports prompt-only generation and reference-image editing for all
three catalog models. Model-specific parameter validators whitelist size,
prompt extension, watermark, and the reviewed count of reference images.
onePix continues returning one committed artifact even where the upstream model
can generate an image set.

Only reviewed Alibaba-managed result origins are downloadable. Redirects are
revalidated at every hop, private/link-local addresses are rejected, content
length and decoded pixels are bounded, and the remote URL never reaches
Renderer state.

## 9. Video Generation

Video execution uses:

```text
POST /api/v1/services/aigc/video-generation/video-synthesis
X-DashScope-Async: enable
GET  /api/v1/tasks/{task_id}
```

The existing asynchronous direct-media lifecycle is reused: submit once,
persist the opaque upstream task binding before polling, poll with bounded
backoff, recover after restart, attempt guarded cancellation when supported,
download through the media transport, probe, and atomically commit the video.

Bindings are exact:

- `happyhorse-1.1-t2v`: no media input;
- `happyhorse-1.1-i2v`: one `first_frame` image;
- `happyhorse-1.1-r2v`: reviewed reference image/video roles only.

Resolution, ratio, and duration use model-specific closed validators. No model
fallback occurs when Alibaba rejects a requested combination.

## 10. Speech Synthesis

Speech synthesis uses the official synchronous binary route:

```text
POST /api/v1/services/audio/tts/SpeechSynthesizer
```

The request body contains only the selected model, bounded text, a catalogued
voice, format, and sample rate. The initial defaults are
`longanhuan_v3.6`, `mp3`, and `24000`, matching the reviewed official example.

The adapter extends the direct-TTS kernel with a DashScope binary response
codec. It validates status and content type before streaming bytes into the
injected Speech artifact finalizer. Audio size, duration, container, codec,
sample rate, and channels are probed before commit. Partial output is removed
on cancellation or failure.

The initial voice catalog is a dated built-in catalog. Voice refresh is added
only if a documented Token Plan voice-list endpoint is verified; it is not
guessed from ordinary DashScope endpoints.

## 11. Speech Recognition

`ProviderCapability` gains `transcription`, and model-ports gains a narrow
`AudioTranscriptionPort`:

```ts
interface AudioTranscriptionRequest {
  readonly task_id: TaskId;
  readonly correlation_id: CorrelationId;
  readonly selection: CapabilitySelection;
  readonly audio: ResourceRef;
  readonly language_hints: readonly string[];
  readonly prompt?: string;
}

interface AudioTranscriptionResult {
  readonly adapter: AdapterIdentity;
  readonly transcript: string;
  readonly diagnostics: readonly GenerationDiagnostic[];
  readonly usage?: TextTokenUsage;
}
```

The Token Plan ASR adapter calls the fixed multimodal-generation route with one
task-owned audio item for `qwen-audio-3.0-asr-flash`. Utility reads and probes
the audio, enforces the documented synchronous input bounds, and sends bounded
Base64 without exposing filesystem paths. Output is strict, bounded text.

ASR becomes a deterministic Pipeline stage and an Agent capability. It is not
exposed as a free-standing Renderer network call.

## 12. Real-Time Speech Conversation

`ProviderCapability` gains `realtime-speech`. A separate
`RealtimeSpeechSessionPort` owns a bounded bidirectional session; it is not
forced into the request/response TTS or ASR ports.

Utility owns WebSocket creation, credential placement, event parsing, audio
frame budgets, VAD/manual mode, interruption, cancellation, and teardown.
Renderer receives only typed session events and task-owned audio chunks through
closed IPC. Renderer never receives the `sk-sp-` key or a reusable upstream
URL.

The protocol candidate is:

```text
wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime
  ?model=qwen-audio-3.0-realtime-plus
Authorization: Bearer <credential lease>
```

The host is the official fixed Token Plan authority and the path/event protocol
comes from the official Qwen Audio Realtime API. Because the current Token Plan
documentation does not print this combined WSS URL verbatim, production
activation is gated on a recorded real handshake fixture from the user's plan.
Until that evidence passes, the model remains catalogued but connection status
is `protocol-verification-required` and session creation fails closed.

A `realtime-conversation` Pipeline owns session admission and writes a compact
JSON transcript/event summary. Raw microphone frames are not journaled. Direct,
Batch, resumed non-interactive, and background invocations are rejected by the
Agent-interactive admission claim.

## 13. Connection Tests And Errors

Profile creation remains local and performs no network I/O. Enabling requires a
credential and explicit Personal-plan disclosure acceptance.

Connection tests are capability-aware:

- Chat: bounded model request or documented model-list probe;
- Responses: local binding validation, then an optional minimal no-tool probe;
- Image/ASR: local protocol validation unless Alibaba publishes a no-charge
  probe;
- Video: local protocol validation; it never submits billable media;
- TTS: local protocol validation; it never synthesizes billable audio;
- Realtime: WebSocket handshake followed by immediate close, only after user
  confirmation because it may consume plan resources.

Provider failures map to existing sanitized codes plus narrowly added codes:

- `PLAN_SCOPE_FORBIDDEN`;
- `PLAN_CREDITS_EXHAUSTED` when the upstream response proves that condition;
- `PROTOCOL_VERIFICATION_REQUIRED`;
- `REALTIME_SESSION_CLOSED`.

Raw upstream bodies, request URLs with query data, signed result URLs, prompts,
transcripts, audio frames, and credentials never cross Utility error surfaces.

## 14. Alibaba Qwen Creation Failure

The reproduced command was:

```ts
{
  alias: "Alibaba Qwen",
  config: { base_path: "/compatible-mode/v1" },
  endpoint: { origin: "https://dashscope.aliyuncs.com" },
  model_ids: ["deepseek-v4-pro-0813"],
  template_id: "alibaba-qwen",
}
```

Renderer, template reconstruction, and Utility composition all accept these
values individually. The actual failure occurred earlier: both the IPC request
schema and Main mutation schema validated `config` with the generic
`strictJsonRecordSchema`. That schema deliberately rejects path-like strings to
prevent Renderer metadata from leaking local paths, so it rejected the valid
API path `/compatible-mode/v1`.

The fix is to use the existing `providerProfileConfigSchema` at both boundaries.
That schema snapshots plain JSON, handles `base_path` only through the strict
canonical `providerBasePathSchema`, and applies the generic safety policy to all
other fields. It does not weaken arbitrary string/path protections.

Permanent regression coverage spans:

- the exact IPC request;
- Main profile creation with the exact screenshot values;
- Utility preparation of the resulting dormant profile;
- existing hostile config and unknown-key rejection suites.

## 15. Security And Privacy

The following invariants are release blockers:

1. The Token Plan credential is stored only in the encrypted credential store
   and leased inside Utility.
2. Only the exact Token Plan HTTPS/WSS host and reviewed operation paths are
   reachable by this adapter.
3. All redirects and result URLs are independently validated; provider trust
   does not imply trust in an arbitrary returned URL.
4. Task-owned resources, never local paths or arbitrary URLs, are accepted by
   model ports.
5. Personal Token Plan execution requires a Main-issued Agent-interactive
   scope claim and an Agent-scoped Registry lease.
6. Direct, Batch, schedule, background, and custom-backend paths fail before
   acquiring the credential.
7. Harness outputs are untrusted evidence and cannot create executable
   authority.
8. Responses requests use `store: false` and do not use provider-side
   conversation IDs.
9. The UI discloses the Personal-plan data-use terms before activation and
   stores only an acceptance timestamp/version, not the document contents.
10. Logs and diagnostics contain opaque task/profile/model identities and
    sanitized status codes, never prompts, media, transcripts, URLs, or keys.

## 16. Test Strategy

Implementation is test-first by vertical slice.

### 16.1 Contract And Template Tests

- exact model catalog snapshot and capability/modalities;
- fixed endpoint, scope, credential, and non-editable authority;
- V4-to-V5 migration and exact default separation;
- Renderer-safe template projection and Agent-only badge;
- `sk-sp-` credential-kind routing without secret exposure.

### 16.2 Adapter Conformance

Each protocol gets fixture-backed happy paths and failures for:

- exact request method, target, headers, and body;
- duplicate-key and oversized JSON rejection;
- non-2xx mapping, timeouts, cancellation, and retry semantics;
- credential placement and redirect rejection;
- task-owned resource validation;
- output-host policy and bounded materialization;
- no construction-time network I/O.

### 16.3 Scope And Recovery

- Token Plan absent from Direct and Batch catalogs;
- Token Plan resolution rejected by Direct leases;
- Agent planning and Agent-originated pipeline tasks resolve it exactly;
- Renderer cannot forge an Agent scope claim;
- persisted Agent tasks retain scope across restart;
- ordinary DashScope remains usable in Direct and Batch;
- no fallback between the two credentials or endpoints.

### 16.4 End-To-End Evidence

Offline fixtures are mandatory for CI. Optional genuine-provider tests, run
only with a user-supplied credential, verify one minimal operation per protocol
family and record only sanitized evidence. Media tests commit outputs under a
temporary task workspace and delete them after verification.

The Realtime model cannot leave `protocol-verification-required` until a real
Token Plan WebSocket handshake succeeds against the exact inferred URL.

## 17. Delivery Order

1. Land the Alibaba Qwen regression fix.
2. Add invocation scopes and Provider snapshot V5 with Direct/Agent defaults.
3. Add the Token Plan template, catalog evidence, and Utility registration.
4. Add Text and Vision Chat adapters.
5. Add Image and Video through the direct-media kernel.
6. Add TTS through the direct-speech kernel.
7. Add synchronous ASR and its deterministic Pipeline stage.
8. Add Responses/Harness with sanitized tool traces and budgets.
9. Add Realtime speech contracts, Utility session host, typed IPC, and
   `realtime-conversation` Pipeline.
10. Complete settings/Agent UI, disclosure, localization, E2E, recovery, and
    full release gates.

Each step must leave the workspace tests and strict TypeScript checks green.
No later capability is used to justify weakening an earlier boundary.

## 18. Rejected Alternatives

### 18.1 Add Token Plan URLs To Existing Alibaba Qwen And DashScope Templates

Rejected because the credentials are not interchangeable, the Personal-plan
scope differs, and one profile could otherwise send an ordinary key to the plan
host or expose a plan key to Direct/Batch execution.

### 18.2 Implement Official Skill/Curl Examples Verbatim

Rejected because the Agent would gain shell/network/path authority, secrets
would be sourced from an environment variable outside the credential lease,
and media would bypass task persistence, recovery, tracing, probing, and
artifact commit.

### 18.3 Treat Every Capability As OpenAI Chat

Rejected because Harness requires Responses, media generation uses dedicated
DashScope routes, video is asynchronous, TTS returns binary audio, and Realtime
speech is a WebSocket session.

### 18.4 Reuse The Direct Default As The Agent Planning Default

Rejected because it would either make Token Plan visible to Direct/Batch or
prevent the user from retaining a normal provider for those modes.

### 18.5 Infer Undocumented Models Or Protocols At Runtime

Rejected because a model-list result cannot prove parameter, response, recovery,
or output-host semantics. Unknown models remain unavailable until evidence and
fixtures are reviewed.

