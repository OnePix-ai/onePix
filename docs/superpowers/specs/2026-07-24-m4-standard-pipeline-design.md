# M4 Standard Pipeline Design

**Date:** 2026-07-24
**Status:** Approved
**Milestone:** M4 Standard Pipeline
**Pipeline identity:** `standard@1.0.0`
**Batch use case identity:** `batch.create@1.0.0`

## 1. Purpose

M4 delivers the first complete deterministic video-creation path in the
TypeScript application. It migrates Standard generate/fixed behavior, frame
production, post-production, persistence warnings, and generate-mode batch
creation onto the M2 PipelineRunner and M3 media/template foundation.

The result is a stable Application contract that can be called by:

- the deterministic desktop UI in M4 and M7;
- M5 provider adapters;
- M6 advanced pipelines through shared ports and steps;
- an M9 CreativePlan after policy and budget validation.

The Agent layer never receives a second execution path. It can select and
parameterize `standard@1.0.0`, but the same deterministic Application use case
always performs the work.

## 2. Current State And Entry Conditions

The repository already contains:

- the eight-stage PipelineRunner, retries, cancellation, checkpoints, events,
  traces, task coordination, and persistence primitives from M2;
- template bundles, 31 production templates, RenderWindow capture, speech
  spikes, FFmpeg planning/execution, BGM planning, resource policies, and media
  recovery from M3;
- legacy source implementation characterization fixtures and normalized Golden manifests for
  Standard generate/fixed behavior;
- a secure Electron shell with typed IPC and a provisional task workspace.

M3 is locally green on the current candidate. Its trusted macOS arm64, macOS
x64, Windows x64, and reviewed Windows visual evidence is still an independent
release gate. M4 planning and branch-local implementation may proceed against
the frozen M3 contract, but M4 cannot be accepted or merged as complete until
the M3 trusted gate is restored and passes. M4 evidence must not conceal or
replace missing M3 evidence.

## 3. Scope

### 3.1 Included

- `generate` and `fixed` Standard modes.
- Paragraph, line, and sentence splitting with characterized legacy semantics.
- User-specified or generated titles.
- Static, image, and video template categories.
- Narration, visual prompt, TTS, generated media, template composition, segment
  encoding, concatenation, BGM, final output, Storyboard, and metadata.
- RunningHub-eligible bounded frame concurrency with stable result ordering.
- Generate-mode batch creation with at most 100 items, shared configuration,
  strict serial task execution, and continue-after-failure behavior.
- Cancellation, checkpoint resume, stable error mapping, and post-output
  persistence warnings.
- Offline fixtures, legacy source implementation/TypeScript semantic comparison, real local M3 media
  integration, and a minimal Quick Create Electron E2E path.
- Versioned model capability ports needed by the Standard call path.

### 3.2 Excluded

- Real provider HTTP/WebSocket adapters and paid smoke tests, which belong to
  M5.
- AssetBased, Digital Human, Image-to-Video, and Action Transfer pipelines,
  which belong to M6.
- The complete task center, history browser, import/export, provider setup, and
  full creation navigation, which belong to M7.
- Signing, notarization, updates, performance qualification, and release
  recovery drills, which belong to M8.
- Agent planning, Memory/RAG retrieval, autonomous tool use, and approval UI,
  which belong to M9.

M4 defines the contracts those later milestones need. It does not implement
their product surfaces early.

## 4. Chosen Approach

M4 uses a contract-first vertical slice.

1. Freeze Standard and Batch schemas, service ports, progress semantics, and
   normalized comparison shape.
2. Implement the first executable path as `fixed + static + local fixture
   speech`.
3. Expand the same contracts to generate mode, image/video templates, BGM,
   RunningHub-eligible concurrency, persistence warnings, and batch.
4. Connect the stable use case to a minimal Quick Create desktop path.

This combines strong compatibility evidence with early executable feedback.

Rejected alternatives:

- A single-scenario-first implementation without frozen contracts would make
  M5, M6, and M7 repeatedly reshape the same boundary.
- A UI-first implementation would couple form state to provider and pipeline
  details before either contract is stable.

## 5. Architecture And Dependency Direction

Primary ownership:

```text
packages/pipelines/src/standard/
  schemas, normalization, splitters, progress policy,
  eight stages, definition, result construction

packages/model-ports/
  provider-neutral text, image, video, and workflow capability contracts

packages/application/src/standard/
  Standard execution use case and dependency assembly contract

packages/application/src/batch/
  generate-mode batch validation, serial coordinator, cancellation, summary

apps/desktop/
  typed IPC assembly and minimal Quick Create renderer integration
```

