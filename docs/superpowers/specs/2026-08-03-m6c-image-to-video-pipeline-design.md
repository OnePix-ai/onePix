# M6C Image-to-Video Pipeline Design

**Status:** Approved under the standing recommendation authorization
**Stage:** M6C of the Electron/TypeScript migration program
**Pipeline identity:** `image-to-video@1.0.0`

## Goal

Port the legacy source implementation Image-to-Video flow into the pure JS/TS desktop runtime while
preserving its defining compatibility behavior: the user may import multiple
images, but only the first image is sent to generation. The port must require a
non-empty motion prompt, expose only capabilities that are proven to implement
first-frame Image-to-Video, normalize direct-provider and workflow-provider
execution behind one deterministic pipeline, and retain cancellation and
crash-safe recovery.

M6C also adds a narrow usable desktop route. It follows the existing Codex-like
onePix workbench: compact controls, a restrained hierarchy, a short continuous
flow, and no nested windows or modal wizard. Timeline editing, multi-image
motion composition, and advanced generation parameters remain later work.

## Chosen Architecture

Implement an independent `image-to-video@1.0.0` definition in
`@onepix/pipelines`. The definition composes capability-catalog, video,
workflow, resource, media, workspace, and persistence ports from the immutable
provider snapshot captured at task start.

The renderer never chooses a generic video model and hopes that it accepts an
image. A renderer-safe I2V catalog is derived in the Utility process from exact
registered bindings:

- a direct model is eligible only when it is enabled, verified, video-capable,
  has an exact direct-media protocol binding containing `first_frame`, and has
  none of the reference-video roles that identify the separate R2V operation;
  optional `last_frame`, `first_clip`, or `driving_audio` support does not
  disqualify an otherwise valid I2V model
- a workflow is eligible only when its immutable descriptor is ready,
  video-capable, uses the canonical `i2v-` workflow namespace, has one canonical
  image resource input and one canonical prompt parameter input, and declares
  exactly one video output

This is fail-closed. A future provider with ambiguous metadata remains hidden
until its binding is explicit. The same eligibility check is repeated at task
start against the pinned snapshot, so a stale or forged renderer selection
cannot bypass it.

Rejected alternatives:

- Folding I2V into `asset-based@1.0.0` would mix scene planning and asset
  inventories with a single first-frame operation and different recovery
  semantics.
- Calling a provider directly from the form would lose immutable snapshots,
  checkpoints, external-task ownership, and future Agent tool composition.
- Filtering only on model modalities or the coarse `video` capability would
  incorrectly include R2V, text-to-video, and video-edit models.

## Input Contract

`imageToVideoDraftInputSchema` accepts UI-friendly defaults and
`imageToVideoInputSchema` is the strict normalized runtime contract. Unknown
keys fail. Public parsed values are deeply frozen.

Every normalized input contains:

- `schema_version: 1`
- an ordered array of one to sixteen distinct, task-owned image `ResourceRef`
  values
- a non-empty motion prompt with outer whitespace removed and a 20,000
  character maximum
- one required I2V capability selection identifying either a direct model or
  one immutable workflow
- bounded provider-neutral parameters as strict JSON, defaulting to an empty
  object
- nominal request dimensions of 1280 by 720, supplied by normalization and not
  exposed in the narrow M6C form

Every resource is resolved far enough to prove that it is an allowed image;
the compatibility rule never permits another media kind to hide after index
zero. The first array item is the only generation input. Later items remain
valid task-owned imports so the ordered request can be replayed and audited,
but they never enter a provider request, a workflow resource list, or an upload
call. The normalized input records no absolute path, raw bytes, credential,
remote URL, workflow graph, or external task reference.

Nominal dimensions satisfy the provider-neutral video port and are not a claim
about final media dimensions. The final artifact's probed dimensions are
authoritative. Future advanced controls may expose dimensions under a new
pipeline version without changing M6C compatibility behavior.

## Pipeline Lifecycle

The definition uses the existing `PipelineRunner` with these exact versioned
steps:

1. `setup_environment` prepares the task workspace, validates image order,
   distinctness and ownership, and records the intended final artifact.
2. `resolve_capability` resolves the pinned selection through the I2V catalog
   and records the immutable direct binding or workflow descriptor identity.
3. `generate_video` sends exactly the first image and normalized prompt. A
   direct route creates one `first_frame` video-generation request. A workflow
   route submits one resource with canonical `image` and `prompt` bindings and
   persists the external task identity before collection.
4. `verify_and_publish` rebinds the exact intended `video/final.mp4` artifact,
   verifies its task, kind, digest, byte count, path, and normalized video
   probe, and rejects any extra or wrong-kind provider result.
5. `finalize` writes task metadata and returns the strict output. A metadata
   persistence failure becomes one ordered sanitized warning and does not
   discard an otherwise valid final video.

The progress contract is monotonic and stage-bound: setup 0-10, capability
10-20, generation 20-85, verification 85-95, and finalize 95-100. Checkpoint
contexts contain only strict JSON, immutable selection identity, and task-owned
references.

## Output Contract

The strict `imageToVideoOutputSchema` contains:

- `schema_version: 1`, `task_id`, and normalized prompt
- `selected_image_count`, fixed to the original ordered input count
- `ignored_image_count`, fixed to `selected_image_count - 1`
- the first input resource identity, without a display name or path
- the pinned capability selection
- the final video artifact, relative publication path, byte count, and
  normalized probe
- ordered sanitized persistence warnings

The final video is authorized for renderer playback through the same exact
task, digest, size, and final-item checks used by the existing migrated
pipelines. Output never includes ignored resource paths, provider payloads,
credentials, external task references, or remote URLs.

## Service Boundaries

`ImageToVideoServices` contains focused ports:

- `capabilities`: list and resolve exact first-frame I2V selections from the
  pinned provider registry and workflow catalog
- `generation`: direct video generation plus workflow submit, collect, and
  cancel
- `media`: exact task-resource resolution, final publication, and video probe
- `workspace`, `clock`, and `persistence`: existing deterministic boundaries

The provider registry exposes a read-only query for the exact video input roles
of a selected direct model. This query is backed by the verified protocol
binding already required by adapter registration; it does not infer behavior
from model names. The Utility I2V catalog combines that query with validated
workflow bundles. The new `provider:i2v-catalog` IPC command sends only display
names, source kind, and immutable capability selections to the renderer.

The desktop implementation reuses the Standard provider task-service factory,
direct-media binding store, workflow task registration, result materializer,
artifact manifest, and media publication machinery. No provider fallback is
implicit. If the selected entry is unavailable, stale, incompatible, or
malformed, the task fails with a sanitized application error.

## Desktop Interaction

The existing task source segmented control gains one `Motion` option beside
`Script`, `Assets`, and `Avatar`. Switching sources remains disabled while a
task is active. The Image-to-Video form stays in the same unframed task band and
uses one top-to-bottom path:

1. choose one to sixteen images with one image-only native picker
2. see the selected count and the explicit note `First image will be used`
3. enter a motion prompt
4. choose one available direct model or mapped I2V workflow
5. run the single `Create video` command

The form uses a familiar image upload icon and a normal select menu for the
capability set. It does not render an image gallery, provider setup editor,
advanced parameter panel, or second progress surface. When no eligible
capability exists, the select is disabled and the form points to the existing
Providers section with a concise unavailable state.

`resource:select-images` is a new narrow IPC command. It reuses the existing
secure import service but permits only PNG, JPEG, or WebP images, enforces the
one-to-sixteen bound before publication, returns renderer-safe display names and
task-owned refs, and imports no videos. Cancelling the native picker changes no
form state.

The form reuses `TaskActivity` for progress, cancellation, retryable
interruption, resume, warnings, and playback. Desktop and mobile layouts must
keep all four source choices, inputs, action, and activity non-overlapping and
inside the viewport. Labels may wrap but controls must keep stable dimensions.

## Agent Compatibility

