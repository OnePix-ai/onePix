# M6B Digital Human Pipeline Design

**Status:** Approved under the standing recommendation authorization
**Stage:** M6B of the Electron/TypeScript migration program
**Pipeline identity:** `digital-human@1.0.0`

## Goal

Port the legacy source implementation Digital Human flow into the pure JS/TS desktop runtime without
shipping legacy source implementation or leaving orchestration in the renderer. The port must support
custom narration and product-promotion modes, preserve supplied-script priority,
compose a presenter image when required, synthesize speech, generate a talking
video through either a verified direct provider or a workflow provider, and
retain deterministic cancellation and recovery.

M6B also provides a narrow usable desktop route. The route follows the existing
Codex-like onePix workbench: compact controls, restrained visual hierarchy, a
short continuous interaction path, and no nested windows. Full history,
multi-character editing, and advanced provider configuration remain M7 work.

## Chosen Architecture

Implement an independent `digital-human@1.0.0` definition in
`@onepix/pipelines`. The definition composes semantic content, image, speech,
video, workflow, resource, media, and persistence ports from the immutable
provider snapshot captured at task start.

The pipeline preserves user-visible intent rather than copying the legacy source implementation UI's
provider-specific branches. Both direct-provider and workflow-provider routes
therefore execute the same domain stages and produce the same normalized
context shape.

Rejected alternatives:

- Mirroring the Streamlit function would retain UI-owned networking, duplicate
  TTS blocks, temporary absolute paths, silent first-file selection, and two
  incompatible provider branches.
- Folding Digital Human into `asset-based@1.0.0` would mix different inputs,
  output inventory, checkpoints, and provider requirements under one immutable
  identity.
- Introducing an Agent-planned generic media graph now would weaken replay and
  approval guarantees before M6B-M6D establish the concrete operations that M9
  may safely expose as tools.

## Input Contract

`digitalHumanDraftInputSchema` accepts UI-friendly defaults and
`digitalHumanInputSchema` is the strict normalized runtime contract. Unknown
keys fail. Public parsed values are deeply frozen.

Every normalized input contains:

- `schema_version: 1`
- one task-owned image `ResourceRef` in the `character` role
- a discriminated `mode` value of `custom` or `product`
- normalized speech configuration using the existing speech contract
- a required talking-video capability selection and bounded provider-neutral
  parameters
- portrait output dimensions fixed to 1080 by 1920 for this version
- a bounded prompt suffix for user direction, defaulting to an empty string

`custom` mode additionally contains a non-empty narration script and has no
product resource or presenter-image selection. Normalization removes only outer
whitespace; it does not rewrite the supplied narration. The character image is
the presenter image.

`product` mode additionally contains exactly one task-owned product image, a
presenter-image capability selection, and at least one of a non-empty supplied
script or a non-empty product name. Both may be present. A supplied script
always wins after outer-whitespace normalization; the product name is used for
text generation only when the supplied script is empty.

Capability selections may identify a direct model or an immutable workflow.
Renderer input never contains absolute paths, raw bytes, provider URLs,
credentials, workflow JSON, or external task references.

## Pipeline Lifecycle

The definition uses the existing `PipelineRunner` with these exact versioned
steps:

1. `setup_environment` prepares the task workspace, validates role cardinality
   and task ownership, and records deterministic intended artifact identities.
2. `resolve_script` preserves custom or supplied product narration byte-for-byte
   after normalization. For product-name-only input it invokes the text port and
   accepts one bounded plain-text result with no diagnostics.
3. `compose_presenter` materializes the character image in custom mode. In
   product mode it combines the character and product resources through the
   selected image model or image workflow using ordered role references.
4. `synthesize_speech` creates one verified narration artifact from the resolved
   script and the pinned speech selection.
5. `generate_talking_video` combines the presenter image and narration audio
   through the selected direct reference-video model or video workflow. Workflow
   submission identity is persisted before collection so cancellation and
   recovery cannot lose ownership of an external task.
6. `finalize` verifies the final video probe, writes task metadata, and returns a
   strict output. A metadata persistence failure becomes an ordered warning and
   does not discard an otherwise valid video.

The progress contract is monotonic and stage-bound: setup 0-10, script 10-25,
presenter 25-50, speech 50-70, video 70-95, and finalize 95-100. Checkpoint
contexts contain only strict JSON and task-owned references.

## Output Contract

The strict `digitalHumanOutputSchema` contains:

- `schema_version: 1`, `task_id`, normalized `mode`, and resolved script
- the presenter image artifact and relative publication path
- the narration audio artifact, path, and normalized probe
- the final video artifact, path, size, and normalized probe
- ordered sanitized persistence warnings

All artifact identities and relative paths are deterministic. The final video
is authorized for renderer playback through the same exact task, digest, size,
and final-item checks used by Standard and AssetBased outputs.

## Service Boundaries

`DigitalHumanServices` contains focused ports:

- `content`: product narration generation only
- `assets`: character materialization, product presenter composition, speech,
  talking-video generation, and workflow submit/collect/cancel
- `media`: exact image/media resolution and final audio/video probing
- `workspace`, `clock`, and `persistence`: existing deterministic boundaries

