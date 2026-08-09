# M7B History Workbench Design

**Date:** 2026-08-04
**Status:** Approved through the standing recommendation authorization
**Program stage:** M7 Desktop UI and Data Migration, substage B

## 1. Purpose

M7B turns the secure M7A history data plane into the production History
Workbench. It restores every useful history interaction from the legacy source implementation/
Streamlit application and adds the search, legacy import, deterministic export,
and strict security behavior already delivered by M7A.

The experience follows the current onePix/Codex-style desktop language:

- compact, work-focused, and easy to scan;
- short, continuous action paths;
- one visible workspace instead of nested cards or nested windows;
- inline list-to-detail movement instead of application modals;
- icon controls for familiar actions, with accessible labels and tooltips;
- native operating-system dialogs only where file authority or destructive
  approval is required.

M7B does not redesign task creation, add batch creation, introduce a router,
localize the application, or add Agent behavior. Those remain owned by M7C,
M7D, and M9.

## 2. Required Capability Parity

The old history page remains the migration behavior reference for:

- total, completed, and failed statistics;
- status filtering, sorting, page sizing, and pagination;
- task title, status, creation time, duration, and frame count;
- task detail, input/configuration facts, storyboard narration and media;
- final video playback and a separate final-video save action;
- deletion with explicit confirmation.

M7B also exposes the capabilities added by M7A:

- safe text search and pipeline filtering;
- all seven status counts;
- current and imported legacy history in one list;
- persistence and terminal diagnostics without raw causes;
- legacy directory import;
- deterministic task ZIP export;
- resumability/export availability indicators;
- path-free, expiring media references.

No old UI behavior that depended on absolute paths, direct file reads, raw
metadata, or arbitrary browser downloads is preserved. It is replaced by a
native, grant-based equivalent.

## 3. Chosen Information Architecture

### 3.1 One history band

Add a `History` icon to the existing top navigation and a full-width
`#history` workbench band after task creation and before settings. The band is
part of the existing single document, so M7B does not introduce routing or a
second BrowserWindow.

The workbench has three unframed layers:

1. a heading row with task count, refresh, and legacy import;
2. a compact statistics strip and query toolbar;
3. a list/detail workspace.

The statistics strip is not a row of decorative cards. It is a compact,
bordered count line optimized for comparison. Filters use native controls with
visible labels. Familiar refresh, clear, close/back, save, export, and delete
actions use Lucide icons and tooltips.

### 3.2 Continuous master-detail flow

At widths of at least 860 px, the list and selected task detail share one
two-column workspace. The list remains visible while the user reviews detail,
and the selected row has a stable active state.

Below 860 px, list and detail are mutually exclusive views inside the same
band. Selecting a row replaces the list with detail; one Back control restores
the exact query and scroll context. This is not a modal, drawer overlay, nested
window, or route transition.

The detail surface has one vertical reading order:

1. title, status, task identity, timestamps, and actions;
2. warnings or terminal diagnostics;
3. final video and safe task facts;
4. ordered frame previews and narration.

There are no nested cards and no tab hierarchy. Section dividers and spacing
provide structure. Frame rows are individual repeated items and may use a
single 6 px frame boundary.

## 4. List and Query Behavior

### 4.1 Query model

The Renderer owns exactly one normalized `HistoryListQueryV1`:

- page defaults to `1`;
- page size defaults to `20` and offers `20`, `50`, and `100`;
- status and pipeline are optional exact filters;
- sort offers the four M7A creation/update orders;
- search is trimmed and bounded by the shared contract.

Changing search, status, pipeline, sort, or page size resets page to `1`.
Search applies after a 250 ms debounce. Clear removes only search. Reset
filters restores the complete default query. Previous/next pagination never
wraps and never silently changes an empty requested page.

Pipeline choices are derived from the current page plus a small stable label
map for the six migrated pipelines and legacy history. The query still accepts
only strict pipeline IDs; unknown safe IDs display their ID rather than being
discarded.

### 4.2 Rows

Each task row contains only summary information:

- status indicator and safe title;
- pipeline label;
- most relevant timestamp;
- duration and frame count when available;
- persistence warning, resumable, and final-video indicators;
- a chevron showing that the row opens detail.

The entire row is one accessible selection target. Destructive or file actions
do not live in every row; they appear in the selected detail header, shortening
the scan surface and preventing accidental deletion.

### 4.3 Statistics and empty states

Statistics always describe the complete reconciled history, not only the
visible page or active filter. They remain visible when a filter has no
matches. `page.total` and `page.total_pages` continue to describe the filtered
query.

