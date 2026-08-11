# onePix Project Workspace UI Design

**Date:** 2026-08-12

**Status:** Approved through visual iterations A and V2-V4

**Scope:** UI and supporting project-workspace capabilities; no implementation in this design stage

## 1. Goal

Replace the current vertically stacked Renderer document with a compact desktop
workspace that keeps the main task flow within one or two visible screens. The
workspace must make projects, tasks, creation controls, and relevant files easy
to locate without turning buttons, fields, or navigation rows into oversized
surfaces.

The approved design uses three functional regions:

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
- project removal.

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

知识库                        fixed bottom configuration navigation
Skills
设置
```

The project region receives all remaining height and scrolls independently.
The bottom configuration navigation is a vertical list, remains pinned to the
bottom, and has no `配置` region title.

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

### 3.4 Right file/context panel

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
The UI does not accept an arbitrary caller-controlled output path.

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

## 7. Visual System

The approved visual direction is a quiet, light desktop tool:

- page background near `#eef1ee` and white working surfaces;
- restrained teal accent near `#1f756b`;
- dark neutral text and low-contrast borders;
- no gradients, decorative hero content, or oversized cards;
- 6-10 px radii depending on control size;
- 30-36 px ordinary controls and 44-48 px top-level bars;
- icon-only actions only where the icon is conventional and a tooltip exists;
- one visible primary action per active surface.

Project, central, and File regions use borders rather than heavy shadows. Menus
and transient drawers may use a small shadow to indicate elevation.

## 8. Responsive Behavior

The layout has three explicit states:

- **1100 px and wider:** sidebar, central workspace, and File panel are all
  visible.
- **760-1099 px:** the sidebar remains visible; the File panel becomes a
  right-side drawer opened by a compact file button.
- **Below 760 px:** the central workspace is primary; Projects and Files become
  separate one-click overlay drawers. They never open simultaneously.

Each drawer traps focus, closes with Escape, restores focus to its trigger, and
does not cause horizontal document overflow. This keeps any primary operation
within two visible screens or one drawer transition.

## 9. Component Boundaries

The implementation should introduce focused Renderer units rather than adding
all state to `App.tsx`:

- `WorkspaceShell`: responsive three-region layout and drawer ownership;
- `ProjectSidebar`: fixed New Task entry, scroll ownership, and bottom nav;
- `ProjectTree`: project and task grouping, including the virtual Other group;
- `ProjectActionMenu` and `TaskActionMenu`: icon actions and confirmations;
- `CreateProjectDialog`: native folder selection result and display-name form;
- `NewTaskWorkspace`: optional project, output destination, and current task
  surface;
- `WorkspaceContextPanel`: switches between project/global files, template
  preview, history preview, and settings status;
- `ProjectFileTree`: lazy file nodes, selection, preview, and reference actions.

Existing task forms, Agent planning, Template preview, History detail, and
Settings editors remain focused feature components and are mounted into the new
shell. Domain, Pipeline, Agent, and model-port packages remain independent of
React and Electron.

## 10. Data and Security Architecture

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

## 11. State and Data Flow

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
  -> sidebar groups task below project, or below Other
```

Project mutations use generation guards so stale scans, renames, or deletions
cannot replace newer state. File tree expansion and preview requests are
cancellable and keyed by project revision plus opaque resource ID.

## 12. Error and Empty States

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
- Name conflict: keep the rename field active and show one inline error.
- Project removal: confirmation states that disk files are preserved and that
  its tasks will move to Other.
- Task deletion: confirmation names the task and explains whether retained
  media is also removed under existing History policy.
- Utility unavailable: browsing remains available; creation actions are
  disabled with a top-bar retry.

## 13. Testing Strategy

Implementation follows test-first development.

Unit and contract tests cover:

- strict V1 project and IPC schemas;
- project JSON round-trip, atomic persistence, recovery, and malformed input;
- optional task `project_id` compatibility with existing task artifacts;
- root confinement, traversal and symlink rejection, paging, and scan bounds;
- global versus project output policy resolution;
- project removal without filesystem deletion;
- grouping unresolved and absent project IDs under Other.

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
- wide, medium, and compact drawer behavior with no horizontal overflow.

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
   window-security flows.

## 14. Acceptance Criteria

The design is implemented successfully when:

- the main wide layout exposes Projects, one task surface, and Files at once;
- the project area receives remaining sidebar height and scrolls independently;
- Knowledge Base, Skills, and Settings remain pinned as a vertical bottom list
  without a region heading;
- New Task works with a selected project or in global space;
- project selection controls context and offers project/global output choices;
- unassigned tasks appear under Other;
- FolderOpen is icon-only and anchored in the File panel header;
- project and task menus use MoreHorizontal plus icon-only Pencil and Trash2;
- project removal never deletes the user's directory;
- all existing onePix creation and management capabilities remain reachable
  within two screens or one drawer transition;
- Renderer security boundaries and JSON task-artifact authority are preserved.
