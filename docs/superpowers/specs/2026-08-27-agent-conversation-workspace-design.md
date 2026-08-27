# Agent Conversation Workspace Design

## Status

Approved in chat on 2026-08-27. This design supersedes the previous decision that chat history and an inline Skill picker were out of scope for Agent task creation.

## Goal

Make Agent task creation visibly responsive, present planning and execution as one chronological workspace, keep the latest work at the bottom of the history surface, and replace the space-heavy inline Skill picker with a compact localized popup menu.

## Confirmed root causes

1. `AgentPlanningWorkspace.plan()` builds the full request with the throwing `agentGoalRequestIpcSchema.parse()` before entering `useAgentSession`. A validation error rejects the event-handler Promise while the click site deliberately discards it with `void plan()`, so no renderer error state is produced.
2. The composer is mounted before `.agent-conversation`. The composer contains task settings, a large goal input, context controls, model settings, status, and actions; therefore the submitted user message and plan response appear below the first viewport and look like no response.
3. The renderer stores only one local `submittedGoal`. `AgentSessionViewV1` does not project the already-validated goal text from the JSON session artifact, so a recovered session cannot reconstruct its user message.
4. `TaskWorkspace` renders `TaskActivity` or `BatchActivity` after `AgentPlanningWorkspace`. Planning, approval, execution progress, cancellation, completion, and failure therefore do not share one history surface.
5. `AgentSkillPicker` uses `display: contents` and mounts a full-width fieldset into the composer. Its Chinese catalog intentionally mixes Chinese with the English word “Skill”.

## User-visible requirements

1. Clicking Create must immediately append the submitted goal to the conversation and show a live Agent status. Synchronous request validation and rejected IPC calls must produce a safe localized error inside the conversation rather than an unhandled rejection or silence.
2. After the first submission, the Agent surface becomes a workbench with a vertically scrollable chronological history above a bottom composer. The latest message or work update is kept at the bottom, while older entries remain reachable by scrolling upward.
3. User messages are right-aligned. Agent planning status, safe failure messages, plan review, and task or batch activity are left-aligned Agent entries.
4. Revisions create additional turns instead of replacing the previous submitted goal. A recovered current session reconstructs at least its submitted goal and current Agent response from the authoritative session view.
5. Plan approval semantics, deterministic pipeline execution, cancellation, recovery, and task activity controls remain unchanged. The existing task and batch activity components move into the Agent history; they are not duplicated below it.
6. Before the first submission, the composer remains the primary creation surface. After submission, task settings and model settings retain their current collapsible behavior inside the bottom composer.
7. The Chinese Skill action is exactly “添加技能”. All Chinese Skill-picker copy uses Chinese-only terminology. English copy remains fully English.
8. Activating Add skill opens a compact, anchored, non-modal popup above or below the trigger according to available layout. The popup supports the existing multi-selection, loading, empty, retry, unavailable-reference, removal, and maximum-selection behaviors without expanding the composer.
9. The Skill popup closes on the trigger, Escape, its close button, or a pointer action outside. It exposes appropriate expanded/popup semantics and keeps real checkboxes for multi-selection.
10. The layout remains contained at 390, 759, 900, and 1280 pixel widths, does not add horizontal overflow, and keeps the bottom composer and latest history entry visible.

## Architecture

### Safe conversation state

`AgentPlanningWorkspace` owns a bounded renderer-only list of conversation turns for the current mount. A turn contains a locally unique renderer key, the exact validated goal, an optional public session snapshot, and an optional safe desktop error code. It never contains provider credentials, raw exception messages, local paths, or unvalidated model output.

Create uses `safeParse()` at the renderer boundary. A valid result appends a pending user turn before awaiting IPC. Status events and the returned session attach to the most recent pending turn, while rejected IPC calls attach the controller's safe error code. A failed or cancelled turn stays in history and leaves the composer editable for retry. Revising an approved plan retains the old turn and the next Create appends a new one.

`AgentSessionViewV1` gains an optional bounded `goal` field for backward-compatible parsing. `projectAgentSessionView()` always projects `session.goal_request.goal`; this is already validated user-authored content and is required to rebuild the current conversation from the JSON session source of truth. The renderer restores a turn only once per recovered session ID.

### Timeline and execution activity

A focused `AgentConversationTimeline` component renders the ordered turns and an optional current work-activity node. It owns the log semantics and bottom-scroll behavior, but not session mutation or pipeline controls. Each meaningful turn, revision, operation, or activity update triggers a layout-phase scroll to the container's `scrollHeight`, so the newest content remains at the bottom.

`TaskWorkspace` continues to own task and batch subscriptions. It constructs the existing `TaskActivity` or `BatchActivity` node with the same cancel/resume handlers and passes it into `AgentPlanningWorkspace` only when Agent execution has activity. Direct creation keeps its existing external activity placement. This changes presentation without bypassing the deterministic pipeline kernel.