The dependency direction remains:

```text
domain
  <- application contracts
  <- pipelines / model-ports / media orchestration
  <- provider and Electron adapters
```

The Standard package must not import React, Electron, a provider SDK, Agent
Runtime types, credential values, or unrestricted filesystem APIs. Renderer
code and Agent code submit validated requests; neither constructs stages,
changes task status, invokes FFmpeg, or calls a provider directly.

## 6. Versioned Contracts

### 6.1 Standard Input

`StandardInputV1` is a strict discriminated union on `mode`.

Shared fields:

| Field | Rule |
|---|---|
| `schema_version` | Literal `1` |
| `mode` | `generate` or `fixed` |
| `text` | At most 100,000 Unicode code points and contains non-whitespace |
| `title` | Optional non-whitespace string, at most 200 Unicode code points |
| `template` | Versioned `TemplateBundleRef` plus validated JSON parameters |
| `speech` | Local or workflow selection, speed from 0.5 to 2, optional voice and reference-audio `ResourceRef` |
| `visual` | Capability/model/workflow selection and prompt constraints |
| `bgm` | Optional `ResourceRef`, `loop | truncate | none`, volume from 0 to 1 |
| `execution` | RunningHub concurrency integer from 1 to 8 |
| `video_fps` | Integer from 1 to 120, default 30 |
| `content_metadata` | Optional existing Domain metadata shape |

Generate-only fields:

- `n_scenes`: integer from 1 to 100, default 5;
- narration minimum/maximum word constraints;
- visual prompt minimum/maximum word constraints.

Fixed-only fields:

- `split_mode`: `paragraph | line | sentence`, default `paragraph`;
- visual prompt minimum/maximum word constraints.

Minimum values may equal maximum values but may not exceed them. Unknown keys,
raw API keys, arbitrary output paths, raw media bytes, and provider SDK objects
are rejected.

Normalization applies these defaults exactly:

- the reviewed current version of built-in
  `onepix.1080x1920.image-default`;
- local speech, voice `zh-CN-YunjianNeural`, and speed `1.2`;
- 5 scenes, narration bounds 5/20, and visual prompt bounds 30/60;
- RunningHub concurrency `1`;
- 30 FPS;
- paragraph splitting in fixed mode;
- no BGM when no music ref exists;
- BGM loop mode and volume `0.2` when a music ref exists but those values are
  omitted.

The normalized request always contains the exact template version and digest.
For comparison, a legacy source implementation call with no BGM path is normalized to no BGM
regardless of its inert legacy `bgm_mode` value.

Legacy template paths, workflow paths, and local file selections are converted
to registry-backed refs by trusted import or dialog adapters before the
PipelineRequest crosses the Application boundary.

Blank input is rejected as `INPUT_INVALID` before workspace creation. This is
an explicit safety correction to legacy source implementation's undefined zero-frame path and the
only default Standard compatibility difference allowed by this design.

### 6.2 Standard Context

`StandardContextV1` is strict JSON and contains:

- schema version and normalized request;
- Task ID and relative workspace/artifact identities;
- title, narrations, visual prompts, and template category;
- normalized Storyboard configuration and frames;
- per-frame Artifact/Resource refs and durations;
- final video ArtifactRef and media summary;
- redacted warnings;
- deterministic progress state needed for resume.

It never contains credentials, absolute paths, media bytes, functions, class
instances, AbortSignals, provider clients, or full provider responses.

### 6.3 Standard Output

`StandardOutputV1` contains:

- `schema_version: 1`;
- Task ID and `standard@1.0.0`;
- final video ArtifactRef;
- normalized Storyboard;
- duration, byte size, frame count, and media summary;
- ordered artifact inventory;
- zero or more typed warnings.

The first warning type is:

```text
PERSISTENCE_WARNING
  target: metadata | storyboard
  retryable: boolean
  message: fixed, redacted user-facing text
```

Warnings do not include a traceback, candidate file content, credentials, or
provider response bodies.

### 6.4 Capability Ports

M4 adds provider-neutral, strict request/result contracts for:

- text generation;
- image generation;
- video generation;
- workflow execution.

It reuses the existing speech, render, resource, artifact, media, and
persistence boundaries. Provider/model/workflow selection uses versioned
registry identities. M5 supplies real adapters; M4 supplies deterministic
fixtures and Application-level semantic services for narration, title, and
visual prompt planning.

Provider descriptors and capability requests may describe supported
parameters, but provider-specific request/response types cannot cross a port.

### 6.5 Step Runtime Extension

M4 adds a bounded `PipelineStepRuntime` supplied by PipelineRunner to each Step.
It exposes only:

- Task ID;
- monotonic active-stage progress emission;
- lookup of a previously registered external task reference;
- immediate registration of a redacted external task reference.

Registering an external task reference atomically persists the current
checkpoint before the call returns. The checkpoint still points to the active
stage, so a crash resumes polling rather than submitting the remote job again.
Reference keys and values are length-bounded strings and never contain
credentials.

M4 fixtures verify this lifecycle. M5 adapters implement actual remote
submission, polling, download, and cancellation.

## 7. Eight-Stage Data Flow

The order remains exactly:

1. `setup_environment`
2. `generate_content`
3. `determine_title`
4. `plan_visuals`
5. `initialize_storyboard`
6. `produce_assets`
7. `post_production`
8. `finalize`

### 7.1 setup_environment

- Validate the normalized request and resolved refs.
- Freeze a redacted configuration snapshot.
- Establish task-owned relative artifact identities.
- Prepare the isolated workspace through an Application port.

No raw path authority enters the context.

### 7.2 generate_content

Generate mode asks the narration planning service for exactly `n_scenes`
records. Extra records are truncated in order; too few records are a mapped
workflow failure.

Fixed mode preserves the characterized split behavior:

- paragraph: split on a blank line, discard whitespace-only segments, and
  preserve every accepted segment exactly, including internal single newlines
  and leading/trailing whitespace;
- line: split on `\n`, trim each line, and discard blank lines;
- sentence: collapse whitespace, then split after `。.!?！？` while retaining
  punctuation.

An unknown split mode cannot reach the Step because the input union rejects it.

### 7.3 determine_title

Use a supplied title unchanged after validation. Otherwise:

- generate mode uses the characterized automatic strategy;
- fixed mode uses the characterized LLM strategy.

The semantic planning service owns prompt construction and response cleanup.
Generated titles retain the characterized 15-Unicode-code-point limit. The
Pipeline Step owns ordering and error mapping.

### 7.4 plan_visuals

Resolve the template category from the trusted bundle:

- static: create one `null` prompt per narration and make no visual-generation
  call;
- image or video: create one ordered visual prompt per narration through the
  same characterized Standard visual-prompt strategy.

A prompt prefix is applied without mutating process-global configuration.
Prompt count must equal narration count.

### 7.5 initialize_storyboard

Create the normalized Storyboard and frames with stable zero-based indices.
Translate legacy TTS compatibility input before constructing the Storyboard
configuration. Frame timestamps come from the injected Clock.

### 7.6 produce_assets

For each frame:

1. synthesize narration audio;
2. generate image/video media unless the template is static;
3. render the template with granted resources;
4. encode the composed frame and audio as a video segment;
5. publish refs and measured duration.

Partial bytes remain in a guarded workspace until the corresponding artifact
is atomically published. Storyboard duration is the sum of measured segment
durations, never a provider estimate.

### 7.7 post_production

Concatenate segments in frame-index order and apply the selected BGM policy:

- `loop`: repeat and trim BGM to output duration;
- `truncate`: use available BGM once and stop at output duration;
- `none`: omit BGM.

Publish and probe the final video before recording it in context. Exporting to
a user-selected path is a separate trusted Application use case and is not a
Pipeline input.

### 7.8 finalize

Build the successful output only after the video is published and probed.
Persist metadata and Storyboard independently. A failure in either persistence
write appends a `PERSISTENCE_WARNING` and preserves the successful video.
Both writes are attempted. When both fail, warnings are ordered metadata first
and Storyboard second.

Terminal task state and `pipeline.completed` are emitted after result
validation. Checkpoint cleanup remains best-effort after the terminal event.

## 8. Progress Semantics

Standard owns a single progress policy for each active stage. PipelineRunner
events keep the existing stage-relative `progress` value, and Main projects
that value across the fixed eight-stage order for Renderer. Together they
guarantee:

- finite stage-relative values from 0 through 1;
- monotonic non-decreasing values within each stage, including concurrent frame
  completions;
- monotonic projected values across stage boundaries;
- a projected ceiling of 0.99 for every pre-terminal event, including
  `finalize` stage completion;
- stable causal ordering through the PipelineRunner event queue;
- no inferred completion from a frame count or provider percentage;
- `pipeline.completed` as the only 100% signal.

Concurrent frame callbacks may arrive in any order. Progress uses completed
work units, while Storyboard and output ordering always use original indices.

## 9. RunningHub-Eligible Concurrency

Frame production is concurrent only when:

- the selected speech or visual workflow is registered as RunningHub-backed;
  and
- the configured concurrent limit is greater than one.

