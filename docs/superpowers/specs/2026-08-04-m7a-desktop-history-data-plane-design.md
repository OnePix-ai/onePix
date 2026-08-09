# M7A Desktop History Data Plane Design

**Date:** 2026-08-04  
**Status:** Approved through the standing recommendation authorization  
**Program stage:** M7 Desktop UI and Data Migration, substage A

## 1. Purpose

M7A turns the persistence contracts delivered in M2 into a desktop history
data plane. It does not build the final history screen. It delivers the strict,
path-free contracts and privileged services that M7B will consume for
statistics, filtering, pagination, task detail, frame preview, export, delete,
and legacy import.

The stage preserves the existing architecture:

```text
Renderer
  -> typed Preload history API
  -> Main sender validation and native approval/selection broker
  -> Utility history commands
  -> TaskIndex + TaskStore + ArtifactStore + EventStore + legacy importer
```

Renderer receives no absolute path, directory handle, raw event journal,
credential, Provider response, or arbitrary file capability.

## 2. M7 Decomposition

M7 is split into four independently committed and locally gated substages:

1. **M7A Desktop History Data Plane:** strict contracts, index reconciliation,
   legacy import, history reads, media grants, export, and delete.
2. **M7B History Workbench:** statistics, filters, sorting, pagination, detail,
   frame preview, download, export, and destructive-action UI.
3. **M7C Batch Creation:** Utility integration for the existing serial Batch
   Use Case and a compact desktop batch task workflow.
4. **M7D Localization and M7 Gate:** Chinese/English copy, ordinary user
   preferences, navigation and template-entry completion, coverage, cross-flow
   E2E, and the candidate-bound M7 gate.

M7A may add only the minimal diagnostic surface needed by its contract tests.
It must not add an unfinished history page to the production Renderer.

## 3. Existing Foundations

M7A reuses these current contracts and implementations:

- `FsTaskIndex` for the ordered current-task index.
- `FsTaskStore` and `LegacyHistoryReader` for strict current and compatible
  legacy metadata/storyboard reads.
- `FsArtifactStore` and `FsEventStore` for task-owned artifact and journal
  data.
- Main sender validation, Utility supervision, typed Utility request handling,
  and bounded request deadlines.
- `onepix-media://` playback authorization and opaque playback references.
- atomic JSON helpers, no-follow directory guards, task locks, bounded reads,
  and storage error sanitization.
- the pinned M0 `history.legacy-v1` reference scenario.

`FsTaskIndex` is currently tested but not registered by the desktop runtime.
M7A registers it exactly once and makes it the list-order source after startup
reconciliation.

## 4. Chosen Architecture

### 4.1 Utility-owned history service

Add one `DesktopHistoryService` in Utility. Its public port has bounded methods:

```ts
interface DesktopHistoryService {
  reconcile(signal: AbortSignal): Promise<HistoryReconcileResult>
  list(query: HistoryListQuery, signal: AbortSignal): Promise<HistoryPage>
  get(taskId: TaskId, signal: AbortSignal): Promise<HistoryDetail>
  importLegacy(grant: LegacyImportGrant, signal: AbortSignal): Promise<LegacyImportResult>
  exportTask(grant: HistoryExportGrant, signal: AbortSignal): Promise<HistoryExportResult>
  deleteTask(taskId: TaskId, signal: AbortSignal): Promise<HistoryDeleteResult>
}
```

The service depends on narrow ports for task discovery, task/index reads and
writes, artifact/event reads, media grant publication, import-copy operations,
export writes, and deletion. Its DTO builders remain independent of Electron.

### 4.2 Main as selection and approval broker

Main owns native authority but not history semantics:

- `history.importLegacy()` opens a directory picker. The selected absolute path
  is sent privately to Utility in a one-use, expiring grant and never returned
  to Renderer.
- `history.exportTask(taskId)` opens a save/directory picker, then sends one
  exact destination grant to Utility. Renderer receives only outcome and safe
  display name.
- `history.deleteTask(taskId)` opens a native confirmation dialog containing a
  safe task title and ID suffix. Utility receives the delete command only after
  approval.
- Picker cancellation is a successful no-op result, not an error.

Main performs no synchronous directory walk, archive creation, media copy, or
task deletion.

### 4.3 Renderer-facing API

Preload exposes only:

```ts
history.list(query)
history.get(taskId)
history.importLegacy()
history.exportTask(taskId)
history.deleteTask(taskId)
```

No generic `invoke`, dialog, file, path, archive, or protocol API is exposed.
Every request and response uses the shared Zod IPC contract.

## 5. History Read Model

### 5.1 List query

