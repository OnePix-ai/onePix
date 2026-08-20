# onePix Task Template Management and UI Polish Design

**Date:** 2026-08-19

**Status:** Approved in chat on 2026-08-19, corrected after user review

## 1. Goal

Extend the existing onePix project workspace in three connected ways:

1. add a fixed `模板` entry immediately above `记忆` in the left sidebar and
   provide project-scoped task-template create, copy, read, update, delete, and
   use flows;
2. add a compact `Plus` action to every real project row so a user can open a
   fresh New Task draft with that project already selected;
3. repair the project rename geometry and audit the Renderer for controls whose
   size, wrapping, clipping, or responsive behavior is visibly inconsistent.

A task template is a reusable preset for the New Task page. It selects the
creation surface and mode and pre-fills safe task-form values. It is not an
HTML/CSS media-rendering bundle and is not a project-directory skeleton.

The existing immutable media-template catalog remains unchanged. Standard
creation still uses it to choose a deterministic rendering style. The current
read-only media-template preview remains reachable from New Task under the
clearer product label `渲染样式` so the two concepts are not conflated.

## 2. Product and Architecture Constraints

- Product-facing copy uses `onePix` and `一素` exactly.
- JSON records are the first-release source of truth for task templates.
- The legacy source tree remains read-only and is never bundled or invoked.
- Renderer code receives no Node.js, filesystem, provider-secret, FFmpeg, or
  arbitrary IPC capability.
- Task templates pre-fill existing creation flows; they never start a task,
  invoke an Agent, or bypass the deterministic Pipeline kernel by themselves.
- Task-template contracts do not depend on Electron, React, provider SDKs, or
  concrete storage implementations.
- Runtime schemas are strict and versioned with Zod.
- Runtime behavior is developed test-first.

## 3. Existing System Assessment

The repository already provides:

- a New Task workspace with an Agent surface and six direct modes: standard
  script, asset-based, digital human, image-to-video, action transfer, and
  batch creation;
- strict task-input validation and project-aware task workspace records;
- an immutable HTML/CSS media-template catalog used by standard and
  asset-based pipelines;
- project records, optimistic project revisions, JSON persistence, a narrow
  preload API, and sender-validated IPC;
- project and task inline rename behavior and action menus;
- real-Electron layout checks at 390, 759, 900, and 1280 pixel widths.

It does not currently provide:

- a versioned task-template record or repository;
- task-template CRUD IPC or preload methods;
- a task-template management workbench;
- a safe request that applies a task template to local form state;
- an atomic `new task for this project` workspace transition;
- geometry assertions for project rename mode.

The project rename defect is caused by `.inline-rename` spanning columns
`1 / -1` while the project expand button still occupies the first grid cell.
CSS Grid places the editor on a second row, producing an oversized row and an
editor wider than the available name/action track at 184-220 pixel sidebar
widths.

## 4. Considered Approaches

### 4.1 Selected: project-owned, typed task-draft presets

Each task template belongs to one project, carries one discriminated creation
draft, and is stored as a revisioned JSON record in onePix application data.
Applying it atomically opens New Task, selects the owner project and project
output, sets the task display title, selects the matching creation surface, and
pre-fills the matching form.

Advantages:

- the stored shape is validated and maps directly to existing form state;
- a template cannot smuggle files, capabilities, or executable behavior into a
  task;
- optimistic revisions prevent silent overwrites;
- task creation remains the only path that validates and starts a workflow.

### 4.2 Rejected: save a complete pipeline request

Pipeline requests can contain task-bound resource references, prepared task
IDs, catalog snapshots, and provider selections that may expire or become
unavailable. Replaying one would confuse a reusable draft with an executable
artifact and could bypass current form validation.

### 4.3 Rejected: reuse the HTML/CSS media-template catalog

The existing catalog models deterministic rendering bundles pinned by
`id`, `version`, and `digest`. Adding editable task fields to that API would
merge unrelated lifecycles and make `模板` ambiguous in both UI and contracts.

### 4.4 Rejected: write presets into user-selected project folders

Project folders can be missing, unreadable, relocated, or protected. App-owned
JSON storage preserves management access without granting Renderer filesystem
capability or mutating user content merely to maintain UI metadata.

