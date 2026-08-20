# onePix Project Workspace UI Design

**Date:** 2026-08-12

**Status:** Approved through visual iterations A and V2-V5

**Scope:** UI and supporting project-workspace capabilities; no implementation in this design stage

## 1. Goal

Replace the current vertically stacked Renderer document with a compact desktop
workspace that keeps the main task flow within one or two visible screens. The
workspace must make projects, tasks, creation controls, and relevant files easy
to locate without turning buttons, fields, or navigation rows into oversized
surfaces.

The approved design uses three functional regions. On wide screens, the two
region dividers are user-resizable without changing the central task flow:

```text
fixed Project sidebar -> adaptive Task workspace -> adaptive File/context panel
```

Projects are created from user-selected folders. A new task can belong to one
project or remain unassigned. The project choice determines the available file
context and output-location choices; it does not change or bypass the existing
Agent and deterministic Pipeline boundaries.

## 2. Existing Capability Assessment

The current Renderer already provides:

- Agent-assisted planning with document import, review, approval, and task start;
- direct Script, Asset, Digital Human, Image-to-Video, Action Transfer, and Batch
  creation;
- task and batch activity, cancellation, resume, warnings, and result playback;
- template selection, parameter editing, preview, and handoff to Quick Create;
- history search, filtering, detail, frame preview, save, export, import, and
  deletion;
- Provider configuration, language preference, update state, and Utility health.

The current Renderer does not provide:

- a persisted project model;
- folder-based project creation;
- project-to-task membership;
- a safe project directory index or project file tree;
- project-aware output destinations;
- project and task rename controls;
- project removal;
- configuration UI for local Memory, Knowledge, and Skill libraries;
- a light, dark, and system theme preference.

The approved UI includes these missing project capabilities. They are explicit
implementation scope rather than visual placeholders.

## 3. Approved Information Architecture

### 3.1 Top bar

The top bar is 48 px high and contains:

- the onePix / 一素 brand;
- the current location, normally `新任务` or the selected task title;
- Utility health with a compact retry affordance when unhealthy;
- only globally relevant actions.

The `打开文件夹` command is not in the global top bar. It is an icon button
anchored to the right of the File panel title.

### 3.2 Left sidebar

The wide-screen sidebar is approximately 220 px and uses this vertical layout:

```text
+ 新任务                    fixed

项目                         scroll region begins
  春季新品              ···
    品牌短片 v2         ···
    产品口播            ···
  品牌日常              ···
  课程宣传              ···
  其他
    临时口播测试        ···
    动作迁移测试        ···
                              scroll region ends

记忆                          fixed bottom configuration navigation
知识库
技能库
设置
```

The project region receives all remaining height and scrolls independently.
The bottom configuration navigation is a vertical list, remains pinned to the
bottom, and has no `配置` region title.

The bottom item order is exactly `记忆`, `知识库`, `技能库`, `设置`. `技能库`
is the Simplified Chinese product label for Skills. Selecting any item keeps
the shell in place, opens the collection or settings list in the central
workspace, and uses the right panel for detail editing or current status.

`项目` has a compact add button. Choosing it starts folder-based project
creation. Each real project and each task has a `MoreHorizontal` button on its
right edge. The system-defined `其他` group is not renameable or removable and
therefore has no management menu.

`其他` replaces the former `全部历史` navigation item. It is the scrollable
group for tasks whose `project_id` is absent or no longer resolves to a current
project. Imported legacy history also enters this group unless the user later
assigns it to a project.

Selecting a project or `其他` opens its task list in the central workspace.
Selecting a task opens the current History detail experience in the central
workspace while retaining the project sidebar. Group task lists reuse the
existing History search, status and Pipeline filters, sorting, import, export,
save, and detail actions within the selected group. Legacy import is initiated
from `其他` because imported tasks have no project membership.

### 3.3 Central workspace

The central region is flexible, has a minimum useful width of 640 px, and owns
its own vertical scrolling. The primary entry is named `新任务`, not
`创作工作台`.

New Task contains, in order:

1. a compact `智能 | 手动` mode control;
2. an optional project selector;
3. an output destination selector;
4. the relevant creation-type selector;
5. the Agent composer or current direct-creation form;
6. inline plan review, activity, and result states.

The direct creation selector retains all six existing modes. Controls should be
30-36 px high, use concise labels, and place infrequently changed values behind
one `高级参数` disclosure.