`HistoryListQueryV1` is strict and bounded:

- `schema_version: 1`
- `page`: integer `1..1_000_000`
- `page_size`: integer `1..100`, default `20`
- `status`: optional exact `TaskStatus`
- `pipeline_id`: optional registered safe pipeline ID
- `search`: optional normalized string, at most 128 Unicode code points
- `sort`: `created_desc | created_asc | updated_desc | updated_asc`

Search is case-insensitive over the derived safe title and task ID only. It
does not scan raw input, prompts, event text, or Provider content.

### 5.2 Page and statistics

`HistoryPageV1` contains:

- exact normalized query
- ordered `HistoryTaskSummaryV1[]`
- `total_items`, `total_pages`, `page`, and `page_size`
- aggregate counts for all, queued, running, interrupted, failed, cancelled,
  and completed tasks
- `reconciled_at` and `schema_version: 1`

The aggregate counts describe the full reconciled index before query filters.
Empty pages remain valid and never silently move to the last page.

### 5.3 Summary

Each summary contains only:

- task ID, pipeline ID/version, status, created/updated timestamps
- safe derived title with fallback `Untitled task`
- frame count and duration when validated metadata/storyboard provides them
- booleans for final playback, resumability, persistence warning, and export
- one sanitized non-sensitive diagnostic code for failed/interrupted tasks

It contains no path, resource display name, prompt, raw error cause, Provider
payload, configuration secret, or media URL.

### 5.4 Detail

`HistoryDetailV1` contains:

- the exact summary
- safe task input facts selected by a pipeline-specific projector
- sanitized configuration facts selected by an allowlist projector
- ordered frame summaries with index, narration, duration, media kind, and
  optional opaque preview references
- optional final-video playback reference
- ordered public warnings and one sanitized terminal diagnostic
- export availability and delete eligibility

Unknown pipeline inputs are represented as an empty facts object. Raw metadata
and raw events never cross IPC.

## 6. Startup Reconciliation

On Utility startup, before history requests are accepted:

1. Acquire the tasks-root reconciliation lock.
2. Read the current index if valid.
3. Enumerate direct child task directories with no-follow checks and a bounded
   maximum of 100,000 entries.
4. For each valid task ID, load `run.json`. If absent, read compatible
   `metadata.json` and derive a `legacy-history@1.0.0` run.
5. Preserve current run status and timestamps. Legacy status comes from
   metadata; `updated_at` is completion time when present, otherwise creation
   time.
6. Write one canonical sorted index atomically only when its semantic content
   differs.
7. Return counts for indexed, legacy-derived, skipped-invalid, and repaired
   entries without exposing names or paths.

One corrupt task does not hide valid tasks. It emits a sanitized local
diagnostic and increments `skipped_invalid`. A corrupt root index is rebuilt
from guarded task directories.

## 7. Non-destructive Legacy Import

### 7.1 Accepted source

The selected root may be either one legacy task directory or a directory whose
direct children are legacy task directories. Import accepts only:

- `metadata.json`
- `storyboard.json`
- `final.mp4`
- regular files under `frames/`

Symlinks, hard-link aliases outside the selected root, devices, sockets,
unknown top-level files, nested task trees, and traversal are rejected or
skipped according to the task-level result. JSON uses existing bounded strict
readers. Each media file is bounded by current artifact limits.

### 7.2 Copy and collision rules

- Source files are never changed, renamed, deleted, chmodded, or rewritten.
- A task is copied into a private staging directory under the current tasks
  root, verified, then atomically renamed into place.
- Existing target task directories are never overwritten or merged.
- If an existing target has the same canonical metadata/storyboard digest, the
  item is reported as `already_imported`.
- A different existing target with the same task ID is reported as `conflict`.
- Partial staging directories are removed on cancellation or failure.
- Successful imports get a derived `run.json` and one atomic index update.

The result reports counts and task IDs for imported/already-imported/conflict/
invalid items. It contains no source path or file name.

## 8. Export

M7A exports one task as a deterministic ZIP archive named from a safe task ID
suffix. The archive includes available compatible facts and media:

- `metadata.json`
- `storyboard.json`
- `run.json`
- `artifacts.json`
- `final.mp4`
- regular files under `frames/`
- `onepix-export.json` with schema version, task ID, file digests, and the
  task's stable `created_at` timestamp

It excludes event journals, checkpoints, Provider snapshots, credentials,
temporary files, external task IDs, signed URLs, and internal resource grants.
Entries are lexicographically ordered, timestamps are normalized, paths are
relative, and duplicate names are rejected.