M7A intended this distinction, but its current implementation computes
`stats` after filtering and its schema incorrectly requires
`stats.total === page.total`. M7B first corrects that contract and service:
`stats` is computed from every reconciled summary before search/status/pipeline
filters, while list totals remain filtered. This is a compatibility repair,
not a second statistics endpoint.

The same repair restores M7A's approved search boundary: search matches only
safe title and task ID. `pipeline_id` remains an explicit exact filter and is
not part of fuzzy text search.

The workbench distinguishes:

- no history yet, with a direct legacy import action;
- no results for the active query, with reset filters;
- a requested empty page after external mutation, which reloads the preceding
  valid page exactly once;
- service unavailable, with retry;
- local query failure, without hiding a previously selected detail.

## 5. Detail and Media Behavior

Selecting a task calls `history.get(taskId)`. The response is displayed without
reaching into raw metadata or storage. Facts retain their server-provided
order. JSON values use deterministic, bounded presentation rather than an
editable inspector.

The final MP4 uses a native `<video controls preload="metadata">`; it never
autoplays. Frame images and clips use their exact opaque M7A references, lazy
loading, stable aspect-ratio boxes, and neutral unavailable states. Narration
remains selectable text.

Only the first 24 frame rows enter the DOM. `Show more` adds the next 24 until
all frames are visible. This bounds layout cost without changing frame order or
requesting a second detail representation.

M7A media grants expire after five minutes. On the first media load failure for
the selected task, the controller may refresh that exact detail once and swap
in fresh references. A second failure remains visible and requires explicit
Retry. Changing selection invalidates the old refresh generation.

## 6. File and Destructive Actions

### 6.1 Legacy import

`Import legacy history` calls the existing `history.importLegacy()` API. Native
picker cancellation is quiet. Completion shows bounded counts for imported,
already imported, conflicting, and invalid tasks, then reloads page `1` while
preserving non-page filters. The UI never displays the selected source path.

### 6.2 ZIP export

`Export archive` calls the existing `history.exportTask(taskId)` API. The OS
save dialog is the only destination UI. Success displays the safe ZIP display
name returned by Main. Cancellation is quiet and does not disturb detail.

### 6.3 Final-video save

The old application offered a direct final MP4 download, while M7A currently
offers playback and whole-task ZIP export. M7B restores parity with one narrow
API:

```ts
history.saveVideo(taskId): Promise<
  | { schema_version: 1; status: "cancelled" }
  | { display_name: string; schema_version: 1; status: "saved" }
>
```

Main opens a native MP4 save dialog and issues a one-use, five-minute grant
containing the exact normalized destination, task ID, and explicit replacement
state. Utility re-resolves the task's final artifact, validates manifest,
digest, size, MIME, and file identity, copies through a private temporary file,
fsyncs it, and atomically renames it. Renderer receives no source or destination
path. An unavailable or non-terminal final video cannot be saved.

This uses fixed IPC and Utility command/event schemas; no generic download,
path, file, or dialog API is added. The normal browser download mechanism is
not used.

### 6.4 Delete

`Delete` is visible only when `delete_eligible` is true and uses the existing
native Main confirmation. A cancelled delete changes nothing. A successful
delete closes detail, removes the selected row, refreshes statistics, and
loads the preceding valid page if the current page became empty.

Only one mutation action may be in flight. Other import/save/export/delete
controls are disabled until it settles. Read refresh remains independent unless
the selected task is being deleted.

## 7. Renderer State and Components

The feature remains bounded under `features/history`:

```text
HistoryWorkbench.tsx       composition and request ownership
HistoryToolbar.tsx         statistics and normalized query controls
HistoryList.tsx            rows, selection, empty state, pagination
HistoryDetail.tsx          facts, media, frames, and task actions
history-controller.ts      pure transitions and stale-response guards
history-format.ts          status, pipeline, time, duration, and JSON display
```

`HistoryWorkbench` receives the existing typed `OnePixApi` and
`utilityReady`. It does not import Electron, IPC channel names, filesystem
types, Utility commands, or persistence records.

Every asynchronous operation owns a monotonically increasing generation.
Late list/detail responses, rejected promises after unmount, and responses for
a no-longer-selected task are ignored. React cleanup invalidates generations;
the public Preload API remains Promise-based and does not expose AbortSignal.

The controller keeps these states independent:

- committed query and debounced search draft;
- current page request and prior successful page;
- selected task ID and detail request;
- one mutation state;
- one bounded success/error notice;
- compact/wide presentation derived from a media query.

