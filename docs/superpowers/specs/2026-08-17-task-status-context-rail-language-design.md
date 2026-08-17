# Task Status Bar, Context Rail, and Language Selector Design

## Goal

Refine the desktop workspace so task status is shown only when an existing task is selected, the right context panel can genuinely collapse, and language selection uses a conventional system-first dropdown.

## Workspace layout

The wide workspace becomes one full-height three-column grid:

1. project sidebar;
2. central workspace stack;
3. context panel or collapsed context rail.

The project sidebar, central workspace, and context column all span the complete application height. The central workspace stack owns its own optional task-status row and scrollable route content. This prevents the task status bar from reducing the height of either side column.

Medium and compact layouts keep the existing accessible overlay drawers. When no task status bar exists, small floating edge controls remain available for opening the project and file drawers; they do not create a full-width application header.

## Task status bar

The current application header is replaced by an optional central-column task status bar.

- It renders only for a `task` workspace destination with an existing task ID.
- New Task, project groups, Other, Templates, Memory, Knowledge, Skills, and Settings render without a status row.
- It contains the existing task identity and resource-usage projection: task title, project name, request count, input tokens, output tokens, first-response latency, active execution duration, and cache hit rate.
- It contains no onePix brand icon, brand name, or general Utility health indicator.
- Utility health and retry remain available through their existing route-specific status surfaces rather than the task bar.

The existing `TaskResourceStatus` becomes the task-bar content instead of being the first child of History content. The same strict loading, unavailable, partial-token, and stale-task protections remain unchanged.

## Context collapse model

Context visibility is independent from the resizable expanded width.

- Expanded width is the default context width, `260px`.
- Collapsed width is a fixed `40px` rail.
- Collapsing removes the context content and context resize separator from the focus and layout trees, then displays only an accessible expand button in the full-height rail.
- Expanding always restores `260px`, as requested, rather than a prior dragged width.
- Resizing remains available only while expanded and continues to preserve the `640px` minimum central workspace width.
- The collapse state is session state. Existing persisted expanded width preferences are not reused when expanding, and no new persistent setting is introduced.
- Route changes preserve the collapsed/expanded state within the current session.

On medium and compact viewports, the persistent rail is not rendered; the existing right drawer remains the context interaction.

## Language setting

`LanguagePreference` changes from a segmented button group to a native select element.

Options are ordered:

1. Follow system (`system`), also used when no saved preference exists;
2. Simplified Chinese (`zh-CN`);
3. English (`en-US`).

The select remains disabled while loading or saving. Existing optimistic persistence, rollback, error messages, and retry behavior remain unchanged.

## State and component boundaries

- `workspace-state.ts` owns the explicit wide-context collapsed flag and collapse/expand reducer actions.
- `WorkspaceShell` owns the full-height grid, conditional central task-status slot, context rail, and narrow-viewport floating drawer triggers.
- `App` decides whether a selected-task status node exists and passes it to the shell. It does not infer collapse from a numeric width.
- `WorkspaceContextPanel` emits collapse intent only; it does not choose widths.
- `LanguagePreference` remains a consumer of `LocaleProvider` and does not add a second settings owner.

## Accessibility and failure behavior

- The context rail expand control has a localized accessible name and visible keyboard focus.
- Collapsed context content is unmounted so hidden controls cannot receive focus.
- Existing separators keep pointer and keyboard resizing semantics only in expanded mode.
- Narrow-view drawer triggers remain keyboard reachable without relying on a task being selected.
- The language select has an explicit localized label and preserves loading, saving, load-error, and save-error announcements.
- A resource-usage read failure keeps the selected-task bar visible with fail-closed dash values and the existing hidden unavailable status.

## Test strategy

Test-first coverage will prove:

1. the task bar is absent on New Task and every non-task destination, and present with full metrics for a selected task;
2. brand icon and name are absent from the task bar;
3. collapsing produces a `40px` full-height rail, removes context content and its separator, and expanding restores `260px`;
4. the three wide columns share application height and the task row is central-column-only;
5. medium and compact drawer controls remain available without a task bar;
6. the language control is a select whose first/default option is Follow system;
7. settings persistence, viewport clamping, keyboard resizing, focus restoration, localization, type checking, the desktop build, and real Electron layout remain green.