The exact destination is a one-use Main grant. Export writes a temporary file,
fsyncs it, and atomically renames it. Existing files are not overwritten; Main
must obtain explicit replacement approval before issuing a replace grant.

## 9. Delete

Delete is available only for terminal tasks and requires Main native approval.
Utility then:

1. revalidates terminal status and task identity;
2. acquires the task and index locks;
3. atomically renames the task directory into a private trash root;
4. removes the task from the index atomically;
5. removes the trashed directory recursively without following links.

If final cleanup fails after the index update, the user-visible task stays
deleted and startup cleanup retries the private trash entry. Active,
non-terminal, unknown, or symlinked tasks are rejected. Deletion invalidates
all playback and preview grants for the task.

## 10. Media Grants

History media uses the existing `onepix-media://` protocol with a distinct
history grant kind. Each reference binds:

- task ID
- relative artifact path
- exact digest, size, and media type
- grant ID and expiry
- purpose: `final_playback | frame_preview`

Main authorizes a request only after Utility verifies the exact current task
record and bytes. Grants expire after five minutes, are memory-only, and are
revoked on delete, app shutdown, or task replacement. Range requests remain
supported for video/audio. Renderer never receives filesystem authority.

## 11. Utility and IPC Protocol

Add fixed Utility command/event pairs for list, detail, import, export, and
delete. Every request has a request ID, strict payload, deadline, cancellation,
and one terminal response. Main maps Utility restart or deadline failure to one
sanitized retryable IPC error.

History requests do not share the task-start subscription channel. There is no
dynamic channel and no generic Utility method. Concurrent reads are bounded;
import/export/delete are serialized through the history mutation queue.

## 12. Error Model

Renderer-facing errors use existing `OnePixErrorRecord` codes:

- invalid query or task ID: `INPUT_INVALID`
- missing task or unavailable export: `CONFIG_MISSING`
- corrupt or unsafe stored data: `STORAGE_FAILED`
- cancelled native picker: successful `{ status: "cancelled" }`
- Utility unavailable/restarting: retryable `TASK_INTERRUPTED`

Messages are fixed and path-free. Task-level import failures appear as bounded
result items so one corrupt legacy task does not fail the whole import.

## 13. Testing and Local Gate

M7A follows TDD and adds:

- contract tests for every IPC and Utility command/event schema;
- history projector tests for every migrated pipeline output and redaction;
- index reconciliation tests including missing/corrupt index and mixed valid/
  invalid directories;
- exact M0 `history.legacy-v1` compatibility tests;
- import security tests for traversal, symlink, hard-link, collision,
  cancellation, partial staging cleanup, and source immutability;
- deterministic ZIP tests and secret/event/checkpoint exclusion tests;
- delete approval, active-task rejection, trash recovery, and grant revocation
  tests;
- Main/Preload tests proving no path or generic file authority reaches
  Renderer;
- offline Electron E2E for import, list/detail data, export, cancellation, and
  approved delete through a temporary profile;
- production scan proving fixture roots, legacy source implementation runners, and arbitrary path
  APIs are absent from packaged execution.

The candidate-bound `pnpm m7a:gate` runs one clean committed candidate through:

1. formatting
2. typecheck
3. full Vitest
4. legacy compatibility
5. import/export security
6. build
7. focused Electron E2E
8. production scan
9. package smoke
10. `pnpm check`

It writes mode-`0600` evidence to
`test-results/m7a/<candidate>/local/gate.json`, performs no push or workflow
dispatch, and leaves remote CI deferred.

## 14. M7A Exit Criteria

M7A is locally complete only when:

- the desktop runtime registers one reconciled history service;
- all current tasks and the pinned legacy history fixture are readable through
  strict path-free DTOs;
- list order, filtering, sorting, pagination, and counts are deterministic;
- import never modifies or overwrites source/target data;
- export is deterministic and excludes sensitive/runtime-only files;
- delete requires native approval, rejects active tasks, and revokes grants;
- Main and Renderer never receive raw history storage authority beyond Main's
  one-use native grants;
- the clean committed candidate passes `pnpm m7a:gate` with all ten phases;
- no remote CI has been dispatched.

## 15. Deferred to Later M7 Substages

M7A intentionally defers:

- production history list/detail UI and interaction design;
- batch creation runtime and UI;
- Chinese/English localization and ordinary preference UI;
- SQLite or another alternate task index adapter;
- cloud sync, sharing, collaboration, or remote storage;
- Agent, Memory, RAG, Tool, or Skill integration.

The deterministic history API remains directly usable with Agent disabled and
may later be wrapped by approved read-only Agent tools without changing this
data plane.
