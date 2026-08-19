# onePix Project Template Management and UI Polish Design

**Date:** 2026-08-19

**Status:** Approved in chat on 2026-08-19; written specification awaiting review

## 1. Goal

Extend the current project workspace without replacing its approved three-region
shell:

1. add a fixed `模板` entry immediately above `记忆` in the left sidebar and
   turn the existing read-only template preview into a project-template
   management workbench;
2. add a compact `Plus` action to every real project row so a user can start a
   fresh task with that project already selected;
3. repair the project rename geometry and audit the Renderer for other controls
   whose size, wrapping, clipping, or responsive behavior is visibly
   inconsistent.

The template feature preserves onePix's deterministic template-bundle model.
Project templates are HTML/CSS media-rendering templates, not task-parameter
presets or project-directory skeletons. This interpretation is consistent with
the current `TemplatePreview`, template-bundle contracts, and the frozen legacy
behavior in which custom video templates were created by copying or authoring
HTML templates.

## 2. Product and Architecture Constraints

- Product-facing copy uses `onePix` and `一素` exactly.
- JSON records are the source of truth for project-template heads and immutable
  template versions.
- Built-in bundles remain immutable, verified release resources.
- The legacy source tree remains read-only and is never bundled or invoked.
- Renderer code receives no Node.js, filesystem, provider-secret, FFmpeg, or
  arbitrary IPC capability.
- Template management cannot bypass the deterministic render and Pipeline
  kernel. Every template used by a task is pinned by `id`, `version`, and
  `digest`.
- Domain, application, and template-management contracts do not depend on
  Electron, React, provider SDKs, or concrete storage.
- Runtime schemas are strict and versioned with Zod.
- Runtime behavior is developed test-first.

## 3. Existing System Assessment

The current repository already provides:

- an `ImmutableTemplateCatalog` and `ImmutableTemplateBundleLoader` for verified
  packaged bundles;
- strict `TemplateSummary`, `TemplateBundleRef`, and preview IPC contracts;
- an isolated RenderWindow that rejects active HTML, event attributes, unsafe
  field bindings, redirects, and ungranted resources;
- a read-only template catalog/parameter editor/preview surface;
- project records, project-aware task workspaces, project output policy, and an
  atomic workspace reducer;
- a fixed bottom navigation for Memory, Knowledge, Skills, and Settings;
- project and task inline rename behavior and action menus;
- real-Electron layout checks at 390, 759, 900, and 1280 pixel widths.

It does not currently provide:

- a writable project-template record or storage root;
- custom immutable template snapshots;
- template create, copy, read-detail, update, or delete IPC operations;
- project scoping in template catalog queries;
- a visible template-management navigation item;
- an atomic "new task for this project" transition;
- geometry assertions for rename mode or collision-safe row action menus.

The project rename defect is caused by `.inline-rename` spanning columns
`1 / -1` while the project expand button still occupies the first grid cell.
CSS Grid places the editor on a second row, producing an oversized row and an
editor/action composition that is disproportionate at the 184-220 pixel
sidebar widths. Existing tests verify behavior and broad document overflow, but
do not measure this state.

## 4. Considered Approaches

### 4.1 Selected: editable project heads plus immutable snapshots

Each editable project template has one mutable JSON head and one or more
immutable, content-addressed bundle snapshots. Create, copy, and update compile
an immutable snapshot before atomically publishing the new head. Tasks and
previews use the pinned snapshot reference.

Advantages:

- old tasks remain reproducible after a template is edited or deleted;
- built-in and custom bundles share one verified render path;
- projects can be moved or temporarily unavailable without losing their
  template metadata;
- optimistic revisions and atomic publication fit existing onePix patterns.

Cost: this introduces a small template-management service and a composite
catalog/loader rather than treating source files as the database.

### 4.2 Rejected: edit files inside each project directory

This is superficially simple, but project relocation, unavailable folders,
partial writes, symlinks, and arbitrary Renderer filesystem access make it
unreliable. It also cannot preserve the exact template used by an older task
without duplicating a versioning system inside every project.

### 4.3 Rejected: global mutable templates with project labels

A single global custom-template library is easier to query, but project labels
do not enforce ownership and make deletion, naming, and project removal
ambiguous. It does not satisfy the requested project-template semantics.

## 5. Project Template Model

### 5.1 Editable head

`ProjectTemplateRecordV1` is a strict JSON record with:

- `schema_version: 1`;
- stable `template_id` generated by onePix;
- owning `project_id`;
- `display_name`;
- `category: "static" | "image" | "video"`;
- `canvas: { width, height, dpr: 1 }`;
- editable `entry_html` and `variant_css` source;
- bounded parameter declarations and Agent metadata;
- `current_bundle: { id, version, digest }`;
- positive integer `revision` for optimistic concurrency;
- ISO `created_at` and `updated_at` values.

