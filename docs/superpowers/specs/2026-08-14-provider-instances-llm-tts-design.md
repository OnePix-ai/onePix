# Provider Instances, LLM, And TTS Expansion Design

**Date:** 2026-08-14
**Status:** Approved design, written specification pending user review
**Parent designs:**

- `docs/superpowers/specs/2026-07-28-m5-provider-adapters-design.md`
- `docs/superpowers/specs/2026-08-03-m5d-speech-runtime-integration-design.md`

## 1. Purpose

This change expands onePix provider coverage and makes a configured provider
instance a first-class execution identity.

The current settings snapshot can persist multiple profiles, but runtime
registration and task selections are keyed by `provider_id` and `model_id`.
Consequently, two profiles for the same provider cannot safely use the same
model with different credentials, endpoints, limits, or timeouts. The settings
surface also presents fixed rows instead of an add-provider flow and does not
offer an instance alias.

The required outcome is:

- repository-owned provider templates for the requested LLM and direct TTS
  coverage;
- any number of configured profiles created from the same template;
- a required, human-readable alias for every profile;
- explicit profile selection in every task that consumes the capability;
- credentials, limits, connection tests, voice catalogs, snapshots, recovery,
  and concurrency isolated by `profile_id`;
- no silent fallback or runtime re-selection after a task starts;
- no new sidecar runtime, cross-repository file dependency, or implementation
  outside the existing pnpm and strict TypeScript architecture.

The deterministic Pipeline remains the only execution authority. Provider
selection identifies a port implementation; it does not create a second task
runner or permit Renderer and Agent code to call providers directly.

## 2. Current-State Findings

The existing system has most of the persistence foundation but not complete
multi-instance semantics:

1. `SafeProviderProfile` already has a stable `profile_id`, and credentials are
   associated with a profile.
2. `CapabilitySelection` contains only `provider_id`, `model_id`, and optional
   `workflow_id`.
3. Provider registrations reject duplicate provider identities and resolve a
   model from `provider_id + model_id`.
4. Defaults also identify a provider and model without identifying a profile.
5. Utility composition builds registrations from profiles, so a second profile
   for the same provider becomes ambiguous or is rejected before safe use.
6. Settings edits fixed starter rows and has no create-profile or alias flow.
7. Task forms show provider/model or workflow labels, not configured instance
   identity.
8. The existing generic OpenAI-compatible Text adapter and Edge/workflow
   Speech paths are reusable foundations, but credential placement, endpoint
   policy, local loopback policy, and response mapping are not broad enough for
   the target catalog.

Therefore, adding more starter rows alone would not satisfy the request. The
identity and selection contract must be corrected before catalog expansion.

## 3. Chosen Architecture

The design separates provider type from provider instance:

```text
ProviderTemplate (repository-owned provider type and protocol policy)
  -> ProviderProfile (user-configured instance with profile_id and alias)
  -> immutable Provider Registry registration keyed by profile_id
  -> exact CapabilitySelection including profile_id
  -> task-owned Provider snapshot and credential reference
  -> capability adapter
  -> deterministic Pipeline
```

### 3.1 Provider Template

A `ProviderTemplate` is immutable application metadata. It defines:

- stable `template_id` and `template_version`;
- stable `provider_id`, display name, adapter identity, and capabilities;
- endpoint policy and a default endpoint or base path where applicable;
- a closed credential placement policy;
- strict non-secret configuration fields;
- built-in and refreshable model/voice catalog behavior;
- protocol bindings and output policy;
- whether a remote HTTPS origin or exact loopback origin is permitted.

Templates are not persisted as enabled profiles. Settings lists templates from
a repository-owned safe catalog and creates a profile only when the user asks.
This avoids materializing more than twenty disabled rows at startup.

The Renderer may select a `template_id` and edit fields explicitly declared by
that template. It cannot choose an adapter identity, arbitrary credential
header, raw route, output host policy, or protocol binding.