When a task is selected, a compact sticky status row appears at the top of the
central workspace. It shows the task title and its currently resolving project
display name, or `其他` when the task has no resolving project. The same row
shows a bounded resource-usage projection:

- generation request count;
- input and output tokens;
- first-response latency;
- cumulative active execution duration;
- cache hit rate.

Generation request count means model or media generation invocations and does
not count transport retries or asynchronous status polling. First-response
latency is measured from the first outbound generation request in the task to
the first validated Provider response. Active execution duration is the sum of
monotonic Agent and Pipeline running intervals; it pauses while awaiting a new
user message, explicit approval, or another user decision, and never derives
from wall-clock task age. Cache hit rate uses `hits / eligible lookups` only
when the Provider or reviewed local cache reports both values. Missing or
partially reported values render as `—` or an explicitly marked lower bound,
never as a fabricated zero. Raw Provider payloads, model prompts, credentials,
pricing, paths, and request identifiers are not part of the projection.

The row uses concise value chips with accessible full labels and tooltips. It
may wrap once on narrow central widths, but it must not turn into an oversized
card or push the primary task content beyond the two-screen interaction goal.

### 3.4 Resizable region boundaries

At widths of 1100 px and above, the sidebar/central and central/File borders are
interactive separators. Pointer drag, touch drag, and keyboard Arrow keys
change the adjacent panel width while preserving a central minimum width of
640 px. The sidebar is constrained to 184-360 px and the File panel to
220-480 px. Holding Shift with an Arrow key uses a larger step. Each separator
uses `role="separator"`, exposes its orientation and current/minimum/maximum
values, has a visible focus style, and supports a reset to the default
220/260 px widths.

The two widths are stored as an ordinary local UI preference and restored after
restart. Values are clamped again against the current viewport before use, so a
saved large panel can never hide the central workspace or cause document-level
horizontal overflow. Medium and compact layouts use their existing drawers;
their in-flow separators are absent and do not create an invisible drag target.

### 3.5 Right file/context panel

The wide-screen panel is approximately 260 px and changes with the current
workspace context:

- selected project: `项目文件` tree, preview, and reference actions;
- no project: `全局文件` rooted in the onePix global workspace;
- template: template preview;
- history task: result and frame preview;
- settings: Provider or operation status relevant to the selected setting.

The File panel title row contains, on its right edge:

1. an icon-only `FolderOpen` button with `aria-label`, `title`, and tooltip;
2. the panel collapse button.

Clicking a supported file shows a safe preview and metadata. `引用到当前任务`
explicitly adds the file to Agent context or a compatible direct-creation
input. Merely indexing a project directory does not send every file's contents
to a model or Pipeline.

## 4. New Task Context Rules

### 4.1 Project selected

When a project is selected:

- the File panel indexes and displays that project's bound directory;
- the project file index is available for browsing and explicit reference;
- the task receives the selected `project_id`;
- the output selector offers `项目目录 / 生成结果` and `全局空间`;
- the recommended default is `项目目录 / 生成结果`;
- the completed task appears below the selected project in the sidebar.

Output inside a project is confined to one managed `生成结果` subdirectory.
The recommended default remains `项目目录 / 生成结果`; choosing it does not give
the Renderer a filesystem capability. The UI sends only the immutable project
identity and output policy. It does not accept an arbitrary caller-controlled
output path, native-helper path, environment override, or recovery instruction.

### 4.2 Project left empty

When no project is selected:

- the task uses the onePix global workspace as its working context;
- the right panel title becomes `全局文件`;
- output is stored in the global output space;
- the output destination control is fixed to that global space;
- the completed task appears under `其他`.

The user can change the optional project before planning or starting. Once an
Agent plan or direct task has started, project membership and the resolved
output destination are immutable for that run.

## 5. Folder-based Project Creation

The creation flow stays within two interaction levels:

1. Click the add button beside `项目`.
2. Choose a folder in the trusted native folder picker, confirm the derived or
   edited display name, then choose `创建并打开`.

Creating a project:

- binds one canonical folder root to a new project ID;
- creates one repository-owned versioned project JSON record;
- does not move, rename, copy, or delete existing user files;
- creates a lazy, bounded directory index;
- opens the project in the main workspace;
- remembers enough trusted location information to reopen it after restart.

If the folder is moved, removed, or becomes inaccessible, the project remains
visible with a closed `目录不可用` state and offers `重新定位` or `移除项目`.

## 6. Management Menus

Project and task rows use one `MoreHorizontal` button. Its popover is a compact
horizontal pair of icon-only buttons:

- `Pencil`: rename;
- `Trash2`: delete or remove.

Visible text is not placed inside the popover. Each icon button must have an
accessible label, `title`, visible keyboard focus, and a tooltip on hover or
focus. `Trash2` uses the danger color and always opens a confirmation step.

Project rename changes only the onePix display name. It never renames the
bound folder. Project deletion means `从 onePix 移除项目`; it never deletes the
folder or any user file. Tasks formerly grouped under a removed project appear
under `其他` because their project reference no longer resolves.

Task rename changes the display title without changing the task ID or artifact
links. Task deletion reuses the History deletion behavior. A running task must
be cancelled and reach a deletable state before `Trash2` is enabled.

## 7. Configuration Libraries

### 7.1 Memory (`记忆`)

Memory is the local, inspectable store for durable Agent-assisted creation
facts. It includes user preferences, project decisions, approved creative
constraints, and bounded summaries of useful creation experience. It never
stores raw Provider responses, complete prompts, credentials, signed URLs, or
unreviewed diagnostic payloads.

The Memory page provides:

- search, scope, origin, and update-time filters;
- global and project-scoped records;
- name, content, scope, origin, created time, and updated time;
- compact Pencil and Trash2 actions;
- one right-side detail editor;
- explicit `人工添加`, `Agent 添加`, and `Agent 更新` origin labels.

Humans can create, read, update, and delete records. An Agent can perform the
same operations only through typed Memory management tools above the
deterministic kernel. Agent writes are bounded and audited; destructive Agent
operations require an approval point. All changes retain actor, timestamp,
previous digest, and resulting digest metadata.

### 7.2 Knowledge (`知识库`)

Knowledge contains versioned document collections used by retrieval during
creation. onePix ships a small set of default Knowledge collections and allows
global or project-local collections. Retrieval returns bounded cited chunks;
the existence of a collection does not automatically inject all content into
an Agent request.

Humans and Agents can create, read, update, and delete local collections and
documents through typed, audited operations. Packaged defaults remain
immutable. Editing a default creates a local versioned override; deleting one
disables the local projection without modifying the packaged source. A user can
restore the packaged default at any time.

### 7.3 Skill library (`技能库`)

`技能库` is the UI for general, declarative, versioned Skills. It lists built-in
and local Skills, compatible Pipelines, permitted Tools, retrieval scopes,
status, version, and validation results.

Humans and Agents can create, read, update, and delete Skill drafts through
typed, audited operations. Built-in Skills are immutable and use the same local
fork/override behavior as default Knowledge. A draft cannot become active until
its schema, Tool allowlist, Pipeline compatibility, approval policy, and
security boundaries validate. Agent-authored activation and all destructive
Agent changes require explicit human approval. A Skill remains declarative data
and cannot contain executable Node.js, filesystem authority, credentials, or a
second Pipeline execution path.

### 7.4 General settings (`设置`)

Settings contains software-wide preferences only:

- UI language;
- theme: System, Light, or Dark;
- model and media Provider profiles;
- update status and update actions;
- other ordinary application preferences that are not project data.

Provider credentials continue through the existing credential bridge and are
never rendered back to the UI. Theme changes apply immediately, persist as an
ordinary setting, follow the operating system when set to System, and do not
change generated media or template rendering.

### 7.5 Configuration page layout

All three libraries use the same dense management layout: compact heading and
New action, search and filters, list or table in the central workspace, and a
right-side detail editor. Icon-only row actions use accessible labels and
tooltips. Empty, loading, validation, approval, and conflict states remain
inside the active collection surface.

Across all three libraries, an Agent delete or replacement of an active local
version creates an explicit human approval point. Agent reads and bounded draft
upserts remain available without bypassing scope, revision, or audit checks.

## 8. Visual System

The approved visual direction is a quiet, neutral desktop tool with paired
Light and Dark themes:

- Light uses a page background near `#eef1ee` and white working surfaces;
- Dark uses a near-black neutral shell, dark-gray working surfaces, and
  accessible light text without changing accent meaning;
- restrained teal accent near `#1f756b`;
- theme-appropriate neutral text and low-contrast borders;
- no gradients, decorative hero content, or oversized cards;
- 6-10 px radii depending on control size;
- 30-36 px ordinary controls and 44-48 px top-level bars;
- icon-only actions only where the icon is conventional and a tooltip exists;
- one visible primary action per active surface.