The public template ID follows the existing bundle convention and is generated
as `onepix.<width>x<height>.custom-<stable-id>`. Users edit the display name,
not the bundle ID. Versions start at `1.0.0`; each successful update increments
the patch component exactly once.

Source limits are enforced before compilation. HTML and CSS each have explicit
byte ceilings, parameter names and counts are bounded, canvas dimensions must
match supported render limits, and strings reject invalid Unicode and unsafe
record shapes. The first-release limits are 128 KiB UTF-8 each for HTML and
CSS, 64 scalar parameters, 120 Unicode scalar values for the display name, and
the three reviewed canvases `1080x1920`, `1920x1080`, and `1080x1080`.
Category and canvas are selected during create/copy and become immutable because
canvas is part of the public bundle ID; changing either requires copying to a
new template. These limits are contract constants rather than UI-only rules.

### 5.2 Immutable snapshot

A published custom bundle uses the existing `TemplateBundleManifestV1` and blob
verification rules. The compiler combines:

- the editable entry HTML;
- the editable variant CSS;
- reviewed onePix base CSS and fonts;
- copied support files/assets when the record originated from a built-in or
  another project template;
- a computed file inventory, hashes, manifest digest, and semantic version.

Manual creation begins with a safe starter that uses the current
`data-onepix-field` binding contract. Static starters need no media resource.
Image and video starters use a reviewed, bundled onePix placeholder asset and
the existing category/capability metadata, so they can be previewed without an
unavailable resource grant. They cannot load a network URL. Arbitrary local
asset upload, JavaScript, iframe, SVG, plugin, and remote resource authoring are
outside this release.

The existing isolated RenderWindow remains authoritative for runtime safety.
Compilation does not weaken its active-element, attribute, content-type,
resource-grant, CSP, or deterministic-layout checks.

### 5.3 Delete and retention semantics

Delete removes the editable head from the project's active catalog. It does
not delete a built-in template and never removes immutable snapshots still
reachable from task artifacts or history. Consequently:

- the template disappears from future project creation choices;
- existing tasks continue to render or resume with their pinned bundle;
- deleting a project removes its template heads from active navigation but
  preserves referenced snapshots;
- unreferenced snapshot garbage collection is not part of this change.

## 6. Service and Storage Boundaries

Add a focused template-management unit with domain-facing ports:

- `ProjectTemplateRepository` reads and atomically publishes versioned heads;
- `ProjectTemplateSnapshotStore` writes and loads immutable manifests/blobs;
- `ProjectTemplateCompiler` validates source and builds bundle snapshots;
- `ProjectTemplateService` implements list, get, create, copy, update, and
  delete with project ownership and optimistic revision checks.

Concrete JSON and snapshot storage lives in `@onepix/persistence` under the
onePix-managed application-data root, not under a user-selected project folder.
Paths never cross an IPC boundary. Atomic create/update follows the repository's
existing create-only and replace-with-revision patterns.

A `CompositeTemplateCatalog` and `CompositeTemplateBundleLoader` route reads to
either packaged built-ins or published custom snapshots. Main and Utility
processes receive the same bounded roots and use the same identity rules. Main
owns mutation; Utility only loads pinned snapshots for deterministic work.

Catalog caching must be scope-aware and invalidated after a successful
mutation. A failed mutation does not alter the visible catalog or published
head.

## 7. IPC and Preload API

Add strict channels and expose only typed methods through `window.onePix`:

- `template:list` accepts an optional `project_id` and returns built-ins plus
  that project's active custom templates;
- `template:get` returns editable detail only for a project-owned template;
- `template:create` creates a manual project template at version `1.0.0`;
- `template:copy` copies a pinned built-in or custom source into a target
  project with a new template identity;
- `template:update` requires `expected_revision` and publishes the next patch
  version;
- `template:delete` requires `expected_revision` and removes only the active
  head;
- `template:preview` continues to accept a pinned bundle reference and uses the
  existing verified preview path.

Catalog summaries expose origin (`builtin` or `project`), editability,
ownership, revision when applicable, and the existing render summary. They do
not expose source paths, manifest paths, blob paths, or file bytes. Template
detail exposes only the bounded editable source and metadata needed by the
editor.

Expected failures use stable error codes for invalid source, duplicate display
name within a project, missing project, missing template, stale revision,
forbidden built-in mutation, unavailable snapshot, and preview failure. The
Renderer maps these codes to localized, actionable messages.

