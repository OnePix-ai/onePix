# M7C Batch Creation Design

**Date:** 2026-08-04  
**Status:** Approved through the standing recommendation authorization  
**Program stage:** M7 Desktop UI and Data Migration, substage C

## 1. Purpose

M7C connects the existing `batch.create@1.0.0` Application use case to the
desktop runtime and adds a compact Batch workflow to Quick Create. The stage
preserves the M4 guarantees: one to one hundred ordered topics, one immutable
shared generate configuration, strict serial child execution, continuation
after an item failure, and cancellation that stops admission of later items.

M7C remains local-first. It adds focused local contract, runtime, persistence,
Renderer, and production Electron tests. It does not dispatch GitHub Actions;
the candidate-bound M7 gate belongs to M7D, and the final three-platform run
belongs to the end of the migration program.

## 2. Existing Foundations

M7C reuses these shipped boundaries:

- `createBatchUseCase` and its strict input/output schemas;
- `DefaultTaskCoordinator` for child task persistence, events, cancellation,
  checkpoints, and media artifacts;
- typed Renderer -> Preload -> Main IPC and Main -> Utility messages;
- Utility-owned pipeline execution and startup recovery;
- `FsTaskStore`, `FsTaskIndex`, and atomic JSON directory guards;
- the existing Quick Create workbench and workflow catalog.

The Application use case is the only owner of item ordering, outcome
normalization, continue-after-failure behavior, and final counts. Desktop
adapters must not reimplement those rules.

## 3. Considered Approaches

### 3.1 Renderer loop over `task.start`

Rejected. It makes serial execution depend on a live Renderer, duplicates
Application behavior, loses ownership on navigation, and can admit later work
after a cancellation race.

### 3.2 Main-owned coordinator

Rejected. Main should retain native authority and sender validation, not gain
pipeline, persistence, or retry semantics. It would also move execution closer
to the privileged window process.

### 3.3 Utility-owned Application use case

Chosen. Main allocates opaque IDs and grants one sender subscription. Utility
constructs the existing Batch use case over narrow child, ID, summary, and
progress adapters. Renderer receives only a bounded activity projection.

```text
Batch form
  -> typed Preload API
  -> Main sender validation + opaque ID allocation
  -> Utility Batch runtime
  -> createBatchUseCase
       -> DefaultTaskCoordinator, one child at a time
       -> FsBatchSummaryStore
  -> bounded Batch activity events
  -> flat Batch progress UI
```

## 4. Desktop Contracts

### 4.1 Input

The desktop Batch input mirrors the existing Application input while applying
a tighter transport budget:

- `schema_version: 1`;
- 1 to 100 non-blank topics in input order;
- no more than 10,000 Unicode code points per topic and 100,000 in total;
- optional non-blank title prefix, at most 200 Unicode code points;
- Standard generate fields: scene count, narration word bounds, and visual
  prompt bounds or an available registered visual workflow selection.

M7C intentionally uses the current Batch shared-configuration surface. Child
tasks use Standard defaults for template, local speech, FPS, execution
concurrency, and disabled BGM. Expanding shared media resources would require
per-child resource grants and is outside this stage.

The contracts package owns a strict transport schema. A compatibility test
must prove every accepted desktop input is accepted unchanged by
`batchCreateInputSchema`; Application remains the semantic authority.

### 4.2 IPC

Add exactly three Renderer-facing methods:

- `batch.start(input) -> { batch_id }`;
- `batch.cancel(batch_id) -> { batch_id }`;
- `batch.subscribe(batch_id, listener) -> dispose`.

Subscription registration follows the task subscription handshake: install
the port listener first, invoke the validated subscribe request second, queue
events until the acknowledgement, and make duplicate ownership disposal
idempotent.

### 4.3 Main-to-Utility messages

Main sends:

- `batch.start` with the validated input, one Batch ID, and one preallocated
  child Task ID per topic;
- `batch.cancel` with the Batch ID.

Utility emits:

- `batch.event` with a bounded activity snapshot;
- `batch.failed` with one redacted `OnePixErrorRecord` when the Batch itself
  cannot start or persist its summary.

The command schema verifies ID count, uniqueness, and separation of the Batch
ID from child IDs. The seeded ID adapter supplies those IDs to the existing use
case in its expected order. IDs for items left `not_started` remain private and
do not appear in the final result.

## 5. Activity Projection

Renderer activity never contains child output, Provider payloads, artifact
paths, absolute paths, or raw event journals. A snapshot contains:

- Batch ID and phase: `running`, `cancelling`, `completed`, `cancelled`, or
  `failed`;
- total and completed counts;
- active item index or `null`;
- one bounded item per input index with status `pending`, `running`,
  `succeeded`, `failed`, `cancelled`, or `not_started`;
- a child Task ID only after that item starts;
- a redacted error only for failed or cancelled items;
- a redacted Batch error only in the failed terminal event.

Topics are already held by the initiating Renderer and are not echoed through
Utility events. The Renderer joins activity items to its immutable submitted
topic list by index.

The Application use case gains a narrow optional synchronous progress
observer. It reports item start and the normalized settled item. Observer
exceptions are contained and never alter Batch execution. Final activity is
built from the validated `BatchCreateOutputV1`, including every `not_started`
item.

## 6. Ownership And Lifecycle

