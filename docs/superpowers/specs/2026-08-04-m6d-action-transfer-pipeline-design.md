# M6D Action Transfer Pipeline Design

**Status:** Approved under the standing recommendation authorization
**Stage:** M6D of the Electron/TypeScript migration program
**Pipeline identity:** `action-transfer@1.0.0`

## Goal

Port the legacy source implementation Action Transfer flow into the pure JS/TS desktop runtime while
preserving its defining compatibility behavior: one character image and one
reference video drive one generated video, the reference duration is rounded
down to a whole second and capped at 30 seconds, and only a verified exact
Action Transfer capability may run.

The port must distinguish the compatibility reference window from the duration
accepted by a selected provider. It must normalize direct-provider and mapped
workflow execution behind one deterministic pipeline, retain cancellation and
crash-safe recovery, and publish only verified task-owned media.

M6D also adds a narrow usable desktop route. It follows the existing Codex-like
onePix workbench: compact controls, restrained hierarchy, one short continuous
flow, and no nested window or modal wizard. Rich history, export management,
provider editors, and advanced generation controls remain M7 work.

## Chosen Architecture

Implement an independent `action-transfer@1.0.0` definition in
`@onepix/pipelines`. The definition composes resource verification, media probe,
capability-catalog, video-generation, workflow, workspace, clock, and persistence
ports from the immutable provider snapshot captured at task start.

The renderer never chooses a generic video model and assumes that image and
video modalities imply Action Transfer. A renderer-safe catalog is derived in
the Utility process from exact registered bindings:

- a direct model is eligible only when it is enabled, verified, video-capable,
  has one exact input-role set containing only `first_clip` and
  `reference_image`, and exposes a provable positive whole-second duration
  policy
- a workflow is eligible only when its immutable descriptor is ready,
  video-capable, uses the canonical `af-` namespace, has exactly one required
  video resource bound as `video`, one required image resource bound as
  `image`, required `prompt` and `second` parameters, and exactly one video
  output

This is fail-closed. `af-scail` is currently compiled from a RunningHub source
that identifies a remote workflow but does not contain trusted node mappings.
M6D corrects its coarse capability from `image` to `video`, but it remains
`mapping-required` and hidden from task selection until verified metadata
produces the canonical mapping above. The same eligibility check is repeated at
task start against the pinned snapshot, so a stale or forged renderer selection
cannot bypass it.

Rejected alternatives:

- Extending `image-to-video@1.0.0` would mix first-frame generation with a
  two-resource video-edit operation, incompatible duration semantics, and a
  different provider role contract.
- Calling a video adapter directly from the form would lose immutable snapshots,
  checkpoints, external-task ownership, and future Agent tool composition.
- Building a generic multimodal workflow DSL before M6D would broaden the
  migration surface before the concrete advanced pipelines have established a
  stable shared abstraction.

## Input Contract

`actionTransferDraftInputSchema` accepts UI-friendly defaults and
`actionTransferInputSchema` is the strict normalized runtime contract. Unknown
keys fail and public parsed values are deeply frozen.

Every normalized input contains:

- `schema_version: 1`
- exactly one task-owned character-image `ResourceRef`
- exactly one distinct task-owned reference-video `ResourceRef`
- a non-empty action prompt with outer whitespace removed and a 20,000
  character maximum
- one required Action Transfer capability selection identifying either a direct
  model or one immutable workflow
- bounded provider-neutral parameters as strict JSON, defaulting to an empty
  object
- nominal request dimensions of 1280 by 720, supplied by normalization and not
  exposed in the narrow M6D form

The reserved parameter names `duration`, `second`, `prompt`, `operation`,
`first_clip`, `reference_image`, `video`, and `image` are rejected in caller
parameters. The pipeline owns those values, so Renderer code, a future Agent,
or a stale replay cannot override derived duration or resource roles.

The normalized input records no absolute path, raw bytes, credential, remote
URL, workflow graph, probe result, or external task reference. Nominal
dimensions satisfy the provider-neutral video port and are not a claim about
final media dimensions. The final artifact probe is authoritative.

## Duration Semantics

The setup step probes the imported reference video and derives:

```text
reference_window_seconds = min(floor(probe.format.duration), 30)
```

The value must be a positive safe integer. A missing video stream, non-finite or
non-positive duration, or a duration that floors to zero fails before provider
resolution or submission. M6D passes the original task-owned video resource to
the provider and supplies the bounded window as a parameter, matching the
legacy source implementation behavior rather than silently creating an undocumented local clip.

Direct capabilities derive `provider_duration_seconds` from the immutable model
parameter schema:

- for an enum, only positive safe-integer values participate; the nearest value
  is selected, with the lower value winning a tie