## 5. Task Template Contract

### 5.1 Stored record

`TaskTemplateRecordV1` is a strict JSON record with:

- `schema_version: 1`;
- `task_template_id` matching `task_template_[a-z0-9]{26}`;
- owning `project_id`;
- trimmed `display_name` of 1-128 characters;
- optional trimmed `description` of at most 500 characters;
- `task_display_title`, validated by the existing task-title contract;
- one `draft` from the discriminated union below;
- non-negative integer `revision` for optimistic concurrency;
- ISO `created_at` and `updated_at` values.

Names are unique within a project after NFC normalization and trimming. A
template may have the same name as a template owned by another project.

### 5.2 Safe draft union

The union discriminator is `kind` and supports all current New Task modes:

- `agent`: `goal`;
- `script`: `text`, `title`, `mode`, `n_scenes`, `split_mode`,
  `speech_speed`, `min_prompt_words`, `max_prompt_words`, `fps`,
  `concurrency`, `bgm_mode`, and `bgm_volume`;
- `assets`: `intent`, `title`, and `target_duration_seconds`;
- `avatar`: `mode`, `product_name`, `script`, `speech_speed`, `voice_id`, and
  `user_direction`;
- `motion`: `prompt`;
- `transfer`: `prompt`;
- `batch`: newline-delimited `topics`, `title_prefix`, `n_scenes`,
  `narration_min_words`, `narration_max_words`, `min_prompt_words`, and
  `max_prompt_words`.

The contract reuses the current form bounds: scenes 1-100, duration 15-120,
speech speed 0.5-2, prompt/narration word bounds 0-10,000, fps 1-120,
concurrency 1-8, and BGM volume 0-1. Text fields use explicit UTF-8 byte or
character ceilings aligned with their downstream contracts.

The record deliberately excludes:

- prepared task IDs and task IDs;
- `ResourceRef` values and imported local-file selections;
- file paths, preview URLs, signed grants, and media bytes;
- credentials, provider snapshots, or secrets;
- transient capability and workflow catalog selections;
- an executable pipeline request or Agent approval state.

When a mode needs local resources, applying a template pre-fills the safe
fields and leaves its resource picker empty. When it needs a workflow or
capability, the current catalog selects a valid available default and the user
may change it before creation. Standard creation continues to select its media
rendering style from the existing immutable catalog.

### 5.3 Create, copy, update, and delete

- Manual create accepts a project, metadata, task display title, and one typed
  draft. It starts at revision `0`.
- Copy creates a new identity at revision `0`, preserves the source project by
  default, and opens an editable copy name. The user may choose another
  available target project.
- Update requires `expected_revision`, preserves identity and creation time,
  and increments revision exactly once.
- Delete requires `expected_revision` and removes the record. It never deletes
  tasks previously created with that template because tasks contain their own
  validated inputs and workspace records.
- Built-in starter task templates are not introduced in this release. Copy is
  available for every user-created task template and is implemented as a new
  create operation rather than a privileged backend shortcut.

## 6. Service and Storage Boundaries

Add a focused `FsTaskTemplateRepository` to `@onepix/persistence`. It stores a
canonical `task-templates.json` index under
`<userData>/onepix/task-templates`, using the repository's atomic JSON write
and process-root lock patterns. The repository exposes create, get, list,
update, and remove operations and rejects malformed files closed.

Add a Main-process `TaskTemplateService` with dependencies on:

- the repository;
- the existing `ProjectRepository` for owner validation;
- an injected monotonic clock;
- an injected opaque ID generator.

The service parses all inputs, verifies that the owner project exists, applies
name uniqueness and revision rules, and maps failures to stable codes:

- `TASK_TEMPLATE_CONFLICT`;
- `TASK_TEMPLATE_NAME_CONFLICT`;
- `TASK_TEMPLATE_NOT_FOUND`;
- `TASK_TEMPLATE_PROJECT_NOT_FOUND`;
- `TASK_TEMPLATE_STORAGE_UNAVAILABLE`.

No storage path crosses IPC. A missing/unreadable project remains visible in
the manager because template metadata is app-owned, but `用于任务` is disabled
until the existing project availability becomes `available`.