### 3.2 Provider Profile

A `ProviderProfile` is one configured instance. Snapshot schema version 4 adds:

```ts
interface SafeProviderProfileV4 {
  readonly profile_id: string;
  readonly template_id: string;
  readonly template_version: number;
  readonly provider_id: string;
  readonly display_name: string;
  readonly alias: string;
  readonly adapter: AdapterIdentity;
  readonly enabled: boolean;
  readonly endpoint: ProviderEndpoint;
  readonly credential_kind: ProviderCredentialKind;
  readonly credential_ref?: CredentialRef;
  readonly models: readonly ModelDescriptor[];
  readonly limits: ProviderExecutionLimits;
  readonly result_origins: readonly string[];
  readonly config: StrictJsonRecord;
}
```

`display_name` remains the provider-type label derived from the template.
`alias` is the user-editable instance label. Existing code must not overload
one field for both meanings.

Profile invariants are:

- `profile_id` is globally unique and immutable;
- `template_id`, `provider_id`, adapter identity, and credential placement must
  agree with the selected template;
- alias length is 1 through 64 Unicode scalar values after trimming;
- aliases reject control characters and line breaks;
- aliases are unique within one `provider_id` after NFKC normalization,
  trimming, internal whitespace collapse, and locale-independent lowercase;
- the same alias may be used by different provider types;
- an empty alias generated during migration becomes
  `<provider display name> <ordinal>`;
- enabling a profile requires a valid endpoint, at least one verified model,
  and its required credential reference.

Default aliases use the lowest unused positive ordinal, such as `OpenAI 1`,
`OpenAI 2`, and `OpenAI 3`. Allocation is deterministic and performed in Main,
not Renderer code.

### 3.3 Exact Capability Selection

`CapabilitySelection` advances to a new version and requires `profile_id`:

```ts
interface CapabilitySelectionV2 {
  readonly profile_id: string;
  readonly provider_id: string;
  readonly model_id: string;
  readonly workflow_id?: string;
}
```

The apparently redundant `provider_id` is retained as an invariant and audit
field. Resolution first looks up the exact `profile_id`, then verifies the
provider, model, capability, model version, adapter identity, and optional
workflow binding. A mismatch fails closed; the Registry does not search for a
different profile that happens to match the provider and model.

Registry keys become:

- model capability: `profile_id + model_id`;
- workflow capability: `profile_id + model_id + workflow_id`;
- connection test, model catalog, voice catalog, limits, and concurrency:
  `profile_id` plus their subordinate identity.

Provider adapter factories remain reusable by adapter identity. Runtime
registrations become profile instances keyed by `profile_id`, so duplicate
`provider_id` values are valid while duplicate `profile_id` values remain an
error.

### 3.4 Defaults

Every capability default stores an exact `CapabilitySelectionV2`. Defaults are
used only to preselect a task form. Saving or enabling a profile does not
silently replace a default. The user may choose “Set as default” in the same
validated transaction.

A submitted task always records an explicit selection even when the user kept
the preselected default. Runtime code never consults a newer default while
executing or resuming that task.

## 4. LLM Provider Catalog

The existing generic OpenAI-compatible profile remains available as the
`Custom OpenAI-compatible` template. The catalog adds the following named LLM
templates. Templates may share an adapter family, but keep distinct
`provider_id`, display metadata, endpoint policy, credentials, and protocol
fixtures.