- for an integer range, the reference window is clamped to the declared minimum
  and maximum
- a missing, malformed, non-integer, empty, or otherwise ambiguous duration
  policy makes the direct model ineligible

The DashScope `wan2.7-videoedit` schema therefore maps values below two to two,
keeps values from two through ten, and maps larger values to ten. Its `0` auto
sentinel is never selected because the compatibility flow supplies a measured
duration.

Canonical workflows receive `second: reference_window_seconds`, preserving the
one-to-thirty-second legacy contract. Both duration values are checkpointed and
returned in the strict output so replay, support, and future Agent evaluation can
distinguish source compatibility behavior from provider constraints.

## Pipeline Lifecycle

The definition uses the existing `PipelineRunner` with these exact versioned
steps:

1. `setup_environment` prepares the task workspace, verifies image and video
   ownership, identity, bytes, and media kinds, probes the video, derives the
   reference window, and records the intended final artifact.
2. `resolve_capability` resolves the pinned exact Action Transfer selection and
   records its source plus the deterministic provider request duration.
3. `generate_video` submits one character image, one reference video, the
   normalized prompt, and the owned duration. A direct route uses
   `first_clip` and `reference_image`. A workflow route binds `video`, `image`,
   `prompt`, and `second`. External task identity is persisted before
   collection.
4. `verify_and_publish` rebinds the exact intended `video/final.mp4` artifact,
   verifies its task, kind, digest, byte count, path, and normalized video probe,
   and rejects any extra or wrong-kind result.
5. `finalize` writes task metadata and returns the strict output. A metadata
   persistence failure becomes one ordered sanitized warning and does not
   discard an otherwise valid final video.

The progress contract is monotonic and stage-bound: setup 0-10, capability
10-20, generation 20-85, verification 85-95, and finalize 95-100. Checkpoint
contexts contain only strict JSON, immutable selection identity, task-owned
references, derived durations, and verified artifact identities.

## Output Contract

The strict `actionTransferOutputSchema` contains:

- `schema_version: 1`, `task_id`, and normalized prompt
- the character-image and reference-video resource identities
- `reference_window_seconds`, constrained to one through thirty
- positive `provider_duration_seconds` selected by the pinned capability
- the pinned capability selection and resolved direct or workflow source
- the final video artifact, relative publication path, byte count, and
  normalized probe
- ordered sanitized persistence warnings
- the exact `action-transfer@1.0.0` identity

The final video is authorized for Renderer playback through the same exact task,
digest, size, and final-item checks used by the other migrated pipelines. Output
never includes source display names, local paths, provider payloads,
credentials, external task references, or remote URLs.

## Service Boundaries

`ActionTransferServices` contains focused ports:

- `media`: verify the exact image and video resources, probe the reference
  video, derive the bounded window, and publish the verified final video
- `capabilities`: list and resolve exact Action Transfer selections from the
  pinned provider registry and ready workflow catalog, including deterministic
  duration normalization
- `generation`: direct video generation plus workflow submit, collect, and
  cancel
- `workspace`, `clock`, and `persistence`: existing deterministic boundaries

The Utility Action Transfer catalog combines the exact direct-media role query,
the selected model's immutable parameter schema, and validated workflow bundles.
The new `provider:action-transfer-catalog` IPC command sends only display names,
source kind, and immutable capability selections to the Renderer.

The desktop implementation reuses the Standard provider task-service factory,
direct-media binding store, workflow task registration, result materializer,
artifact manifest, secure resource import, media probe, and publication
machinery. No provider fallback is implicit. An unavailable, stale,
incompatible, or malformed selection fails with a sanitized application error.

## Desktop Interaction

The existing task source segmented control gains a fifth `Transfer` option
beside `Script`, `Assets`, `Avatar`, and `Motion`. Switching sources remains
disabled while a task is active. The form stays in the same unframed task band
and uses one top-to-bottom path:

1. choose one character image with the existing image-only native picker
2. choose one reference video by extending the existing secure single-resource
   native picker with a video kind
3. enter the action prompt
4. choose one exact Action Transfer model or mapped workflow
5. run the single `Create video` command

Selection summaries say only `Selected` and never expose a local filename or
path. A concise static note states that whole reference seconds are used, up to
30 seconds; the authoritative duration remains Utility-derived after probing.
The form does not render a media gallery, provider setup editor, advanced
parameter panel, nested card, dialog stack, or second progress surface.

The form reuses `TaskActivity` for progress, cancellation, retryable
interruption, resume, warnings, and playback. Desktop source choices keep text
and icons. At narrow mobile widths the five source buttons keep stable equal
dimensions and become accessible icon buttons with labels and tooltips, avoiding
wrapped text or overlap. The form itself collapses from two columns to one.