Project, central, and File regions use theme tokens and borders rather than
heavy shadows. Menus and transient drawers may use a small shadow to indicate
elevation. System theme follows the operating-system color-scheme change at
runtime; Light and Dark remain fixed until the user changes the preference.

## 9. Responsive Behavior

The layout has three explicit states:

- **1100 px and wider:** sidebar, central workspace, and File panel are all
  visible, and both in-flow borders can be resized within their bounds.
- **760-1099 px:** the sidebar remains visible; the File panel becomes a
  right-side drawer opened by a compact file button.
- **Below 760 px:** the central workspace is primary; Projects and Files become
  separate one-click overlay drawers. They never open simultaneously.

Each drawer traps focus, closes with Escape, restores focus to its trigger, and
does not cause horizontal document overflow. This keeps any primary operation
within two visible screens or one drawer transition.

## 10. Component Boundaries

The implementation should introduce focused Renderer units rather than adding
all state to `App.tsx`:

- `WorkspaceShell`: responsive three-region layout and drawer ownership;
- `WorkspaceResizeHandle`: accessible pointer, touch, and keyboard resizing;
- `TaskResourceStatus`: selected task/project identity and bounded usage facts;
- `ProjectSidebar`: fixed New Task entry, scroll ownership, and bottom nav;
- `ProjectTree`: project and task grouping, including the virtual Other group;
- `ProjectActionMenu` and `TaskActionMenu`: icon actions and confirmations;
- `CreateProjectDialog`: native folder selection result and display-name form;
- `NewTaskWorkspace`: optional project, output destination, and current task
  surface;
- `WorkspaceContextPanel`: switches between project/global files, template
  preview, history preview, and settings status;
- `ProjectFileTree`: lazy file nodes, selection, preview, and reference actions;
- `ConfigurationNav`: pinned Memory, Knowledge, Skill library, and Settings
  destinations;
- `LibraryWorkbench`: shared list, filters, selection, and right-side editor
  frame without owning domain persistence;
- focused Memory, Knowledge, and Skill adapters that expose typed Renderer
  projections and management commands.

Existing task forms, Agent planning, Template preview, History detail, and
Settings editors remain focused feature components and are mounted into the new
shell. Domain, Pipeline, Agent, and model-port packages remain independent of
React and Electron.

## 11. Data and Security Architecture

Add a versioned project contract and repository-owned JSON persistence. The
trusted Main or Utility side retains canonical roots; Renderer projections do
not grant filesystem access.

Conceptually:

```ts
interface ProjectRecordV1 {
  readonly schema_version: 1;
  readonly project_id: string;
  readonly display_name: string;
  readonly root_path: string; // trusted persistence only
  readonly created_at: string;
  readonly updated_at: string;
}

interface RendererProjectSummaryV1 {
  readonly project_id: string;
  readonly display_name: string;
  readonly availability: "available" | "missing" | "unreadable";
}
```

The next versioned Zod task-artifact schema adds an optional `project_id`, while
readers continue to accept existing artifacts without it. Project-less legacy
artifacts remain valid. JSON task artifacts stay the runtime source of truth.

The Renderer receives only bounded project summaries, relative file labels,
opaque resource IDs, supported media metadata, and safe application URLs. It
does not receive Node.js, generic IPC, raw directory handles, provider secrets,
or unrestricted path operations.

For project output, Utility validates the immutable workspace, current project
revision, ordered repository artifacts, byte/digest bounds, and an append-only
publication intent before invoking the verified packaged `onepix-fs-guard`.
The native helper holds the same cross-process project lease used by relocation
and removal, anchors traversal to opened directory handles, rejects links and
unexpected types, builds in one of 32 exclusive private slots, and makes the
complete tree visible only through the platform's atomic no-replace directory
rename. An existing task directory is never overwritten or removed. Global
output does not invoke the helper.

Ambiguous, timed-out, identity-mismatched, or failed staging becomes a bounded
retained maintenance condition. A later task run never adopts it by name or
manifest and never recursively deletes it automatically. The Renderer receives
only a closed warning and a folder-open action for the already-bound project;
it receives neither the retained path nor deletion authority. This boundary
protects against accidental concurrency, stale onePix processes, ordinary
replacement races, filesystem redirection, and untrusted Renderer/model input.
It does not claim to defeat a continuously hostile same-operating-system-user
process that changes directory entries at every syscall boundary.

Task resource usage is persisted and projected as strict aggregate counters and
durations. Token totals retain whether reporting is complete, partial, or not
applicable. Cache counters retain an explicit eligible denominator. The
Renderer never calculates these values from raw Provider responses and never
receives transport request IDs or Provider diagnostics.