| Template | Stable provider ID | Protocol family | Endpoint and credential policy |
| --- | --- | --- | --- |
| OpenAI | `openai` | OpenAI Chat Completions | Reviewed HTTPS base; bearer secret |
| Moonshot AI | `moonshot` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| Gemini | `google-gemini` | Gemini OpenAI-compatible chat | Reviewed HTTPS base; API key in template-pinned placement |
| DeepSeek | `deepseek` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| Qwen | `alibaba-qwen` | OpenAI-compatible chat | Reviewed regional HTTPS bases; bearer secret |
| Azure OpenAI | `azure-openai` | Azure OpenAI v1 chat | User resource HTTPS origin; template-pinned API-key placement |
| Volcengine Ark | `volcengine-ark` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| xAI | `xai` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| MiniMax | `minimax` | OpenAI-compatible chat | Reviewed regional HTTPS bases; bearer secret and strict group configuration where required |
| MiMo | `xiaomi-mimo` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| Cloudflare Workers AI | `cloudflare-workers-ai` | Cloudflare OpenAI-compatible gateway | Reviewed HTTPS origin; bearer secret plus strict account/gateway identifiers |
| ModelScope | `modelscope` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| AiHubMix | `aihubmix` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| AIMLAPI | `aimlapi` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| EvoLink | `evolink` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| Ollama | `ollama` | OpenAI-compatible local chat | Exact loopback HTTP origin; no required secret |
| OneAPI | `oneapi` | OpenAI-compatible proxy | Exact HTTPS or loopback origin; optional bearer secret as declared by the profile |
| LiteLLM Proxy | `litellm-proxy` | OpenAI-compatible proxy | Exact HTTPS or loopback origin; optional bearer secret as declared by the profile |
| Groq | `groq` | OpenAI-compatible chat | Reviewed HTTPS base; bearer secret |
| Pollinations | `pollinations` | OpenAI-compatible chat | Reviewed HTTPS base; template-pinned optional authentication |

No provider name causes runtime route guessing. Each template maps its exact
version to a reviewed protocol binding. Shared OpenAI-compatible code owns only
strict common request and response semantics; template bindings own endpoint
path, credential placement, supported parameters, model catalog behavior, and
provider-specific error normalization.

The Text port remains non-streaming request/response. Streaming UI, chat
history, tool calling, and provider-specific reasoning traces are not added by
this change.

## 5. Direct TTS Provider Catalog

The direct Speech catalog contains the existing Edge path plus seven new
provider types. Existing reviewed ComfyUI and RunningHub Speech workflows stay
available as workflow-backed Speech and are not replaced by these direct
adapters.

| Template | Stable provider ID | Protocol family | Endpoint and credential policy |
| --- | --- | --- | --- |
| Edge Speech | `edge-speech` | Existing fixed-origin Read Aloud transport | Fixed endpoint; no user credential |
| Azure AI Speech | `azure-ai-speech` | REST synthesis with adapter-built SSML | Reviewed regional/resource HTTPS endpoint; subscription key in fixed header |
| SiliconFlow Speech | `siliconflow-speech` | OpenAI-compatible Speech API | Reviewed HTTPS base; bearer secret |
| Gemini TTS | `google-gemini-tts` | Gemini speech-generation REST | Reviewed HTTPS base; API key in template-pinned placement |
| MiMo TTS | `xiaomi-mimo-tts` | Audio chat-compatible response | Reviewed HTTPS base; bearer secret |
| MiniMax TTS | `minimax-tts` | T2A HTTP JSON | Reviewed regional HTTPS bases; bearer secret and strict group configuration where required |
| ElevenLabs | `elevenlabs` | Text-to-Speech convert REST | Reviewed HTTPS base; API key in fixed header |
| Chatterbox | `chatterbox-local` | OpenAI-compatible local Speech API | Exact loopback HTTP origin; no required secret |

All direct TTS adapters implement the existing provider-neutral
`SpeechSynthesisPort`. Provider-specific payloads, SSML, encoded audio, remote
voice objects, and raw diagnostics do not cross that boundary.

Adapters must:

- XML-escape text when building SSML internally;
- reject Renderer-provided raw SSML, headers, routes, file paths, and output
  URLs;
- enforce Text, response, encoded audio, decoded audio, and duration bounds;
- normalize output to the requested supported WAV or MP3 form through the
  existing Utility media finalization boundary when necessary;
- validate format, sample rate, channels, duration, and task ownership before
  publishing an artifact;