## 7. IPC and Preload API

Keep the existing `window.onePix.templates` media-rendering API unchanged. Add
a separate `window.onePix.taskTemplates` surface:

- `list(projectId?)`;
- `create(input)`;
- `update(input)`;
- `remove(taskTemplateId, expectedRevision)`.

The list response contains bounded `TaskTemplateRecordV1` values. Create and
update return the stored record. Remove returns `{ removed: true }` on success.
Copy is intentionally composed in the Renderer by calling `create` with the
selected record's safe draft and a new name.

All four routes use strict IPC request/response schemas, the existing trusted
sender resolution, lifecycle cancellation, and the preload's fail-closed
request/response parsing. Error responses never include storage paths or raw
parser diagnostics.

## 8. Task Template Workbench UX

### 8.1 Navigation and naming

The pinned bottom navigation order becomes exactly:

```text
模板
记忆
知识库
技能库
设置
```

`模板` opens a new task-template management destination. The current
media-template preview retains a separate internal destination and is labeled
`渲染样式` when opened from New Task.

### 8.2 Catalog

The center workbench contains:

- a heading and explanation;
- project filter, search input, and `手动创建` button;
- compact template cards/rows showing name, task mode, owner project,
  description, and updated time;
- `用于任务`, `复制`, `编辑`, and `删除` actions;
- loading, retry, no-project, no-template, and search-empty states.

The initial project filter follows the current New Task project when present,
otherwise shows all projects. Missing or unreadable projects remain filterable,
but create/copy/use require an available target project.

### 8.3 Editor

Manual create and edit use a viewport-bounded dialog. Common fields are project,
template name, description, task display title, and creation mode. The lower
section renders only the safe fields for the selected union member. Switching
mode replaces the draft with that mode's documented defaults after explicit
user action; it does not retain hidden fields from the prior mode.

Validation stays inline and preserves the draft. A revision conflict preserves
the editor and offers reload by closing/reopening the latest list record; it
never silently overwrites. Successful create/update focuses the saved row.

Delete uses a confirmation dialog and returns focus to the nearest remaining
row or catalog heading. Copy opens the same editor with a new identity, a
localized `副本` suffix, and the source values preserved.

### 8.4 Apply to New Task

`用于任务` dispatches a request carrying the record plus a monotonically
increasing local request ID. One atomic workspace action:

- navigates to `{ kind: "new-task" }`;
- closes drawers;
- resets the prior unlocked task draft;
- selects the owner project and project output;
- sets `task_display_title`;
- stores no executable template data in the reducer.

`TaskWorkspace` consumes the request ID once, selects Agent/direct and the
matching mode, and passes the typed draft only to that form. The form applies
the values in one effect and leaves resource selections empty. Reapplying the
same record still works because the request ID changes.

While a workflow is active or the New Task draft is locked, template apply is
disabled and the reducer action is a no-op.

## 9. Project Quick New Task

Each real project row becomes:

```text
expand | project name | plus | more
```

The `Plus` button is a 30-by-30 pixel icon control with a localized accessible
label and title such as `在春季新品中新建任务`. The system `其他` group has no
plus action because it does not represent a project.

Clicking the button dispatches one atomic reducer action,
`new-task.started-for-project`, containing `project_id` and the localized
default task title. It:

- discards the previous unlocked draft;
- selects the project and project output;
- clears reconfirmation state;
- closes drawers;
- navigates to New Task.

If the draft is locked, the action is a no-op and the plus control is disabled.
The existing unavailable-project guard remains authoritative: an unavailable
project stays selected for context, but creation is blocked with the current
warning rather than silently switching output.

## 10. Rename Repair and UI Audit

### 10.1 Project rename

Rename remains inline and single-row. The expand column stays fixed while the
editor occupies the name/action columns. In rename mode ordinary plus/more
actions are replaced by compact save/cancel buttons.

At the minimum 184 pixel sidebar width:

- the project row stays one 32 pixel control row;
- no child extends beyond the row or sidebar content box;
- the input uses `minmax(0, 1fr)`, `min-width: 0`, and `max-width: 100%`;
- save/cancel controls remain fixed compact squares;
- long text scrolls inside the input instead of widening the grid.