## Agent Compatibility

`action-transfer@1.0.0` is a deterministic, independently invocable tool
boundary suitable for M9. An Agent may later select this operation, retrieve or
request approved task-owned inputs, propose a prompt, and submit the strict
request after policy and approval checks. It cannot alter measured duration,
invent a provider role, switch providers during execution, add hidden
resources, bypass external-task registration, or publish task state directly.

Memory and RAG may later suggest prior approved assets or prompting context.
Skills may package creative conventions and tools may invoke this pipeline.
None of those modules becomes an internal dependency of M6D, and no opaque
Agent, retrieval, skill, or memory state enters checkpoints. This keeps the
operation usable without an Agent and makes planned runs replayable and
auditable.

## Compatibility And Intentional Differences

Preserved legacy source implementation behavior:

- exactly one character image and one reference video participate in generation
- a non-empty prompt is required
- reference duration is rounded down and capped at 30 seconds
- API providers receive a duration normalized to their verified model contract
- RunningHub or self-hosted workflows may participate only through an Action
  Transfer mapping
- only a verified Action Transfer capability may run

Intentional differences required by the migrated architecture:

- the native pickers enforce one image and one video instead of accepting lists
  and silently using index zero
- imported paths become task-owned refs and never reach the Renderer
- duration is derived from the Utility media probe rather than trusted from UI
  state
- generic video models and incomplete workflow sources remain hidden
- direct and workflow calls share one strict output and recovery contract
- provider downloads and temporary absolute paths become verified publication
- history rendering is deferred to M7 instead of mutating global UI state

These differences are recorded in characterization fixtures and reviewed as
security, determinism, or usability changes rather than accidental drift.

## Failure, Cancellation, And Recovery

Every external call receives the task signal. Intended artifact IDs, operation
tokens, capability identity, resource order, derived durations, request body,
and publication path are stable across resume. A completed final artifact is
reused only after exact manifest, stored-byte, and probe validation.

Malformed prompts, duplicate or cross-task resources, wrong media kinds,
invalid probes, stale catalog entries, unsupported role combinations,
ambiguous duration schemas, unavailable workflow mappings, extra workflow
outputs, non-canonical paths, and mismatched artifact identity fail closed.
Provider payloads, credentials, absolute paths, and remote URLs never reach
Renderer IPC, traces, checkpoints, or task metadata.

Cancellation before external submission makes no remote cancel call.
Cancellation after a direct or workflow submission targets the exact persisted
external task when the adapter supports cancellation. If cancellation is not
supported, the local task becomes cancelled and late output remains unpublished.
If Utility exits, resume reloads the same provider snapshot and either collects
the registered external task or continues from the last exact verified artifact
without repeating accepted paid work.

## Verification

M6D is accepted only when all of the following pass locally:

- application contract/default tests plus adversarial ownership, distinctness,
  prompt, reserved-parameter, and unknown-key tests
- provider compiler and renderer-safe catalog tests proving `af-scail` is video
  but mapping-required, exact direct-role filtering, duration-policy filtering,
  and canonical ready-workflow filtering
- pipeline tests proving duration floor and 30-second cap, provider duration
  normalization, direct and workflow parity, strict output, and ordered warnings
- the existing `action-transfer.duration-limit` legacy source implementation scenario characterized
  against the TypeScript fixture, including the exact `30.9 -> 30` result
- two isolated offline fixture runs with exact normalized output and trace
  identity and zero network or paid-provider calls
- real local media tests for image identity, video probe, invalid media,
  final-video publication, and playback authorization
- cancellation and resume tests before submit, after submit, during collect,
  after publication, during probe, and during metadata persistence
- Electron E2E for the compact form, exact selection, task start, duration
  audit, cancellation, Utility crash recovery, playback, and one visible window
- desktop and mobile visual checks for the five-source task flow
- formatting, typecheck, full Vitest, build, production scan, host package smoke,
  and the repository `pnpm check` entry

M6D uses focused local tests during implementation and one consolidated
candidate-bound local gate after all code is committed. It does not push or
dispatch GitHub Actions. Three-platform trusted evidence stays deferred to the
centralized migration checkpoint after all local migration stages.

## Out Of Scope

- multiple characters, multiple reference videos, reference editing, local
  trimming, or timeline composition
- person detection, pose quality scoring, or semantic prompt enhancement
- exposing provider-specific parameters in the narrow task form
- provider credential or workflow-mapping editors inside the task form
- complete task center, history, import/export, and broad form polish (M7)
- signing, notarization, updater, performance qualification, and release drills
  (M8)
- autonomous Agent planning, Memory/RAG implementation, skill installation, and
  Agent evaluation runtime (M9)