- close streams and discard staging output on cancellation or timeout;
- never expose provider payloads, credentials, text, or remote URLs in errors.

Voice cloning, voice uploads, arbitrary reference audio, and voice preview are
outside this scope.

## 6. Credential And Endpoint Policy

### 6.1 Credentials

Secret bytes remain encrypted in Main and referenced from safe snapshots by an
opaque `credential_ref`. The Renderer receives only whether a credential is
present and never receives saved secret bytes.

The credential contract gains only closed, template-pinned placements needed
by the catalog, including bearer, fixed API-key headers, and the existing
multi-field credential envelope. Renderer input cannot supply a header name.
Provider-specific non-secret identifiers such as account, gateway, group,
region, or deployment values use strict template fields and never share a
secret envelope.

Saving a replacement secret creates a new immutable `credential_ref`.
Retained task snapshots continue to reference their original credential.
Credential garbage collection may remove an old encrypted record only after no
current profile, retained Registry snapshot, active task, or recoverable task
references it.

### 6.2 Endpoints

Endpoint policy remains closed:

- remote providers use exact HTTPS origins with strict normalized base paths;
- templates may pin an origin or allow a validated provider resource origin;
- local providers use only exact `http://127.0.0.1:<port>` origins, with no
  DNS resolution, wildcard host, credentials, query, fragment, or redirect;
- arbitrary LAN hosts, custom headers, proxy injection, and Renderer-provided
  output origins are rejected;
- provider response URLs are accepted only by the existing exact-origin or
  template-owned result policy and are materialized in Utility code.

Registry construction and catalog listing perform no network I/O. Connection,
model, and voice refresh operations are explicit, bounded commands.

## 7. Model And Voice Catalogs

Models and voices are profile-scoped because two instances of the same provider
may have different regions, access, deployments, or enabled inventories.

Safe voice descriptors use a strict versioned schema:

```ts
interface VoiceDescriptor {
  readonly profile_id: string;
  readonly provider_id: string;
  readonly model_id: string;
  readonly voice_id: string;
  readonly display_name: string;
  readonly locales: readonly string[];
  readonly verified: boolean;
}
```

Built-in catalogs are deterministic and repository-owned. A dynamic refresh is
an explicit per-profile action and writes only bounded, safe descriptors to a
cache keyed by `profile_id + model_id + catalog revision`. It never updates a
different instance of the same provider. A refresh failure preserves the last
valid catalog and reports its stale state.

Templates that support a provider-issued custom voice identifier may expose a
strict single-line identifier field. They do not accept a path, URL, embedded
audio, or unbounded free-form object. Task submission validates `voice_id`
against the selected profile and model before credential acquisition.

## 8. Settings Experience

Provider Settings changes from fixed starter rows to configured profiles plus
an inline add flow.

### 8.1 Add Provider

“Add provider” opens an inline editor within the existing page:

1. choose capability filter and provider template;
2. enter a required alias, prefilled with the deterministic suggestion;
3. enter only the endpoint and non-secret fields allowed by the template;
4. enter or replace the credential through the existing secret-safe IPC;
5. choose or refresh models and voices where supported;
6. save the disabled profile, test it explicitly, then enable it;
7. optionally set an exact capability default.

The user may repeat this flow with the same template. Every resulting row has a
different `profile_id` and an alias unique within that provider type.

### 8.2 Profile Rows

Each row shows:

- alias as its primary name and provider display name as secondary metadata;
- enabled/disabled state and connection-test status;
- capabilities, selected models, and voice availability;
- endpoint summary without credentials or sensitive query data;
- credential-present state, limits, timeout, and concurrency;
- Save, Test, Enable/Disable, Set Default, and guarded Remove actions.

Alias editing is validated locally for immediate feedback and authoritatively
validated again in Main against the complete candidate snapshot. Operation
state is keyed by `profile_id`, so saving or testing one instance cannot update
another row.