After the first submitted or recovered turn, `.agent-planning-workspace` uses two rows: `minmax(0, 1fr)` for the scrollable history and `auto` for the composer. The workspace receives a viewport-bounded height, the history aligns short content toward the bottom, and the composer stays in the second row. At compact heights the outer page may still scroll, but the history remains independently scrollable and horizontally contained.

### Failure presentation

The renderer maps only known safe codes to localized guidance:

- `invalid_request`: task settings are invalid and should be reviewed.
- `invalid_model_output`: the planning model returned an unusable plan; retry or select another planning model.
- `provider_error`, `authentication_failed`, `permission_denied`, `rate_limited`, `timeout`, `unavailable`, and unknown safe codes: the planning provider call failed; test or change the provider and retry.
- `execution_model_unavailable`: retain the existing capability-specific message.

Raw exception text and provider payloads remain outside the renderer.

### Skill popup

`AgentSkillPicker` remains renderer-only and continues to consume the closed `library.list` API. Its root becomes a positioned wrapper. The trigger uses `aria-expanded`, `aria-controls`, and `aria-haspopup="dialog"`. The popup uses a non-modal dialog containing a heading, close button, bounded scrolling choice list, and safe state messages.

The popup is absolutely positioned with a conservative maximum width and height, a surface shadow, and a high local stacking order. Selected references remain visible as removable tags without changing their exact `{ id, version }` contract. Document-level pointer and key listeners exist only while open and are removed on close or unmount.

## State and lifecycle

- A submitted goal is appended before the planning Promise is awaited.
- Status events can attach a session ID and revision before the request Promise returns.
- Older revisions cannot replace a newer snapshot for the same turn.
- A recovered session with a projected goal creates one turn and never overwrites local edits or duplicates itself after polling.
- Terminal planning failures, cancellation, rejection, and interruption keep their turn visible and re-enable editing when no operation is active.
- Starting execution leaves the approved plan in history and appends live task or batch activity as the newest Agent work entry.
- The bottom scroll runs after DOM layout and after activity updates. It does not mutate application state or persist scroll positions.
- Skill loading stays lazy unless an unavailable restored reference requires validation, matching current behavior.

## Accessibility and localization

- The timeline is a named `role="log"` with polite live updates; each user and Agent item remains a named article.
- Live planning and failure states are readable within the Agent item. Errors use `role="alert"`; non-terminal progress uses `role="status"`.
- The Skill popup is non-modal, keyboard dismissible, labelled, and focusable. The trigger receives focus again when the popup closes through Escape or its close control.
- English uses “Add skill”, “Skill picker”, “Selected skills”, and equivalent English-only copy.
- Chinese uses “添加技能”, “技能选择”, “已选技能”, “正在加载技能”, “没有可用的已启用技能”, and “无法加载技能库”.

## Security and determinism

- Renderer code uses only the closed preload API and public session view.
- The new public `goal` field is bounded by the existing 256 KiB Agent goal contract and contains no provider secret or unrestricted file content.
- Conversation failures store only normalized safe codes.
- Skill references remain exact, validated, bounded, and versioned.
- JSON session and task artifacts remain authoritative; renderer turn history is a presentation cache for the current task view.
- Task execution and activity controls continue through existing application and pipeline boundaries.

## Testing strategy

### Contract and Utility tests

- Public sessions accept a bounded goal, reject oversized or extra data, and project the exact persisted goal without exposing the rest of `goal_request`.
- Existing session status and selected-Skill contract tests remain green.

### Renderer component tests

- Invalid full-request data produces a localized visible error and does not call IPC.
- A rejected planning call produces an Agent error turn and preserves the user turn.
- Create appends the user turn before a delayed planning Promise resolves.
- Planning status, returned plan, retry/revision history, and recovered goal render in chronological order.
- Task and batch activity render inside the conversation and are absent from the external Agent layout.
- Timeline scroll position follows `scrollHeight` after new turns and activity revisions.
- The Chinese locale contains no English “Skill” in this picker; English remains English.
- The Skill picker is an anchored dialog, does not occupy normal composer layout, preserves multi-selection, and closes by trigger, Escape, close control, and outside pointer.

### Electron and layout tests

- Wide and compact Agent screenshots verify the chronological history above the bottom composer.
- Geometry asserts an independently scrollable history, the latest item at the bottom, contained popup bounds, and no horizontal overflow at supported widths.
- Existing offline Agent planning, approval, cancellation, recovery, task activity, provider, and Token Plan flows remain green.

## Out of scope

- A cross-task or server-synchronized chat transcript separate from the existing Agent session/task artifacts.
- Arbitrary provider response text or chain-of-thought display.
- Changing pipeline approval, retry, execution, or persistence semantics.
- Editing Skill-library records from the popup.
- Replacing task or batch activity components with a new execution engine.
