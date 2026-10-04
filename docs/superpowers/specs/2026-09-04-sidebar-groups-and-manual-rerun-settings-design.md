# Sidebar Groups And Manual Rerun Settings Design

## Goal

Keep navigation centered on durable task items and keep a manual task's workspace identity immutable when reopening it for another run.

## Sidebar behavior

- Project and Other group names are static labels. They do not navigate to History and do not expose button semantics or a pointer/text cursor.
- The chevron remains the only group expand/collapse control.
- Project `+` and overflow actions keep their existing behavior.
- Task items remain navigable and continue to open their durable task workspace.
- Search result group headings remain static while search result task items remain navigable.

## Manual rerun behavior

- A fresh task keeps the current editable, expandable task settings control.
- Reopening a durable manual task through Edit and generate again shows task title, project, and output policy as read-only tags in one status row.
- The rerun status row has no disclosure button, title input, project selector, or output-policy radio group.
- The manual creation form remains editable and reruns through the existing task session without creating a duplicate session.

## Verification

- Renderer tests assert static group labels and preserved chevron/Plus/More controls.
- Renderer tests assert the manual rerun status row and absence of task-setting form controls.
- Existing new-task settings tests continue to prove fresh task settings remain editable.