Removing a profile is allowed only when it is not a default and no retained
snapshot, active task, or recoverable task references it. Otherwise the UI
offers Disable and explains the reference. Credential deletion follows the
same reference rule.

### 8.3 Typed IPC Boundary

The Renderer uses narrow commands equivalent to:

- list safe templates and profiles;
- create a profile from `template_id` plus allowed editable fields;
- update allowed fields for an exact `profile_id`;
- save or rotate an exact profile credential;
- test connection, refresh models, or refresh voices for one `profile_id`;
- enable, disable, set default, or guard-remove one `profile_id`.

Main reconstructs and validates the complete candidate. It does not trust a
Renderer-supplied adapter, protocol, credential placement, endpoint policy, or
profile identity.

## 9. Task Selection Experience

A shared `CapabilityProfileSelect` component presents only enabled, verified
profiles that satisfy the task capability. Option labels use:

```text
<alias> — <provider display name> — <model display name>
```

Workflow labels append the reviewed workflow name. Speech controls load voices
only for the selected profile and model.

The component is used wherever a task consumes a configurable capability:

- Quick Create: Text, direct Speech, and applicable workflow selections;
- Batch Create: batch-level exact selections copied into every child task;
- Digital Human: exact Speech and other consumed capability selections;
- asset creation, image-to-video, and action-transfer flows: exact selections
  for every consumed capability;
- Agent-assisted planning: safe profile alias and identity in the capability
  catalog, with the validated plan recording the exact selection.

Changing a profile in one control refreshes only dependent model, workflow, or
voice controls. A disabled or removed selection blocks submission with a
specific validation error. It never falls back to the default.

Task creation persists:

- `profile_id`, `provider_id`, and `model_id` for each used capability;
- `workflow_id` when a workflow is used;
- `voice_id` when Speech is used;
- the immutable Registry snapshot identity required for execution and
  recovery.

The Renderer does not receive provider objects, credentials, filesystem paths,
or unrestricted capability parameters.

## 10. Snapshot Activation And Task Stability

The existing two-phase configuration rule remains mandatory:

1. Main builds and validates a complete version-4 candidate snapshot.
2. Utility prepares every profile registration without network I/O.
3. Only after successful preparation does Main atomically persist and activate
   the snapshot.
4. New tasks retain the new Registry lease.
5. Existing and recoverable tasks keep their original snapshot and exact
   profile selections until their final reference is released.

Profile endpoint, model, alias, limit, timeout, enablement, and credential
changes therefore affect only newly started tasks. Alias is captured in the
task-safe audit snapshot so history remains understandable after later edits.

Per-profile concurrency is keyed by `profile_id`. Two instances of the same
provider do not share credentials, timeout state, circuit state, catalog cache,
connection-test state, or profile concurrency. A separate global process bound
continues to protect Utility resources.

## 11. Deterministic Migration And Compatibility

Provider snapshot schema version 3 migrates atomically to version 4.

### 11.1 Profile Migration

For every existing profile, migration:

1. preserves `profile_id`, provider identity, adapter, endpoint, models,
   enablement, limits, result origins, and credential reference;
2. resolves the matching repository template from the exact provider and
   adapter identity;
3. preserves the existing profile display text as the first alias candidate;
4. allocates conflicts deterministically in `profile_id` lexical order using
   the lowest available positive ordinal;
5. stores the template-derived provider display name separately;
6. validates the complete candidate and persists it once;
7. produces byte-identical canonical content and no new revision on every
   subsequent startup.

An existing profile that cannot map to a compatible template fails closed with
a safe migration error; migration does not guess an adapter or rewrite it into
a different provider.

### 11.2 Default Migration

Each legacy default is matched inside the migrated snapshot by its existing
provider, model, and optional workflow identity. Exactly one match receives the
corresponding `profile_id`. Zero matches remain invalid. More than one match is
reported as `AMBIGUOUS_LEGACY_SELECTION`; no profile is chosen by ordering.