The limit is clamped to a safe Application maximum and read from the immutable
task snapshot. Hot configuration changes affect later tasks, not an active
task.

All other combinations are serial. The scheduler:

- never exceeds the limit;
- retains original result indices;
- emits monotonic progress;
- stops admitting work after cancellation or first terminal frame failure;
- aborts unpublished sibling work where supported;
- awaits every started Promise before the stage rejects.

This prevents background work and unhandled rejection leakage.

## 10. Batch Creation

`BatchCreateInputV1` contains:

- `schema_version: 1`;
- 1 to 100 non-blank topics in input order;
- one immutable Standard generate configuration;
- an optional non-blank title prefix.

The Batch use case is an Application coordinator, not a ninth Pipeline stage.
Each item receives a distinct Task ID, event stream, checkpoint, artifact
directory, and Standard run.

Execution is strictly serial:

1. build the item request from topic plus shared configuration;
2. set title to `prefix - topic` when a prefix exists, otherwise to topic;
3. run one Standard task to a terminal state;
4. record a redacted item result;
5. continue after item failure.

`BatchCreateOutputV1` returns an item for every input index, in input order,
with one of:

- `succeeded`;
- `failed`;
- `cancelled`;
- `not_started`.

It also returns total, success, failure, cancelled, and not-started counts.
Legacy separate result/error lists are produced only by a compatibility
adapter.

Cancelling a batch cancels the active child, starts no later children, and
marks remaining items `not_started`. User cancellation is not expanded into
multiple failures. Batch completion is reported only after the ordered summary
is atomically persisted. If summary persistence fails, the Batch use case
returns `STORAGE_FAILED`; completed child videos and their terminal states
remain valid and discoverable.

## 11. Errors, Retry, Cancellation, And Resume

- Input/schema failures map to `INPUT_INVALID`.
- Missing capability/configuration maps to `CONFIG_MISSING`.
- Provider, workflow, template, render, media, storage, cancellation, and
  interruption failures use the existing stable error taxonomy.
- Step retries remain exclusively controlled by PipelineRunner retry policy.
- Business Steps do not add hidden retry loops.
- Cancellation reaches local media processes, active capability calls, and
  the bounded scheduler through AbortSignal.
- M5 may call a supported remote cancel endpoint; unsupported remote jobs stop
  polling/downloading and surface a possible-cost diagnostic.
- A successful Step resumes from its checkpoint.
- An active async provider call resumes from its immediately persisted external
  task reference.
- A non-idempotent request is never silently submitted twice.

Error details exposed to Renderer, logs, traces, Batch output, or future Agent
context are bounded and redacted.

## 12. Minimal Quick Create UI

M4 replaces the provisional task start path with one usable Quick Create flow.
The main document presents, in order:

1. generate/fixed segmented mode control;
2. text editor and conditional scene-count or split-mode control;
3. template, speech, visual, and BGM primary controls;
4. one clear start command;
5. in-place task stage/progress and cancel/resume controls;
6. final video and warning output in the same workflow.

Advanced values use a single same-page disclosure. M4 does not add nested
modals, nested cards, a multi-column form maze, or additional BrowserWindows.
The native OS dialog remains the only file-selection dialog.

The surface follows the existing Codex-style direction:

- quiet neutral workbench styling rather than a marketing page;
- short, continuous top-to-bottom operation flow;
- compact headings and stable control dimensions;
- familiar Lucide icons and tooltips for icon-only controls;
- status and errors shown beside the work they affect;
- no overlap, horizontal overflow, or hidden primary action at desktop and
  390px compact widths.

M7 owns the full visual and navigation design for Quick Create, Batch,
advanced pipelines, task center, history, templates, and settings. That work
gets a separate visual comparison and approval cycle.

## 13. Verification Strategy

### 13.1 Unit

Cover:

- strict input/context/output schemas and bounds;
- all three splitter semantics and blank input;
- title and prompt policies;
- static media skip;
- prompt/frame count invariants;
- stage context transitions;
- bounded scheduling, stable ordering, and cancellation;
- monotonic progress and the pre-terminal 0.99 ceiling;
- all Batch limits, item outcomes, and continue-after-failure behavior;
- persistence warning construction and redaction;
- external task reference persistence and resume.

### 13.2 Contract

Cover:

- Text/Image/Video/Workflow capability requests and results;
- Standard and Batch schema versions;
- Pipeline registry identity and eight exact stages;
- IPC request, response, event, and warning validation;
- Task/Artifact/Resource ownership boundaries;
- fixtures containing no credentials, absolute machine paths, or external I/O.

### 13.3 Integration

