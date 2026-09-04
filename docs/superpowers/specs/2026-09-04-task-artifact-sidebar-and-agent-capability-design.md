# Task Artifact Sidebar and Agent Capability Design

## Scope

This change covers four connected task-detail behaviors:

1. Opening an Agent task positions its conversation at the newest message.
2. Manual and Agent generation output leaves the center workspace and appears below the file browser in the right context column.
3. The right context column supports a draggable horizontal divider between files and generation output.
4. Standard Agent plans cannot start an image-template run with a video-only visual model, which currently fails in `produce_assets` with `CONFIG_MISSING`.

The task-session JSON records and linked pipeline tasks remain the source of truth. No migration or new persistent artifact format is introduced.

## Current Behavior and Root Cause

### Conversation position

`AgentConversationTimeline` has follow-latest behavior, but durable task conversations render through `AgentTaskConversation`, whose `.task-session-timeline` has no initial positioning or follow-latest controller. Opening a task therefore retains the browser's default top position.

### Artifact placement and version selection

`TaskSessionRoute` owns `useTaskSession` and renders `TaskRunPanel` or `BatchSessionRunPanel` after the task editor/conversation. `App` independently renders the right-side file panel, so generation output cannot be placed there without exposing the same loaded task detail to the workspace shell.

`TaskRunPanel` preserves the currently selected run whenever that run still exists. This is correct for background refreshes, but wrong after a newly approved generation is appended: the newly created version must become the default selection.

### Standard Agent capability failure

The reproduced failed run reached `produce_assets` with the default template `onepix.1080x1920.image-default` (category `image`) while its visual selection was `happyhorse-1.1-t2v` (capability `video`). Plan validation currently treats a Standard visual as compatible with either `image` or `video` without consulting the selected template category. Runtime capability resolution correctly rejects the mismatch and emits `CONFIG_MISSING`, but this is too late.

## Design

### Single task-detail owner

`TaskSessionRoute` remains the only owner of `useTaskSession`. It reports its current `TaskSessionDetailViewV1` to `App` through an `onDetailChange` callback. `App` keys the captured detail by task-session ID and ignores stale details when navigation changes. This avoids a second IPC subscription and keeps central and contextual views on the same revision.

The route no longer renders generation panels in the center. `App` passes the current task-session detail to a task-aware file context panel, which renders:

- file tree and preview in the upper pane;
- `TaskRunPanel` for ordinary manual and Agent tasks, or `BatchSessionRunPanel` for batch tasks, in the lower pane.

On compact and medium layouts, the existing right drawer contains the same combined context content.

### Vertical split interaction

The task-aware file context uses a two-row grid and a semantic separator with pointer and keyboard support. The divider:

- uses `role="separator"`, `aria-orientation="horizontal"`, and a localized accessible name;
- supports pointer drag plus Arrow Up/Down and Home/End;
- clamps both panes to usable minimum heights;
- resets to the default ratio on double-click;
- stores the ratio in renderer state for the current app session only.

Session-only state is intentional: panel height depends strongly on the current window height, and adding a settings schema migration is not required by this request.

### Conversation follow-latest policy

`AgentTaskConversation` uses the same policy already proven in the legacy planning timeline:

- task-session identity change always positions the timeline at the bottom after layout;
- new content follows only while the user is within 48 pixels of the bottom;
- scrolling upward disables follow mode so incoming deltas do not steal the user's reading position;
- returning near the bottom re-enables follow mode.

### Newest generation selection

`TaskRunPanel` distinguishes a changed run list from a detail refresh. When a new task ID appears, it follows that newest run with bounded history-read retries until its detail is readable and then selects it. The same bounded retry also covers a first run whose history record is not readable when the output panel first mounts. The observed run identity is updated before asynchronous reads, so a status-only refresh cannot re-enable automatic following after the user manually selects another version. On initial load with readable history, it still prefers the newest completed artifact.

This applies equally to Agent approval and manual reruns because both append to `detail.runs`.

### Template-compatible Agent visual selection

The deterministic execution-request normalizer resolves the exact template entry, including its `static | image | video` category. For Standard input:

- `static` normalizes the visual request to `mode: none` because no generated visual asset is required;
- `image` requires an image-capable selection;
- `video` requires a video-capable selection.

If the model candidate already supplies a compatible exact selection, it is preserved. If it is incompatible and that capability is marked automatic in resolved model policy, the normalizer chooses the first deterministic compatible catalog entry. If the user explicitly pinned an incompatible model, normalization fails with a retryable, bounded `invalid_model_output` planning failure and the plan never reaches approval or execution.

This closes the observed failure before a pipeline task is created and keeps explicit user model choices authoritative.

## Verification

Focused tests must prove:

- durable task conversations start at the bottom and respect user scroll position;
- task output is absent from the center and present below files in the right context;
- the horizontal divider clamps and responds to keyboard/pointer input;
- a newly appended run becomes selected after bounded history-read retries, while same-run refresh and in-flight user selection preserve the manual choice;
- image templates replace an incompatible video selection only under automatic policy;
- explicit incompatible policy fails during planning normalization;
- the reproduced image-template/t2v combination cannot survive normalization.

After the final code change, run `pnpm verify:task` once. Run any integration or renderer-layout checks requested by the verifier, then commit, fast-forward local `main`, and push `main`.