### 11.3 Task Compatibility

Existing task JSON artifacts remain source-of-truth records and are not
rewritten in place. When an old task lacks `profile_id`, its retained provider
snapshot may resolve the legacy selection only when exactly one profile
matches. The resolved identity exists in the in-memory recovery view and new
derived audit output, not as a mutation of the original artifact.

An ambiguous old task fails with a safe actionable recovery error. New tasks
must use the new task schema and cannot omit `profile_id`.

## 12. Failure, Retry, And Fallback Semantics

Safe validation and execution errors distinguish at least:

- alias conflict;
- template/profile mismatch;
- invalid endpoint or profile configuration;
- missing or stale credential reference;
- model, workflow, or voice unavailable for the exact profile;
- ambiguous legacy selection;
- authentication or authorization failure;
- provider unavailable, rate-limited, or deadline exceeded;
- cancellation;
- invalid response or invalid/bounded audio output;
- unsafe response origin.

Errors may include `profile_id`, safe alias, provider ID, model ID, operation,
and a normalized error code. They must not include secrets, request headers,
prompt or speech text, raw provider bodies, signed URLs, SSML, local paths, or
remote task references.

There is no implicit provider failover, provider racing, model substitution,
voice substitution, or fallback to a deterministic fixture. A retry is allowed
only under the existing idempotency-aware policy and only when the adapter can
prove the request was not accepted or the provider protocol supplies a safe
idempotency mechanism. Ambiguous, potentially charge-bearing TTS submission is
reconciled or failed without blind replay.

## 13. Repository And Release Boundary

Implementation is authored against onePix ports, repository-owned fixtures,
and reviewed public provider protocols. The application and release must:

- contain no sibling-repository import, path, asset, copied runtime file, or
  subprocess invocation;
- add no `.py` source file, interpreter command, or interpreter package
  dependency;
- use no sidecar service to bridge a provider;
- keep production implementation in the existing TypeScript workspaces;
- use direct, injected HTTP/WebSocket transports rather than vendor SDK types
  in public contracts;
- preserve the Renderer, Utility, Main, deterministic Pipeline, and Agent
  dependency boundaries.

A repository-owned static boundary gate checks source, package manifests,
scripts, build inputs, and packaged application contents for cross-repository
paths, unsupported source/runtime types, sidecar commands, and unexpected
bundled files.

## 14. Delivery Sequence

The implementation is one program with three reviewable, sequential slices.
Each slice follows test-first development and must pass its focused gate before
the next slice begins.

### 14.1 Slice A — Multi-Instance Foundation

- template and profile schema version 4;
- deterministic migration and exact defaults;
- Registry and capability selection keyed by `profile_id`;
- immutable credential rotation and per-profile lifecycle isolation;
- settings add/edit/alias/test/enable/default/remove flow;
- shared task selection component and exact task snapshot propagation;
- compatibility and Electron E2E coverage.

### 14.2 Slice B — LLM Catalog And Adapters

- target LLM templates and strict profile fields;
- shared OpenAI-compatible kernel plus thin protocol bindings;
- Azure, Cloudflare, local-loopback, and other distinct auth/route policies;
- model catalog behavior and Text task selection integration;
- offline protocol fixtures and error matrices for every template.

### 14.3 Slice C — Direct TTS Catalog And Adapters

- target direct TTS templates and strict profile fields;
- credential placements, endpoint policies, and voice catalogs;
- binary, JSON, base64, and bounded encoded-audio response mappings;
- audio normalization and verification through existing Utility media ports;
- Speech task/voice selection integration;
- offline protocol fixtures, cancellation, timeout, and audio-bound coverage.

## 15. Verification Strategy

All automated provider tests use local scripted fixtures and injected virtual
time. Standard verification performs no paid or public network calls.

Required coverage includes:

- schema parsing, canonical serialization, migration idempotence, and alias
  normalization/property tests;
- two or more profiles with identical provider/model values and isolated
  resolution;