### 10.2 Targeted audit

Audit Renderer inputs, selects, textareas, segmented controls, icon buttons,
toolbars, dialogs, and inline action rows, but change only surfaces with
demonstrable geometry inconsistency. Apply these shared rules:

- compact rows and icon actions use the existing 30-32 pixel rhythm;
- ordinary form controls use one shared 34-36 pixel rhythm;
- controls in grid/flex layouts use `min-width: 0`;
- full-width fields include borders and padding in width calculations;
- long localized labels wrap or truncate intentionally;
- dialogs use viewport-bounded width/height and internal scrolling;
- focus-visible, hover, disabled, danger, loading, and selected states remain
  clear in light and dark themes.

Initial measured surfaces are project/task rename rows, the task-template
editor, create-project and confirmation dialogs, New Task segmented controls,
Library forms, History toolbar, and Provider settings. Further edits require a
failing geometry assertion or captured visual evidence.

## 11. Responsive and Accessibility Behavior

Acceptance covers 390x844, 759x900, 900x800, and 1280x800 viewports. Wide mode
retains the 184-360 pixel resizable sidebar and 640 pixel center minimum.
Medium and compact modes use existing drawers and must not leave hidden
fixed-width controls in document flow.

All new icon controls have accessible names, titles, visible focus, and the
existing compact hit target. Dialogs support Escape and focus return. Forms
associate labels and errors with controls, announce async status, and preserve
drafts on failure. Keyboard users can complete CRUD, apply a template, and use
project quick creation without pointer-only interactions.

## 12. Error and Recovery Rules

- A project removed while the manager is open leaves its templates hidden from
  active project choices after the next refresh; retained orphan metadata is
  not returned by normal list service results.
- An unavailable project can display its app-owned templates, but template use
  and task creation stay disabled.
- Stale update/delete requests fail before any mutation.
- Failed writes leave the prior index unchanged.
- A workflow or capability that changed after a template was saved is resolved
  from the current catalog rather than replayed from the template.
- Applying a task template never carries local files from another task.
- Loading and mutation failures retain project/search/editor state and expose a
  localized retry path.

## 13. Testing and Verification

Implementation follows red-green-refactor and tests observable behavior.

### 13.1 Contracts, persistence, and service

- Zod round trips and rejection cases for every draft member and CRUD request;
- repository create, list, update, remove, malformed-file, duplicate-name, and
  stale-revision behavior;
- service project ownership and unavailable/missing project behavior;
- atomic write behavior and stable error mapping;
- proof that resources, paths, credentials, and executable requests cannot be
  represented by the strict schema.

### 13.2 Desktop boundaries

- IPC sender validation, lifecycle cancellation, success and failure parsing;
- preload exposes only declared `taskTemplates` methods;
- existing media `templates` API remains unchanged;
- Main wires the same repository and project source into the service.

### 13.3 Renderer behavior

- `模板` appears directly above `记忆` and opens the task-template manager;
- project filtering, search, empty/error states, and CRUD flows;
- copy creates an independent record and edit does not mutate the source;
- applying every draft kind opens the matching surface/mode and pre-fills safe
  fields while leaving local resources empty;
- the media-rendering preview is labeled `渲染样式`;
- project plus resets the draft and selects the correct project/output;
- the Other group has no plus control;
- rename remains one row and bounded at minimum sidebar width;
- audited controls stay within their containers at all supported viewports.

### 13.4 Fresh completion evidence

Before completion, run focused contract/persistence/service/IPC/Renderer tests,
the full typecheck, full test suite, desktop production build, and real-Electron
layout checks at all four viewport fixtures. Visually inspect light and dark
task-template management, project quick creation, rename mode, dialogs, Library
forms, History toolbar, and Provider settings, then audit each requirement in
this specification.

## 14. Out of Scope

- editing or replacing immutable HTML/CSS media-rendering bundles;
- project-directory skeleton templates;
- persisting local resource selections, file paths, provider credentials,
  workflow snapshots, or Agent approval state;
- importing/exporting or sharing task templates outside onePix;
- template marketplace, sync, categories, tags, or analytics;
- auto-starting a task immediately after template selection;
- any modification, packaging, or invocation of the legacy runtime.