The exact codes are `PROJECT_TEMPLATE_INVALID_SOURCE`,
`PROJECT_TEMPLATE_NAME_CONFLICT`, `PROJECT_TEMPLATE_PROJECT_NOT_FOUND`,
`PROJECT_TEMPLATE_NOT_FOUND`, `PROJECT_TEMPLATE_REVISION_CONFLICT`,
`PROJECT_TEMPLATE_BUILTIN_READ_ONLY`, `PROJECT_TEMPLATE_SNAPSHOT_UNAVAILABLE`,
and `PROJECT_TEMPLATE_PREVIEW_UNAVAILABLE`.

## 8. Template Workbench UX

### 8.1 Navigation

The pinned bottom navigation order becomes exactly:

```text
模板
记忆
知识库
技能库
设置
```

`模板` uses the existing template destination and appears immediately above
`记忆`. Selection preserves the workspace shell. On compact/medium layouts it
follows the existing drawer behavior rather than creating a new navigation
system.

### 8.2 Catalog and project scope

The center workbench contains:

- a compact heading and project selector;
- search and `全部 | 内置 | 当前项目` filters;
- a bounded list/grid of template summaries;
- primary `手动创建` and secondary `复制` actions;
- empty, loading, retry, and no-project states.

The selected project is derived in this order: the currently selected/new-task
project when available, otherwise the first available project, otherwise no
project. With no project, built-ins remain readable but create/copy are disabled
and the page explains how to create a project.

Workspace state keeps an optional template-project selection. Navigation to a
project/task or project selection in New Task refreshes it; entering Templates
uses it as the initial scope. An explicit project change in the workbench
updates it, and project removal clears it. This avoids losing project context
when the destination changes to `{ kind: "templates" }`. New Task's scoped API
injects its current `project_id` into every template catalog request, so direct
creation lists built-ins plus only the selected project's templates.

Built-ins are read-only. Selecting `编辑` on a built-in is represented as
`复制到项目`, never as an in-place mutation. A project template exposes view,
edit, copy, delete, preview, and `用于创作`.

### 8.3 Create, copy, edit, and delete

Manual creation opens a compact editor with display name, category, canvas,
parameter metadata, HTML, and CSS. The form starts from a safe source template
and validates source limits before submit.

Copy asks for target project and new display name. It preserves the selected
source bundle's support files and editable HTML/CSS, creates a new identity at
`1.0.0`, then opens the new template.

Edit loads the current source and revision. `保存并预览` publishes one new
version and selects it in the existing verified preview. A validation or
revision conflict preserves the draft and focus. The conflict UI offers reload
or an explicit retry against the newest revision; it never silently overwrites.

Delete always uses a confirmation dialog. Copy states that prior tasks remain
reproducible. On success, focus returns to the nearest catalog item or the
catalog heading.

The right context panel continues to own the visual preview. The center column
does not duplicate a second large preview.

## 9. Project Quick New Task

Each real project row becomes:

```text
expand | project name | plus | more
```

The `Plus` button is 30 by 30 pixels, uses an accessible label and title such as
`在春季新品中新建任务`, and is disabled while another creation workflow locks
navigation. The system `其他` group has no plus action because it does not
represent a project.

Clicking the button dispatches one atomic reducer action,
`new-task.started-for-project`. The action carries `project_id`, project
availability, and the localized default `display_title`; the reducer does not
read localization or project collections. It:

- discards the previous unlocked draft;
- sets the default title to the localized new-task title;
- sets `project_id` to the selected project;
- selects project output for an available project, otherwise global output
  while retaining the project selection and warning;
- clears lock and reconfirmation state;
- closes drawers;
- navigates to `{ kind: "new-task" }` and updates the task hash.

If the draft is locked, the action is a no-op. The corresponding plus button is
already disabled while the workflow lock is active.

Using one action prevents an intermediate render in which a stale title,
output policy, or prior project can leak into the new task.

## 10. Rename Repair and UI Audit

### 10.1 Project rename

Rename remains inline and single-row. The expand column stays fixed while the
editor occupies the name/action columns. In rename mode the ordinary plus/more
actions are replaced by compact save/cancel buttons.

Required geometry at the minimum 184 pixel sidebar width:

- row height remains one 32 pixel control row;
- no element extends beyond the sidebar content box;
- the input uses `minmax(0, 1fr)`, `min-width: 0`, and `max-width: 100%`;
- save/cancel controls are fixed 28-30 pixel squares;
- long text scrolls inside the input rather than widening the grid;
- project and task rename share one bounded component but may use different
  outer grid placement.

### 10.2 Audit standard