`image-to-video@1.0.0` is a deterministic, independently invocable tool
boundary suitable for M9. An Agent may later select this operation, provide
task-owned images and a prompt, and submit the strict request after approval.
It cannot reorder images after validation, switch providers during execution,
add hidden resources, bypass external-task registration, or publish task state
directly.

Memory and RAG may later propose a prompt or retrieve approved source assets
before request validation. Skills may package prompting conventions and tools
may invoke this pipeline. None of those modules becomes an internal dependency
of M6C, and no opaque Agent, retrieval, or memory state enters checkpoints.
This keeps the operation usable without an Agent and makes planned runs
replayable and auditable.

## Compatibility And Intentional Differences

Preserved legacy source implementation behavior:

- one to sixteen images may be selected in a stable order
- at least one image and one non-empty prompt are required
- only index zero is sent to the generation provider
- direct and RunningHub/self-hosted workflow sources are represented behind
  one user-visible operation
- only a verified first-frame I2V capability may run

Intentional differences required by the migrated architecture:

- the UI states the first-image rule before execution instead of silently
  ignoring later images
- imported paths become task-owned refs and are never exposed to the renderer
- generic video models are rejected even when their modality list includes
  image and video
- direct and workflow calls share one output contract and one recovery path
- provider downloads and temporary absolute paths become verified artifact
  publication
- history rendering is deferred to M7 rather than mutating global UI state

These differences are recorded in characterization fixtures and reviewed as
security, determinism, or usability changes rather than accidental drift.

## Failure, Cancellation, And Recovery

Every external call receives the task signal. Intended artifact IDs, operation
tokens, capability identity, image order, request body, and publication path are
stable across resume. A completed final artifact is reused only after exact
manifest and probe validation.

Malformed prompts, duplicate or cross-task images, wrong media kinds, stale
catalog entries, unsupported input-role combinations, unavailable workflow
mappings, extra workflow outputs, invalid video probes, non-canonical paths,
and mismatched artifact identity fail closed. Provider payloads, credentials,
absolute paths, and remote URLs never reach renderer IPC, traces, checkpoints,
or task metadata.

Cancellation before external submission makes no remote cancel call.
Cancellation after a direct or workflow submission targets the exact persisted
external task when the adapter supports cancellation. If cancellation is not
supported, the local task becomes cancelled and late output remains
unpublished. If the Utility process exits, resume reloads the same snapshot and
either collects the registered external task or continues from the last exact
verified artifact without repeating accepted paid work.

## Verification

M6C is accepted only when all of the following pass locally:

- application contract/default tests plus adversarial order, duplicate,
  ownership, prompt, and unknown-key tests
- provider registry and renderer-safe catalog tests proving exact direct-role
  filtering and canonical ready-workflow filtering
- pipeline tests proving one-image success, multiple-image first-only behavior,
  direct and workflow parity, strict output, and ordered warnings
- the existing `i2v.first-image-only` legacy source implementation scenario characterized against the
  TypeScript fixture with reviewed intentional differences
- two isolated offline fixture runs with exact normalized output and trace
  identity and zero network or paid-provider calls
- cancellation and resume tests before submit, after submit, during collect,
  after publication, during probe, and during metadata persistence
- Electron E2E for first-image success, ignored second image, capability
  selection, cancellation, Utility crash recovery, playback authorization, and
  one visible window
- desktop and mobile visual checks for the compact four-source task flow
- formatting, typecheck, full Vitest, build, production scan, host package
  smoke, and the repository `pnpm check` entry

M6C uses one consolidated candidate-bound local gate after implementation. It
does not push or dispatch GitHub Actions. Three-platform trusted evidence stays
deferred to the centralized migration checkpoint after all local stages.

## Out Of Scope

- last-frame control, first-clip continuation, driving audio, or reference-video
  generation
- multi-image fusion, keyframe interpolation, scene planning, or timeline
  editing
- exposing provider-specific parameters in the narrow task form
- provider credential or workflow-mapping editors inside the task form
- history search, export management, and broad task-form polish (M7)
- Action Transfer (M6D)
- autonomous Agent planning, Memory/RAG implementation, skill installation, and
  evaluation (M9)
