# M6A Asset-Based Pipeline Design

**Status:** Approved under the standing recommendation authorization  
**Stage:** M6A of the Electron/TypeScript migration program  
**Pipeline identity:** `asset-based@1.0.0`

## Goal

Port the legacy source implementation `AssetBasedPipeline` into the pure JS/TS desktop runtime without
shipping legacy source implementation. The port must preserve the observable eight-stage lifecycle,
asset-analysis fallback rules, deterministic recovery, media output semantics,
and persistence warnings while reusing the existing OnePix runner, provider,
media, resource, template, and persistence boundaries.

M6A delivers the runtime and a narrow Electron integration seam. The complete
end-user form, history experience, and workflow-oriented desktop UX remain M7
work so this stage does not create a temporary nested-window UI.

## Chosen Architecture

Implement an independent `asset-based@1.0.0` definition in
`@onepix/pipelines`, backed by shared application and media contracts.

Rejected alternatives:

- Adding an asset mode to `standard@1.0.0` would mix incompatible input,
  checkpoint, storyboard, and provider semantics under one immutable identity.
- Building a generic pipeline DSL first would add an abstraction before the
  advanced pipelines reveal the shared behavior it needs to represent.

The independent definition keeps checkpoints honest and lets Digital Human,
I2V, and Action Transfer reuse concrete ports after M6A proves them.

## Input Contract

`assetBasedDraftInputSchema` accepts UI-friendly optional defaults and
`assetBasedInputSchema` is the normalized runtime contract. Both are strict.

The normalized input contains:

- `schema_version: 1`
- one to sixteen ordered asset entries, each containing an opaque task-owned
  `ResourceRef`, a bounded display name, and `image` or `video` kind
- optional user title, normalized intent, and target duration from 15 to 120
  seconds
- a required vision capability selection for asset analysis
- optional image-animation capability selection and bounded provider parameters
- the existing normalized speech, BGM, template, template-parameter, FPS, and
  execution concepts where their semantics are unchanged

Resources remain opaque. Renderer input never contains absolute paths, provider
secrets, file handles, or raw file bytes.

## Resource Selection

Extend the existing prepared-task resource selector to support image and video
files in addition to audio. Selection may return multiple resources for the
asset picker, but every file is independently validated and imported through
`TaskResourceStore` before it becomes visible to the renderer.

The boundary preserves the existing anti-TOCTOU policy: absolute normalized
paths only, no symlinks, stable device/inode identity, single-link regular
files, allowlisted extensions and media types, bounded selection count, and
cleanup when a prepared task is released. The main process validates that all
pipeline resource references were selected for the same prepared task before
dispatch.

## Pipeline Lifecycle

The definition uses the existing `PipelineRunner` with these exact versioned
steps:

1. `setup_environment` prepares the workspace and analyzes assets in input
   order. Image-analysis failure fails the step. Video-analysis failure records
   the characterized `Video asset (analysis failed)` description and continues.
2. `determine_title` preserves the supplied title or stores an empty title.
3. `generate_content` asks the text-planning port for strict scenes containing
   scene number, asset identity, one to five narrations, and duration.
4. `plan_visuals` validates scene ordering and resolves asset references by
   exact resource identity, then exact display name, then the first input asset.
5. `initialize_storyboard` creates one frame per scene with the pinned
   `1080x1920/asset_default.html` template and deterministic timestamps.
6. `produce_assets` synthesizes narration audio, materializes or animates the
   selected visual, renders the template, encodes a canonical segment, and
   records inventory. Animated scenes may use the previous produced tail-frame
   artifact as the next first-frame reference.
7. `post_production` concatenates canonical segments and applies optional BGM.
8. `finalize` probes the final video and attempts metadata and storyboard
   persistence. Persistence failures become ordered warnings and do not fail an
   otherwise valid video.

Every context is strict JSON, task-owned, deterministically ordered, deeply
frozen at public boundaries, and bound to the captured provider snapshot.

## Service Boundaries

`AssetBasedServices` composes focused ports instead of depending on desktop
implementations:

- `analysis`: vision analysis over task-owned `ResourceRef` inputs
- `content`: strict asset-script planning
- `assets`: speech, optional I2V, resource materialization, template rendering,
  workflow submit/collect/cancel, and tail-frame extraction
- `media`: probe, segment, concat, BGM, and narration-audio composition
- existing capability, clock, template, workspace, and persistence ports

Provider resolution occurs from the immutable snapshot captured when the task
starts. Checkpoint resume must reject a different snapshot before any external
call.

## Intentional legacy source implementation Differences

The TS port preserves behavior, not unsafe path handling:

- LLM scenes refer to opaque resource identities, with display-name correction
  only as a compatibility fallback; absolute paths never enter prompts.
- Missing files cannot be silently skipped because import completes before task
  dispatch. A missing or changed imported resource is a storage failure.
- Shell-generated FFmpeg concat lists are replaced by structured media jobs.
- Tail-frame continuity uses an owned artifact rather than a mutable task-local
  path.
- Analysis and generation provider choices are pinned registry selections,
  replacing legacy-source material-name and workflow-path strings.

These differences are recorded in characterization fixtures and are required
security properties, not parity defects.

## Failure, Cancellation, And Recovery

All provider and media calls receive the task signal. Workflow external task
references are registered before collection and cancelled on abort using the
same recovery model as Standard. Frame operation tokens, intended artifact IDs,
inventory paths, and progress totals are deterministic so a resumed checkpoint
does not duplicate completed work or reinterpret prior output.

Malformed provider output, cross-task references, reordered/duplicate scenes,
unsupported media, mismatched probes, and non-canonical segments fail closed
with sanitized application errors. No provider response body or secret reaches
renderer IPC, traces, checkpoints, or persisted history.

## Verification

M6A is accepted only when all of the following pass locally:

- application, IPC, pipeline, media, desktop-service, and adversarial unit tests
- legacy source implementation-to-TS characterization fixtures for setup, fallback, scene correction,
  storyboard, production planning, post-production, and persistence warnings
- deterministic checkpoint/resume and cancellation tests at every external
  boundary
- offline dual-run fixtures with exact normalized output and trace assertions
- visual/media verification for image and video assets
- one Electron E2E happy path and one cancellation/recovery path
- desktop build, production-boundary scan, and package smoke on the local host

Full GitHub Actions and three-platform release evidence are deferred to the
single centralized migration gate after the remaining local stages, matching
the repository's local-first execution policy.

## Out Of Scope

- complete AssetBased form and history UI (M7)
- Digital Human, dedicated I2V, and Action Transfer definitions (M6B-M6D)
- signing, notarization, updater, and release drills (M8)
- autonomous Agent planning, memory/RAG orchestration, and evaluation runtime
  (M9; existing M2 contracts remain the architectural foundation)