The desktop Utility implementation reuses the Standard provider task-service
factory and media publication machinery. Direct image/video calls use strict
generation requests. Workflow calls use immutable catalog descriptors and
task-bound RunningHub or ComfyUI mappings. M6B corrects catalog capability
metadata where the legacy `digital-combination` source is a video workflow.

No provider fallback is implicit. If a pinned selection is unavailable,
incompatible with the required input roles, or returns malformed output, the
task fails with a sanitized application error. Retry behavior remains owned by
the selected adapter and `PipelineRunner`.

## Desktop Interaction

The existing task source segmented control gains one `Avatar` option beside
`Script` and `Assets`. Switching sources is disabled while a task is active.
The Digital Human form stays in the same unframed task band and uses one short
top-to-bottom path:

1. choose `Product` or `Custom` in a compact segmented control
2. select one character image
3. select one product image only in Product mode
4. enter narration, or enter a product name when narration should be generated
5. adjust the existing compact speech controls
6. run the single `Create video` command

Each role uses a single-image native picker and displays the imported file name
with a familiar image icon. The form does not silently accept multiple images.
Provider and workflow choices come from validated defaults in this narrow route;
advanced overrides remain in the existing Providers section until M7.

The form reuses `TaskActivity` for progress, cancellation, retryable interruption,
resume, warnings, and playback. It creates no modal wizard, nested card, nested
window, or secondary progress surface. Desktop and mobile layouts must keep the
source control, role rows, fields, action, and task activity non-overlapping and
within the viewport.

## Agent Compatibility

`digital-human@1.0.0` is a deterministic tool boundary suitable for M9. An Agent
may later create its strict request after approval, but it cannot choose or
rewrite internal steps, bypass resource ownership, change the provider snapshot,
or publish task state directly.

Memory and RAG may supply a product name, approved narration, or user direction
before request validation. They are not dependencies of the pipeline and do not
enter checkpoints as opaque retrieval state. This keeps Digital Human usable
with Agent features disabled and makes plans replayable.

## Intentional legacy source implementation Differences

- Each role accepts exactly one imported image instead of accepting many and
  silently using index zero.
- Text generation and presenter composition are separate semantic operations;
  the legacy RunningHub workflow that returned both text and image does not leak
  provider response shape into the pipeline contract.
- Direct and workflow video generation consume the same presenter and narration
  artifacts instead of taking different branches in the UI.
- Provider downloads and temporary absolute paths are replaced by verified
  task-owned artifact publication.
- Product mode requires explicit product input and fails closed rather than
  falling back to a character-only advertisement.

These differences are recorded in characterization fixtures and are required
for security, deterministic recovery, or coherent cross-provider behavior.

## Failure, Cancellation, And Recovery

Every external call receives the task signal. Intended artifact IDs, operation
tokens, provider selections, request order, and publication paths are stable
across resume. Completed image, speech, and video artifacts are reused only
after exact manifest and probe validation.

Malformed text, wrong artifact kinds, cross-task references, duplicate roles,
unsupported media, mismatched probes, stale provider snapshots, unregistered
workflow submissions, and non-canonical paths fail closed. Provider payloads,
credentials, absolute paths, and remote URLs never reach renderer IPC, traces,
checkpoints, or persisted metadata.

Cancellation before workflow submission makes no remote cancel call.
Cancellation after submission invokes the exact task-bound workflow cancel
operation. If the Utility process exits, resume reloads the same provider
snapshot and either collects the registered external task or continues from the
last verified artifact without duplicating paid work.

## Verification

M6B is accepted only when all of the following pass locally:

- application contract/default and adversarial resource tests
- pipeline tests for custom, supplied-script product, and product-name-only
  modes
- reviewed fixtures for the existing `digital-human.character`,
  `digital-human.product`, and `digital-human.custom` scenario identities;
  character and custom both exercise the normalized custom runtime mode while
  retaining their distinct baseline intent
- direct image plus reference-video and workflow image plus video service tests
- cancellation and resume tests at text, image, speech, submit, collect, probe,
  and persistence boundaries
- legacy source implementation-to-TS characterization with reviewed intentional differences
- two isolated offline runs with exact normalized output and trace identity and
  zero network or paid-provider calls
- Electron E2E for product success, custom success, cancellation, Utility crash
  recovery, playback authorization, and one visible window
- desktop and mobile visual checks for the single-page Codex-style interaction
- formatting, typecheck, full Vitest, build, production scan, host package smoke,
  and the repository `pnpm check` entry

M6B uses one consolidated candidate-bound local gate after implementation. It
does not push or dispatch GitHub Actions. Three-platform trusted evidence remains
deferred to the centralized migration checkpoint after all local stages.

## Out Of Scope

- multiple characters, multiple products, scene editing, or timeline editing
- voice cloning UX beyond the existing speech contract
- provider credential or workflow-mapping editors inside the task form
- history search, export management, and full Digital Human form polish (M7)
- dedicated Image-to-Video and Action Transfer definitions (M6C-M6D)
- autonomous Agent planning, Memory/RAG implementation, and evaluation (M9)