The project index must:

- resolve and confine every node below the canonical root;
- reject traversal, symlink escape, device files, and oversized scans;
- page or lazily expand large directories;
- ignore onePix private metadata and unsupported hidden files by policy;
- authorize preview and task reference through opaque IDs;
- treat the folder-open command as one closed Main operation for the bound root.

Agent context still enters through the existing planning coordinator. Selecting
a project supplies a project scope and available resource metadata; it does not
allow the Agent to read arbitrary files or bypass explicit plan approval.

Memory, Knowledge, and Skill mutations also stay above the deterministic
Pipeline kernel. They use versioned Zod contracts, canonical local JSON or the
existing bounded stores, atomic persistence, actor identity, revision checks,
and audit records. Agent callers receive narrow management Tools, never storage
adapters or unrestricted filesystem access. Built-in Knowledge and Skills are
addressed by immutable package identity plus local override identity.

## 12. State and Data Flow

```text
New Task
  -> optional project selection
     -> load bounded project summary and file-root projection
     -> choose project or global output policy
  -> Direct or Agent input
  -> explicit file references become typed resources/context documents
  -> existing prepare/plan/start path
  -> immutable task project_id + output policy
  -> existing task activity and History persistence
  -> on completed project output, buffer the terminal event
     -> append exact prepared publication intent
     -> verified native guard acquires project lease and revalidates revision
     -> stream bounded artifacts into one exclusive retained-capable slot
     -> atomic no-replace publish or closed retained/conflict failure
     -> append exact committed/retained intent before releasing the permit
  -> publish exactly one durable terminal task event
  -> sidebar groups task below project, or below Other
```

Project relocation and removal hold the native cross-process lease, re-read the
project revision, and perform a fresh keepalive-backed liveness fence directly
before the repository mutation. The fence is observational rather than an OS
transaction around the TypeScript repository call. File tree expansion and
preview requests retain their generation guards, are cancellable, and are keyed
by project revision plus opaque resource ID.

Configuration library flow is:

```text
Human UI or approved Agent management Tool
  -> strict CRUD request + expected revision
  -> Memory, Knowledge, or Skill application service
  -> schema, scope, policy, and approval validation
  -> atomic local persistence + immutable audit event
  -> updated bounded Renderer projection
  -> later Agent context assembly retrieves only selected scopes and citations
```

## 13. Error and Empty States

- No projects: show one short explanation and the Project add button; New Task
  still works in global space.
- Empty project folder: show an empty tree and keep task creation available.
- Missing or unreadable root: retain the project, disable project file and
  project-output actions, and offer relocate or remove.
- Scan or preview failure: contain the error inside the File panel with Retry;
  do not disable unrelated task inputs.
- Project removed during draft: reset the draft to global space and require the
  user to reconfirm the output destination.
- Project becomes unavailable after start: the immutable running task follows
  its resolved workspace and reports an ordinary task failure if the output can
  no longer be written.
- Project output conflict or unsupported filesystem: fail task finalization with
  one sanitized error; never overwrite the target or switch to global output.
- Retained publication: show a bounded maintenance warning and the closed
  folder-open action; never expose a staging path or offer automatic recursive
  cleanup from Renderer state.
- Name conflict: keep the rename field active and show one inline error.
- Project removal: confirmation states that disk files are preserved and that
  its tasks will move to Other.
- Task deletion: confirmation names the task and explains whether retained
  media is also removed under existing History policy.
- Utility unavailable: browsing remains available; creation actions are
  disabled with a top-bar retry.
- Library revision conflict: keep the user's draft, load the newer revision,
  and require an explicit retry or merge instead of silently overwriting.
- Invalid Skill: keep it as a draft, show validation issues, and prevent
  activation without disabling other Skills.
- Default Knowledge or Skill removal: create a reversible local disabled state;
  never modify packaged resources.
- Agent library mutation denied or unapproved: preserve current data and record
  a bounded audit outcome without exposing prompts or private content.
- Theme load or save failure: keep the last persisted theme and show one inline
  Settings notice.

## 14. Testing Strategy

Implementation follows test-first development.

Unit and contract tests cover:

- strict V1 project and IPC schemas;
- project JSON round-trip, atomic persistence, recovery, and malformed input;
- optional task `project_id` compatibility with existing task artifacts;
- root confinement, traversal and symlink rejection, paging, and scan bounds;
- global versus project output policy resolution;
- strict native protocol/sequence, opened-root confinement, cross-process lease,
  atomic no-replace publication, durable intent transitions, retained-slot
  capacity, helper lifecycle, and global-output no-spawn behavior;