- default, legacy unique-match, and ambiguity tests;
- credential rotation/reference retention and cross-profile denial tests;
- per-profile connection test, catalog cache, limits, timeout, cancellation,
  concurrency, snapshot activation, and recovery tests;
- request snapshots and strict response/error fixtures for every LLM and TTS
  template;
- malformed JSON, unexpected fields, oversized payload, encoded-audio bounds,
  wrong media, redirect, origin, authentication, rate limit, timeout,
  cancellation, and ambiguous submission cases;
- Settings component tests for add, duplicate template, alias conflict, edit,
  test, enable, default, disable, and guarded removal;
- task-form tests proving alias labels and exact profile persistence;
- Electron E2E proving restart persistence and two tasks selecting different
  instances of one provider;
- strict typecheck, lint, unit, contract, integration, package smoke, and the
  repository/release boundary gate.

Opt-in genuine-provider smoke tests may validate reviewed protocol families
when credentials are supplied explicitly. They never replace offline fixtures
and never run as an implicit developer or CI side effect.

## 16. Acceptance Criteria

The program is complete only when all of the following are true:

1. A user can create at least two profiles from the same template with
   different aliases, credentials, endpoints, models, limits, and timeouts.
2. A case-insensitive normalized alias collision within one provider is
   rejected, while the same alias across different providers is allowed.
3. Profiles persist across desktop restart without changing `profile_id`,
   alias, default, credential reference, or canonical snapshot content.
4. Two tasks can select different instances of the same provider/model and
   retain those exact selections through execution, history, and recovery.
5. Registry resolution, credentials, concurrency, timeout, connection tests,
   model catalogs, voice catalogs, snapshots, and errors do not cross profile
   boundaries.
6. Every LLM template in Section 4 is visible in Add Provider and passes its
   offline protocol contract and error fixtures.
7. Every direct TTS template in Section 5 is visible in Add Provider, can load
   a profile-scoped voice catalog or validated voice ID, and passes bounded
   audio contract fixtures.
8. Existing provider settings, defaults, and uniquely resolvable task
   artifacts remain compatible through deterministic, idempotent migration.
9. Disabled, deleted, invalid, or ambiguous selections block submission or
   recovery instead of silently choosing another provider.
10. The Renderer never receives secrets, unrestricted transport controls,
    provider objects, or filesystem access, and Agent-assisted selection still
    executes only through the deterministic Pipeline.
11. Typecheck, unit, contract, integration, Electron E2E, package smoke, and
    release-boundary verification pass from a clean checkout.
12. The repository and packaged application contain no external runtime/file
    dependency or non-TypeScript sidecar implementation introduced by this
    program.

## 17. Explicit Non-Goals

- automatic failover, load balancing, provider racing, or cost-based routing;
- changing provider/model/voice after a task starts;
- arbitrary request headers, routes, DNS hosts, output origins, or raw payload
  editors;
- chat streaming, chat history, tool calling, or provider reasoning traces;
- voice cloning, uploaded reference voices, and paid preview orchestration;
- exposing provider SDKs or concrete adapters to domain, application,
  Pipeline, Renderer, or Agent contracts;
- rewriting historical JSON task artifacts in place;
- bypassing the deterministic Pipeline for direct provider execution.

## 18. Decision Summary

The chosen model is `ProviderTemplate -> ProviderProfile -> exact task
selection`. Encoding an alias into `provider_id` was rejected because it would
corrupt provider identity, adapter reuse, statistics, and compatibility.
Keeping provider/model selections and adding a routing layer outside the
Registry was rejected because task snapshots, credentials, concurrency, and
recovery could select different instances. Pre-creating one disabled profile
for every catalog entry was rejected because it makes settings noisy and still
does not provide a clear repeated-instance workflow.

Making `profile_id` mandatory at every selection and lifecycle boundary is the
smallest architecture that satisfies multi-instance isolation without opening
a second execution path.