Only one Batch may be active in the Utility process. This preserves one global
serial lane and prevents two independent Batch coordinators from overloading
local or remote providers. A second start receives a redacted `INPUT_INVALID`
Batch failure and does not start a child.

Main associates a Batch subscription with the trusted initiating frame.
Navigation or sender destruction revokes delivery but does not cancel the
Batch. This matches local-first background task behavior. Explicit cancel,
Utility shutdown, or Utility process disposal aborts the Batch controller. The
Application abort listener best-effort cancels the active child and starts no
later child.

Main clears active ownership only on a terminal Batch event. Stale,
wrong-owner, malformed, duplicate-terminal, and post-terminal events are
dropped. Batch event delivery is serialized per Batch ID.

## 7. Child Adapter And Persistence

The Utility child adapter:

1. normalizes the Application child draft with `createStandardInput` and the
   first visible template from the deterministic Utility catalog;
2. wraps it in `standard@1.0.0` `PipelineRequestV1`;
3. awaits `DefaultTaskCoordinator.start`;
4. reads the terminal `TaskRunV1` from `FsTaskStore`;
5. maps completed, failed, and cancelled runs to `BatchChildOutcome`;
6. publishes the terminal run through `FsHistoryRepository.putDerivedRun`,
   whose guarded `FsTaskIndex` update makes each started child available to
   History without restarting the app.

A successful child summary stores only `{ task_id }`; canonical video,
storyboard, artifact, and event data remains in the child task directory.

`FsBatchSummaryStore` writes:

```text
<userData>/onepix/batches/<batch_id>/batch.json
```

It uses the existing no-follow directory guards, atomic replacement, bounded
JSON encoding, mode `0600`, and the validated `BatchCreateOutputV1`. Batch
directories are separate from task directories so History reconciliation
cannot mistake a Batch summary for a child task.

If summary persistence fails, M4 behavior remains unchanged: the Batch emits a
terminal `STORAGE_FAILED` failure while completed child tasks remain valid and
discoverable.

## 8. Renderer Workflow

Batch is the sixth source in the existing Quick Create segmented control. It
does not add a route, page, modal, card stack, or secondary window.

The form contains:

- a multiline Topics field, one non-blank line per item;
- an optional title prefix;
- scene count and narration minimum/maximum words;
- deterministic or available registered visual workflow selection;
- visual prompt minimum/maximum words in the existing Advanced disclosure;
- one `Create batch` command.

Blank lines are ignored before validation. The submitted topic list and
configuration are frozen for the active run. The activity area becomes one
compact Batch progress surface with aggregate counts, a scrollable flat row
list, and one cancel command. It never renders one form or nested card per
child. Terminal rows link conceptually to History through their Task IDs; M7C
does not add deep-link routing.

Switching creation source is disabled while a single task or Batch is active.
Single-task `TaskActivity` and Batch activity are mutually exclusive. A Batch
has no resume action in M7C; failed or cancelled items can be submitted as a
new Batch.

## 9. Security And Failure Rules

- Every message is strict-schema validated in Preload, Main, and Utility.
- Main allocates all opaque IDs; Renderer cannot choose Batch or child IDs.
- No path, credential, Provider response, workflow input map, or output JSON
  crosses into Renderer activity.
- Topic and event sizes are bounded before command dispatch.
- Listener exceptions and thenables are contained exactly like task listeners.
- Cancel is idempotent and best effort; it cannot wait indefinitely for a
  child adapter.
- A child failure is an item outcome, not a Batch failure, and later items run.
- Batch summary storage failure is a Batch failure and does not rewrite child
  terminal state.
- Utility interruption yields a terminal failed projection after restart;
  Batch resume is intentionally unsupported.

## 10. Verification Matrix

Focused local verification must prove:

- desktop/Application input compatibility and strict limits;
- Utility command ID count/uniqueness and redacted malformed-command handling;
- strict serial execution and continue-after-failure through the real Batch
  use case adapter;
- exact progress ordering, cancellation, no later child admission, and one
  terminal event;
- Utility disposal cancellation and no lingering work;
- atomic Batch summary persistence, file permissions, symlink rejection, and
  storage-failure sanitization;
- Preload handshake ordering, queued events, duplicate ownership, listener
  containment, and disposal;
- Main sender ownership, navigation revocation, stale event rejection, and no
  child-output/path leakage;
- Renderer parsing, limits, workflow availability, immutable submitted topics,
  flat progress rows, cancel, and single-task/Batch mutual exclusion;
- production Electron Batch completion, one injected middle-item failure with
  later success, cancellation, child History visibility, one visible window,
  and no forbidden diagnostics;
- responsive geometry at 320, 390, 1280, and 3840 CSS pixels.

M7C ends with focused tests, typecheck, desktop build, production Electron E2E,
and responsive layout checks. M7D owns the consolidated M7 local evidence
runner and localization work. No remote CI is dispatched during M7C.

## 11. Out Of Scope

- parallel Batch execution or multiple simultaneous Batches;
- Batch resume or mutation of a submitted Batch;
- shared BGM/reference resource grants;
- a standalone Batch history page or Batch deep links;
- Agent planning, Memory, RAG, Tools, or Skills orchestration UI;
- remote CI before the consolidated program gate.

The Batch service remains a narrow Tool-like Application capability. M8 may
invoke it from Agent planning without moving orchestration into Renderer or
changing its deterministic contracts.