- project removal without filesystem deletion;
- grouping unresolved and absent project IDs under Other;
- Memory, Knowledge, and Skill CRUD with revision, actor, scope, and audit data;
- default Knowledge and Skill copy-on-write, disable, and restore behavior;
- Agent mutation approval, denial, schema rejection, and destructive safeguards;
- deterministic cited retrieval from enabled default and local Knowledge;
- System, Light, and Dark theme resolution and persistence.

Renderer component and layout tests cover:

- pinned vertical configuration navigation and independently scrolling project
  region;
- New Task project selection and output-selector transitions;
- project/global File panel titles and FolderOpen action;
- icon-only menus, tooltip, accessible names, keyboard operation, and danger
  confirmation;
- project/task rename and removal states;
- existing Agent, six direct modes, template, history, and settings components
  mounted without behavioral regression;
- wide, medium, and compact drawer behavior with no horizontal overflow;
- both wide-layout separators under pointer, touch, keyboard, resize, restart,
  minimum-central-width, and reset scenarios;
- selected-task status identity, live and restored usage snapshots, partial or
  unavailable token/cache reporting, and active-duration pause/resume rules;
- pinned vertical `记忆`, `知识库`, `技能库`, `设置` order with no region title;
- library list/detail CRUD, origin labels, validation, conflicts, and approvals;
- immediate theme switching and compact controls in both Light and Dark themes.

Electron E2E covers:

1. create a project from a temporary folder and restore it after restart;
2. browse and preview a safe project file through the projected API;
3. create one project task with project output and one unassigned global task;
4. confirm sidebar grouping under the project and Other;
5. open the exact bound folder through the icon action;
6. rename and remove a project without changing or deleting the folder;
7. rename and delete a completed task through icon-only menus;
8. handle moved, missing, unreadable, large, and symlinked roots safely;
9. preserve current task, template, history, localization, Provider, update, and
   window-security flows;
10. create and edit Memory as both a human and an approved Agent caller;
11. retrieve cited default and local Knowledge during Agent planning;
12. draft, validate, approve, activate, and disable a local Skill;
13. switch System, Light, and Dark themes and restore the preference after
    restart.
14. resize both wide-layout borders, restart, restore clamped widths, and prove
    the 640 px central minimum plus medium/compact drawer fallback.
15. select running and completed tasks and verify task/project identity,
    request/token/latency/active-duration/cache metrics, including unavailable
    and partial-reporting states without exposing raw Provider data.
16. publish project output through the packaged native helper, preserve an
    existing target, surface retained-slot maintenance without a path, and prove
    global output never spawns the helper.

## 15. Acceptance Criteria

The design is implemented successfully when:

- the main wide layout exposes Projects, one task surface, and Files at once;
- both wide-layout borders can be dragged or keyboard-resized, persist their
  clamped widths, and never reduce the central workspace below 640 px;
- the project area receives remaining sidebar height and scrolls independently;
- Memory, Knowledge, Skill library, and Settings appear exactly as `记忆`,
  `知识库`, `技能库`, `设置`, pinned as a vertical bottom list without a region
  heading;
- humans and approved Agent management Tools can perform audited CRUD on local
  Memory, Knowledge, and Skill records;
- default Knowledge participates in cited retrieval and uses reversible local
  overrides rather than package mutation;
- Skill drafts cannot activate until validation and required approval pass;
- Settings owns language, System/Light/Dark theme, Providers, updates, and other
  software-wide preferences;
- New Task works with a selected project or in global space;
- project selection controls context and offers project/global output choices;
- project output remains the recommended project default and is committed only
  by one opened-root, cross-process-leased atomic no-replace native publication;
- retained or ambiguous staging is bounded and requires explicit maintenance,
  with no automatic adoption, recursive deletion, or silent global fallback;
- unassigned tasks appear under Other;
- FolderOpen is icon-only and anchored in the File panel header;
- project and task menus use MoreHorizontal plus icon-only Pencil and Trash2;
- a selected task shows its task/project identity and accurate bounded resource
  usage, with waiting-for-user time excluded and unsupported metrics shown as
  unavailable rather than zero;
- project removal never deletes the user's directory;
- all existing onePix creation and management capabilities remain reachable
  within two screens or one drawer transition;
- Renderer security boundaries and JSON task-artifact authority are preserved.