## 8. Accessibility and Responsive Rules

- List rows use buttons or equivalent keyboard-operable selection semantics.
- Selected state uses `aria-current` or `aria-selected` consistently.
- Loading and mutation outcomes use restrained `aria-live` regions.
- Icon-only controls have exact `aria-label` and `title` text.
- Status is never communicated by color alone.
- Focus moves to detail heading after selection on compact layouts and returns
  to the originating row on Back.
- Minimum viewport width remains 320 px; controls wrap without horizontal page
  scrolling or text overlap.
- Videos and previews have stable aspect ratios and cannot resize surrounding
  controls while loading.
- Typography follows the existing 11-17 px workbench scale; no viewport-scaled
  font sizes, negative tracking, decorative gradients, or oversized headings
  are introduced.

M7B copy remains English to match the current Renderer. M7D will move all
workbench copy into the shared Chinese/English catalog without changing the
component boundaries.

## 9. Error Handling

Renderer messages are fixed, short, and path-free. Known API failures map to:

- invalid query: `History filters are invalid`;
- unavailable Utility: `History is temporarily unavailable`;
- missing/corrupt task: `This history task is unavailable`;
- save/export failure: `The file could not be saved`;
- delete failure: `The task could not be deleted`;
- import failure: `Legacy history could not be imported`.

Errors are scoped to the list, detail, or current mutation rather than replacing
the entire application. Retry repeats only the failed operation. Native picker
and confirmation cancellation is a successful no-op and produces no error
banner.

## 10. Testing Strategy

M7B follows TDD and adds:

1. pure controller/format tests for query normalization, page correction,
   stale response suppression, frame increments, and bounded display values;
2. contract/service regression tests proving global statistics remain stable
   while filtered list totals and pages change;
3. Renderer component tests for loading, empty, error, list, selected detail,
   media, actions, focus, and accessible names;
4. contract and Preload tests for the exact `saveVideo` surface and rejection
   of paths or generic download authority;
5. Main/Utility tests for picker cancellation, replacement, one-use/expiry,
   task identity, artifact verification, atomic copy, rollback, and sanitized
   failure;
6. offline Electron E2E covering import, query, detail, preview, MP4 save, ZIP
   export, cancelled actions, approved delete, and post-delete pagination;
7. deterministic desktop and 320 px visual/geometry checks proving that list,
   detail, media, and controls are nonblank, nonoverlapping, and reachable
   without nested windows.

During implementation each task runs only its focused tests. M7B completion
runs one local acceptance bundle containing formatting, typecheck, M7B-focused
unit/contract tests, production build, History Workbench Electron E2E, and
desktop/compact visual checks. It does not rerun the full repository suite,
package smoke, or remote CI. M7D owns the consolidated M7 candidate gate; M9
owns the final local completion audit before the single deferred three-platform
GitHub Actions run.

## 11. Security Invariants

- Renderer receives no absolute path, directory handle, raw metadata, event
  journal, checkpoint, credential, Provider payload, or arbitrary URL.
- All list, detail, import, save, export, and delete payloads use shared strict
  schemas on both sides of IPC.
- Main validates the exact trusted sender and lifecycle for every request.
- Save/export/import grants are operation-specific, one-use, bounded, and never
  returned to Renderer.
- Media references remain task-bound, digest-bound, purpose-bound, expiring,
  and revoked on task deletion or replacement.
- UI text never displays raw caught error strings.
- No production feature flag grants fixture paths, automated approvals, or
  direct download authority.

## 12. Exit Criteria

M7B is locally complete only when:

- every Required Capability Parity item has a reachable production control;
- list statistics, search, filters, sort, page size, pagination, and refresh use
  the strict M7A query/page contracts;
- global status counts remain unchanged by filters while list totals accurately
  describe the active query;
- desktop and compact list/detail flows use one workspace with no application
  modal or extra BrowserWindow;
- final video, safe facts, diagnostics, and all frames have bounded accessible
  presentation;
- legacy import, MP4 save, ZIP export, cancellation, and delete work through
  native authority without exposing paths;
- stale asynchronous responses cannot replace newer list or detail state;
- focused tests, build, offline Electron E2E, and responsive visual checks pass
  on one clean committed candidate;
- the worktree is clean and no remote CI has been dispatched.

M7C Batch Creation, M7D localization/navigation/consolidated M7 gate, M8
release engineering, and M9 Agent capabilities remain pending after M7B.