Use real local M3 rendering and FFmpeg with deterministic fixture capability
ports. Cover:

- static, image, and video templates;
- portrait, landscape, and square canvases;
- local fixture speech and reference audio;
- single and multiple segments;
- all BGM modes;
- serial and simulated RunningHub concurrency;
- final probe, Artifact inventory, metadata, and Storyboard.

### 13.4 legacy source implementation/TypeScript Double-Run

Compare:

- stage and service call types, counts, and causal order;
- normalized progress events;
- Storyboard and metadata;
- Artifact inventory and hashes where deterministic;
- ffprobe media summaries;
- final index ordering under concurrency.

Required scenarios:

- Standard generate single scene;
- fixed paragraph, line, and sentence;
- blank text rejection;
- static/image/video templates across three aspect classes;
- serial and RunningHub-eligible concurrency;
- BGM `loop`, `truncate`, and `none`;
- Batch limit, strict serial order, and continue after one failure;
- persistence warning after successful video publication;
- cancellation and checkpoint/external-task resume.

Blank text is compared against the declared `INPUT_INVALID` safety difference.
No other implicit comparison allowlist is permitted.

### 13.5 Desktop E2E

Exercise:

- Quick Create generate and fixed submission;
- live stages and monotonic progress;
- cancellation and eligible resume;
- successful video preview;
- failed task diagnostic;
- persistence warning without false task failure;
- no secret or absolute-path echo;
- no extra window or nested-modal workflow.

Run layout assertions and screenshots at 1280x800 and 390x844. Verify nonblank
content, no overlap, no horizontal overflow, and reachable primary controls.

## 14. Commands And Evidence

M4 adds:

```text
pnpm test:m4
pnpm test:m4:coverage
pnpm test:m4:canonical
pnpm test:m4:repeat
```

`test:m4:repeat` runs the complete deterministic Canonical suite 20 consecutive
times and fails on any attempt. It does not replace the ordinary test command.

Coverage thresholds for M4-owned core files:

| Metric | Threshold |
|---|---:|
| Lines | 90% |
| Statements | 90% |
| Functions | 90% |
| Branches | 85% |

Evidence records the exact candidate commit and separates local results from
trusted CI results. M4 acceptance requires:

- `pnpm check`;
- all four M4 commands;
- existing M2 and M3 regression gates;
- Quick Create Electron E2E;
- packaged smoke on macOS x64, macOS arm64, and Windows x64;
- trusted successful CI evidence for the same candidate;
- the independently completed M3 trusted gate.

## 15. Agent-Ready Boundary

M4 is deterministic mode. It does not invoke an Agent Runtime.

The future CreativePlan may contain:

- pipeline ID and version;
- Standard input;
- expected output;
- capability requirements;
- budget, tool allowlist, and approval points.

After validation, the plan calls the same Standard Application use case.
Memory/RAG may inform the plan, and Skills may suggest configuration, but they
cannot:

- edit a running context;
- construct or reorder Steps;
- bypass schema validation;
- access credentials;
- call FFmpeg or provider APIs directly;
- mark a task successful;
- suppress persistence warnings.

This preserves one auditable execution contract as the product evolves from
deterministic creation to assisted and bounded-autonomous planning.

## 16. Acceptance Matrix

| Requirement | Authoritative evidence |
|---|---|
| Generate and fixed modes | Unit, Canonical double-run, Quick Create E2E |
| Paragraph/line/sentence split | Unit plus three legacy source implementation Golden comparisons |
| Static/image/video templates | Integration plus existing M3 visual gate |
| Title, narration, visual prompt, TTS, media, BGM, output | Stage tests, integration trace, Artifact inventory |
| Batch maximum 100 | Schema boundary tests |
| Strict serial Batch | Recorded child start/terminal order |
| Continue after item failure | Ordered Batch result with later success |
| RunningHub eligibility and limit | Scheduler matrix and max-active assertion |
| Stable concurrent ordering | Storyboard and result indices |
| Progress below 100 before terminal | Event-sequence invariant |
| Persistence warning after video success | Output event, completed TaskRun status, and warning-order test |
| Cancellation and resume | Pipeline, scheduler, E2E, and checkpoint tests |
| No provider/Agent leakage | Dependency and contract tests |
| Codex-style short UI flow | E2E interaction path and desktop/compact layout assertions |
| No external I/O in PR tests | Network-denial fixture test |
| 20 runs without flaky failure | Candidate-bound `test:m4:repeat` evidence |
| No M3 gate substitution | M3 audit plus M4 evidence provenance |

M4 is complete only when every row has current candidate evidence. Passing a
narrower subset does not establish milestone completion.