Audit all Renderer inputs, selects, textareas, segmented controls, icon buttons,
toolbars, dialogs, and inline action rows. Changes remain visual/interaction
repairs; this is not a redesign of unrelated workflows.

The audit applies these rules:

- compact rows and icon actions use the existing 30-32 pixel rhythm;
- ordinary form controls use one shared 34-36 pixel rhythm except intentional
  touch targets at compact breakpoints;
- controls in a grid or flex row use `min-width: 0` and cannot impose an
  unbounded intrinsic width;
- full-width fields include border/padding in their declared width;
- long localized labels wrap or truncate deliberately; they do not enlarge a
  panel or overlap adjacent actions;
- dialogs have viewport-bounded width and height, with internal scrolling;
- row menus render in an anchored overlay layer with viewport collision checks
  and cannot be clipped by the project scroll region;
- hover, disabled, focus-visible, danger, loading, and selected states use the
  same visual language in light and dark themes;
- no primary operation is hidden below a preventable oversized control block.

The initial targeted surfaces are project/task rows, create-project and
confirmation dialogs, the new-task context header, template controls, Library
forms, History toolbar, and Provider settings. Further edits are made only when
the geometry audit demonstrates a concrete inconsistency.

## 11. Responsive and Accessibility Behavior

Acceptance covers 390x844, 759x900, 900x800, and 1280x800 viewports. Wide mode
retains the 184-360 pixel resizable sidebar and 640 pixel center minimum.
Medium and compact modes use the existing drawers and must not leave hidden
fixed-width controls in document flow.

All new icon buttons have accessible names, titles, visible focus, and at least
the existing compact hit target. Menus and dialogs support Escape and focus
return. Forms associate labels and errors with controls, preserve drafts on
failure, and announce async loading/error/success states without moving focus
unexpectedly. Keyboard users can complete template CRUD and project quick
creation without pointer-only interactions.

## 12. Error and Recovery Rules

- A project removed while the template workbench is open returns to the next
  available project or the no-project state.
- An unavailable project can still display its app-owned templates, but task
  creation follows the existing unavailable-project warning/output rules.
- A stale update/delete is rejected before any snapshot or head publication.
- A compiler or snapshot write failure leaves the prior head and catalog
  unchanged.
- A successful snapshot followed by a failed head publication is unreachable
  from the active catalog and can be cleaned as an unreferenced candidate later.
- A custom snapshot missing or failing verification is not substituted by a
  similarly named bundle; the request fails with an actionable error.
- Catalog and preview retry operations retain project/filter selection.

## 13. Testing and Verification

Implementation follows red-green-refactor. Tests must cover observable behavior,
not source-text presence or mocked component output.

### 13.1 Contracts and services

- Zod round trips and rejection cases for all new records and IPC requests;
- create, copy, get, list, update, delete, duplicate-name, stale-revision, and
  project-ownership behavior;
- semantic version and digest changes on update;
- failed compilation/publication atomicity;
- delete hides the active head while a pinned prior snapshot still loads;
- composite catalog identity collision and routing rules;
- malicious path, symlink, active HTML, remote URL, oversize source, and invalid
  field-binding rejection.

### 13.2 Desktop boundaries

- IPC handler sender validation and response parsing;
- preload exposes only the declared template methods;
- Main and Utility resolve the same published custom snapshot;
- mutation invalidates only the affected project catalog scope;
- packaged built-ins remain immutable and release checks remain unchanged.

### 13.3 Renderer behavior

- `模板` appears directly above `记忆` and navigates to the manager;
- project scoping, filters, empty/error states, draft preservation, focus return,
  and all CRUD flows;
- copying a built-in creates an editable project template;
- `用于创作` hands the pinned custom summary to the current task flow;
- project plus resets the draft and selects the correct project/output policy;
- other group has no plus action;
- rename remains one row and bounded at minimum sidebar width;
- row menu placement is visible at scroll-region edges.

### 13.4 Fresh completion evidence

Before completion, run:

- focused contract/service/persistence/IPC/Renderer tests;
- the full typecheck;
- the full test suite;
- the desktop production build;
- real-Electron layout checks at all four supported viewport fixtures;
- light/dark visual inspection of template management, project quick creation,
  rename mode, dialogs, Library forms, History toolbar, and Provider settings;
- a requirement-by-requirement completion audit against this specification.

## 14. Out of Scope

- task-parameter preset templates or project-directory skeletons;
- global mutable templates without a project owner;
- arbitrary asset/font upload, template import/export, or marketplace sync;
- drag-and-drop visual template design;
- JavaScript or remote-network execution inside a template;
- destructive deletion of immutable snapshots referenced by tasks;
- any modification, packaging, or invocation of the legacy runtime.
