# Harness Task Sessions Design

**Date:** 2026-09-02
**Status:** Approved in chat and written-spec review
**Product:** onePix (`一素`)

## 1. Outcome

onePix replaces its current one-message/one-plan creation flow with a durable,
task-scoped interaction model. A user creates one task and can return to that
task from the sidebar to continue a multi-turn Agent conversation, refine a
manual draft, review a proposed plan, approve execution, inspect prior runs, and
generate again.

An ordinary Agent message produces a conversational reply. It does not
automatically become an approval card unless the planning Agent judges that the
conversation contains enough information to create an executable plan. The user
may explicitly request a plan at any time by clicking **Generate plan** or by
expressing the same intent in conversation. The existing validated plan,
approval, budget, and deterministic Pipeline boundaries remain mandatory.

The sidebar becomes the durable task navigator. It lists unexecuted task drafts,
Agent conversations, approval-ready tasks, running tasks, and historical tasks.
A global search field beneath **New task** searches all of those tasks. Project
and **Other** headers remain expandable organizational labels and retain their
right-side actions, but they no longer navigate to a group-history surface.

Manual and Agent tasks both use the same task-level output model. Every execution
is retained as a run version. A successful Agent-generated video has the same
preview, save-video, and export-task-package actions as a manual run.

## 2. Existing-System Diagnosis

The current application has three identities that are only loosely connected:

- `AgentSessionV1` owns one immutable goal request, one plan bundle, one approval,
  and at most one started Pipeline task;
- a Pipeline `task_id` owns one execution and its artifacts;
- `TaskWorkspaceRecordV1` gives that Pipeline task a title, project, and output
  policy.

`AgentPlanningWorkspace` keeps its apparent conversation turns only in React
state. Each send calls `agent.plan`, so a successful response necessarily becomes
an approval card. The persisted Agent session contains no ordered user/assistant
message history, rolling summary, or task identity that can outlive a single
plan attempt.

Task workspaces are created only immediately before Pipeline start. The project
sidebar queries history runs in pages of twenty, so an Agent conversation, a
manual draft, or a failed pre-start attempt cannot appear there. Clicking a
project or **Other** header navigates to `HistoryWorkbench`, which combines a
query toolbar, task list, and detail surface even when the user intends to inspect
one task.

The existing history detail already provides correct media preview, save-video,
and export-task-package behavior for both Agent-started and manually started
Pipeline runs. The new task surface must reuse those run operations rather than
implementing a second export path.

## 3. Approaches Considered

### 3.1 Selected: durable task session above plan and run attempts

Introduce a stable `TaskSessionV1` as the user-facing task identity. Its separate
conversation and activity journals retain ordered interaction history. It links
zero or more Agent plan sessions and zero or more Pipeline run IDs. Existing
Agent planning and Pipeline state machines remain attempt-level authorities.

This provides a clear boundary:

- task session: user intent, editable draft, conversation, project placement,
  and attempt links;
- Agent session: one validated planning and approval attempt;
- Pipeline run: one deterministic execution and artifact set.

The separation supports repeated planning and generation without changing the
meaning of existing Pipeline `task_id` values or released history artifacts.

### 3.2 Rejected: persist renderer conversation around existing sessions

The renderer could save its current turn array and create a new Agent session for
each send. That would preserve visual history but still force every model call to
return a plan, would not support task-scoped recovery or background navigation,
and would make the renderer authoritative for conversation and model context.

### 3.3 Rejected: turn `AgentSessionV1` into the task aggregate

Making one Agent session own editable messages, multiple plans, approvals, and
Pipeline runs would overload its optimistic revision state machine and invalidate
the current invariant that a plan bundle and approval identify one immutable
execution proposal. It would also make manual tasks an awkward special case.

## 4. Terminology And Identity

- **Task session**: the stable sidebar item and user-facing task. The code-facing
  identifier is `task_session_id`, using a new opaque prefix. Product copy calls
  it a task.
- **Conversation turn**: one user message, the associated safe process record,
  and one assistant decision/reply.
- **Plan attempt**: one existing `AgentSessionV1`, linked to a task session.
- **Run**: one existing Pipeline task identified by `task_id` and linked to a
  task session.
- **Output version**: a linked run that has persisted output/history. Failed and
  cancelled runs remain attempts but are not selectable as playable output.
- **New-task draft**: an unsaved renderer draft shown after clicking **New task**.
  It becomes a task session on the first valid Agent send/generate action or the
  first manual create/execute action.

The sidebar **New task** button itself does not persist an empty task. This avoids
creating abandoned blank rows. Persistence happens before any Provider request,
planning operation, or Pipeline start, so a failure after the user's meaningful
create action still leaves a recoverable task.

## 5. Task Session Domain

### 5.1 Record

`@onepix/domain` owns a strict, versioned `TaskSessionV1`:

```ts
interface TaskSessionV1 {
  readonly schema_version: 1;
  readonly task_session_id: TaskSessionId;
  readonly kind: "agent" | "manual";
  readonly display_title: TaskDisplayTitle;
  readonly project_id?: ProjectId;
  readonly output_policy: "global" | "project";
  readonly persistence_warning?: boolean;
  readonly phase:
    | "draft"
    | "conversing"
    | "planning"
    | "awaiting_approval"
    | "running"
    | "idle";
  readonly last_outcome?: "completed" | "failed" | "cancelled";
  readonly manual_draft?: TaskCreationDraftV1;
  readonly current_agent_session_id?: AgentSessionId;
  readonly agent_session_ids: readonly AgentSessionId[];
  readonly run_task_ids: readonly TaskId[];
  readonly created_at: IsoDateTime;
  readonly updated_at: IsoDateTime;
  readonly revision: number;
}
```

The schema enforces these invariants:

- an Agent task cannot contain `manual_draft`;
- a manual task cannot contain Agent session IDs;
- a reconciled manual history may omit `manual_draft` when no safe editable
  creation draft can be recovered;
- the current Agent session must appear in the historical Agent session list;
- run IDs and Agent session IDs are unique and append-ordered;
- project output requires an available project binding at mutation time;
- `phase` describes the current operation, while `last_outcome` retains the last
  terminal result after the task returns to `idle` or `conversing`;
- timestamps are monotonic and every mutation uses revision compare-and-swap.

Large conversation content is not embedded in this record, so appending a message
does not rewrite an ever-growing task object or conflict with run-status changes.

### 5.2 Conversation journal

`TaskConversationStore` persists append-only, chunked events keyed by
`task_session_id`. Each event has a monotonically increasing sequence and one of
these strict payloads:

- `user.message`: bounded renderer-safe text plus references to selected context,
  model policy, and Skills;
- `assistant.reply`: bounded renderer-safe text, decision, and the resulting
  rolling-summary revision;
- `plan.linked`: Agent session ID and the user/Agent turn that requested it;
- `run.linked`: Pipeline task ID and the plan attempt or manual action that
  created it;
- `system.notice`: a closed enum and bounded safe metadata for recovery,
  cancellation, or unavailable process details.

Message text is bounded per event. List APIs are cursor-paginated. The complete
local journal remains available for task history; model context is separately
bounded to a rolling summary plus the most recent messages. Renderer APIs never
return prompts, raw Provider responses, credentials, unrestricted paths, raw
Memory values, or raw Knowledge documents.

### 5.3 Conversation activity

Conversation work uses a task-turn activity journal rather than pretending that
the existing plan activity record covers pre-plan chat. Safe activity kinds are:

- task history loaded;
- Memory loaded;
- Knowledge retrieved;
- context documents resolved;
- Skills resolved;
- managed research performed;
- conversation decision generated;
- plan requested and validated.

Each activity exposes status, duration, public reference labels or counts, and a
bounded public failure. It does not expose chain of thought or hidden model
reasoning. The renderer shows one compact disclosure per turn: current work is
visible, completed work is collapsed by default, and a failed step opens once.
When a plan attempt begins, its existing `AgentActivitySnapshot` is linked into
the same visual disclosure without copying raw activity data.

### 5.4 Persistence and index

`FileTaskSessionStore` and `FileTaskConversationStore` use the repository's
existing atomic JSON, record lease, strict parse, and storage-failure patterns.
A separate `TaskSessionIndex` stores bounded sidebar projections and supports:

- cursor pagination ordered by `updated_at` descending;
- project or **Other** grouping;
- case-insensitive search across display title, task session ID, and a bounded
  latest-user-message search projection;
- filtering by task kind and phase for internal callers;
- idempotent reconciliation from legacy run history.

Search applies to the complete index before pagination, so it is not limited to
the first twenty tasks displayed by a project group.

## 6. Agent Conversation And Planning

### 6.1 Conversation decision contract

A new Utility-owned conversation adapter produces a strict discriminated result:

```ts
type AgentConversationDecisionV1 =
  | {
      readonly decision: "continue";
      readonly assistant_message: SafeConversationText;
      readonly rolling_summary: SafeConversationSummary;
    }
  | {
      readonly decision: "plan";
      readonly assistant_message?: SafeConversationText;
      readonly planning_brief: SafePlanningBrief;
      readonly rolling_summary: SafeConversationSummary;
      readonly trigger: "agent_ready" | "user_requested";
    };
```

The adapter receives a bounded assembled context containing the persisted rolling
summary, recent messages, current task settings, safe context references, Memory
and Knowledge projections, selected Skill manifests through the existing trusted
registry, and model-selection policy. The strict output is parsed and sanitized
before persistence or renderer projection.

The adapter cannot start a Pipeline, approve a plan, mutate files, or call
execution tools. Managed research remains subject to the existing admitted-tool
configuration and is reported through safe activity.

### 6.2 Send and generate actions

The Agent composer has two distinct actions:

- **Send** appends the message and asks the conversation adapter to decide whether
  to continue or plan.
- **Generate plan** appends the current message when non-empty and sets trusted
  `user_requested` intent. It skips only the readiness choice, not context
  assembly, model planning, plan validation, budget checks, or approval.

Natural-language requests such as "start generating" are interpreted by the
conversation adapter through the `decision: "plan"` result. The renderer does not
maintain a brittle keyword list.

For `continue`, the assistant reply is persisted and rendered and the task remains
`conversing`. For `plan`, the Utility passes the synthesized `planning_brief` to
the existing Agent planning coordinator. The resulting immutable plan is linked
to the task and shown in the existing approval card only after validation.

### 6.3 Approval, revision, and repeated generation

- **Approve** uses the existing bound approval decision and starts exactly the
  approved Pipeline request.
- **Revise** rejects the current plan attempt and returns the task to conversation;
  it does not delete prior messages or runs.
- **Reject** records the rejection and leaves the task recoverable.
- after a run completes, the composer remains active; subsequent messages may
  refine the request and create a new plan and run;
- every new plan is a new `AgentSessionV1`, preserving immutable approval evidence;
  every new execution is a new Pipeline `task_id`.

The task-session service performs link mutations idempotently. A plan or run may
be linked only once and only to its authoritative task session. Approval cannot
substitute a different task, workspace, context digest, bundle digest, or plan ID.

### 6.4 Task-scoped recovery

The current global `agent.current` pointer is insufficient for multiple sidebar
tasks. The public API gains task-authorized session lookup and task-session event
subscriptions. A renderer opens a task by `task_session_id`, reads the linked
current Agent session, subscribes before snapshot loading, and merges events by
revision/sequence.

Restart recovery:

- seals interrupted conversation activities;
- recovers existing non-terminal Agent plan sessions through the current
  coordinator recovery;
- reconciles Agent session and Pipeline states into their owning task session;
- reattaches the conversation, approval card, and selected output version;
- marks unavailable secondary process history without replacing the primary task
  result.

Navigation never cancels planning or execution. Background operations continue
under existing global concurrency limits, and returning to the task restores its
live state. Creating additional work may remain disabled when the configured
runtime concurrency policy forbids it, but sidebar navigation and cancellation
remain available.

## 7. Manual Task Lifecycle

The manual surface keeps its current forms and deterministic task preparation.
On the first valid create/execute action it performs this ordered transaction:

1. validate the current manual draft and workspace selection;
2. create the task session and persist the complete safe draft;
3. navigate the renderer to that task session;
4. prepare and start a new Pipeline run using the existing workspace-scoped API;
5. link the returned Pipeline `task_id` to the task session;
6. persist subsequent edits and terminal state.

If preparation, workspace creation, or Pipeline start fails, the task session and
draft remain visible and editable. A retry creates a new run attempt only after
validation succeeds. It does not create a duplicate sidebar task.

Opening a manual task renders a task-specific page containing:

- its editable manual form initialized from the persisted draft;
- current run status and cancellation controls;
- a compact run/output-version selector when more than one attempt exists;
- the selected run's existing history detail and output actions.

It does not render `HistoryWorkbench`'s global query toolbar or history task-list
pane.

## 8. Sidebar And Navigation

### 8.1 Search

A search field appears directly below **New task** and above the project heading.
It has a clear action, localized accessible name, debounced query, loading state,
empty state, and retry state. The query is sent to the task-session list API; it
is not applied to the currently loaded React rows.

While search is active:

- all matching tasks are grouped under their current project or **Other**;
- groups containing matches expand automatically;
- task title is the primary match display and no raw message content is exposed
  as a snippet;
- pagination continues across the full matching result set;
- clearing search restores the user's prior expand/collapse choices.

### 8.2 Group headers

Project and **Other** headers are organizational rows only:

- the chevron still expands or collapses nested task rows;
- the title is non-interactive text and has no `aria-current` state;
- project add-task, rename, relocation, and removal controls remain;
- **Other** retains its existing available right-side behavior;
- no project or **Other** destination renders group-wide history in the main pane.

The nested tasks remain visible when a group is expanded. "Do not show this
group's task history" means removing the group-history main page, not removing
the sidebar task rows.

### 8.3 Destinations

`WorkspaceDestination` removes navigable `project` and `other` surfaces. Its task
destination is keyed by `task_session_id`; the current project grouping is a
projection and is not embedded as routing authority. When a selected task is
deleted, navigation returns to a fresh new-task surface rather than a former
group-history route.

Clicking a task dispatches to one of two task pages:

- Agent task: durable conversation timeline, composer, current plan/approval,
  execution status, and output versions;
- manual task: persisted form, execution status, output versions, and selected
  run detail.

## 9. Run Details And Output Parity

`HistoryDetail` is extracted from `HistoryWorkbench` as a reusable single-run
presentation component. The global history workbench may continue to exist for
other entry points, but task navigation does not render its search/filter toolbar
or list pane.

Every task page resolves its linked run summaries and selects an output version:

- default to the newest successful run with final media;
- otherwise select the newest run;
- a failed or cancelled new attempt does not replace the previously selected
  playable output;
- the user may explicitly select any retained run version;
- selection is presentation state and does not mutate immutable run artifacts.

For the selected run, both Agent and manual task pages expose the same existing
actions and eligibility rules:

- video playback through the opaque history media reference;
- **Save video** through `history.saveVideo(runTaskId)`;
- **Export task package** through `history.exportTask(runTaskId)`;
- retryable localized failures and success notices;
- existing delete eligibility, resource usage, warnings, facts, frames, and Agent
  process disclosure where applicable.

Save and export act on the selected run version. Repeated generation never
overwrites prior output. The exported task package keeps the current manual-task
semantics and does not silently add conversation text, prompts, Memory, Knowledge,
or credentials.

## 10. Desktop Contracts And Services

### 10.1 Closed renderer API

`@onepix/contracts` introduces strict request/view schemas for:

- `taskSession.createAgent` and `taskSession.createManual`;
- `taskSession.list` with group, search, cursor, and page-size;
- `taskSession.get` and `taskSession.subscribe`;
- task title/workspace/manual-draft update with expected revision;
- Agent conversation page loading and send/generate commands;
- plan rejection and approval through authoritative linked identities;
- linked run summaries and selected-run detail loading;
- task-session deletion.

Main validates sender authority, request schema, task ownership, revision, and
operation state before delegating. Preload exposes named methods only; the
renderer receives no arbitrary IPC, filesystem, Provider, or secret access.

### 10.2 Application services

Responsibilities remain separated:

- `TaskSessionService`: record CRUD, CAS transitions, plan/run links, legacy
  reconciliation, and deletion orchestration;
- `TaskConversationService`: message append, page reads, rolling-summary updates,
  context assembly, conversation decision, and safe activity;
- existing Agent planning coordinator: immutable plan generation and validation;
- existing Pipeline services: deterministic run execution and cancellation;
- existing history service: run detail, opaque media, save, export, and run
  deletion.

No Agent or renderer may call a Pipeline capability directly. Conversation and
planning remain above the deterministic kernel.

### 10.3 Delete and rename

Rename changes the task-session title and sidebar projection. It does not rewrite
immutable historical run metadata or exported evidence.

Deleting a task session is prohibited while any linked plan or run is active. A
confirmed delete removes linked runs through the existing guarded history delete
service, then removes task conversation/activity records and the task-session
record. Partial deletion is recoverable: the task record remains with a bounded
persistence warning and deletion may be retried. Existing run deletion and trash
recovery remain authoritative.

## 11. Legacy Reconciliation

At Utility initialization, an idempotent reconciler scans current repository-owned
run history and task workspaces:

1. a run already linked to a task session is unchanged;
2. an unlinked run gets one durable task session derived from its safe workspace
   title, project, output policy, timestamps, and status;
3. if a persisted Agent session owns that run through `pipeline_task_id`, the task
   is classified as Agent and receives a reconstructed initial user goal plus a
   plan link; otherwise it is classified as manual;
4. unavailable or corrupt optional Agent metadata does not hide the run; it
   produces a manual-compatible task projection with a bounded warning;
5. reconciliation never imports, bundles, modifies, deletes, or invokes the
   external legacy runtime.

The reconciler records its link so repeated startup is stable. Existing history
exports and run IDs do not change.

## 12. Error, Safety, And Privacy Behavior

- Task persistence precedes external conversation/planning and manual execution,
  so a Provider or Pipeline failure cannot erase the user's task.
- Every mutation uses idempotency identity plus record revision; duplicate IPC
  delivery cannot append duplicate messages, plans, or runs.
- Conversation and activity storage failures fail the requested turn closed and
  leave the last durable task state recoverable.
- Secondary activity-storage failure does not replace a successful conversation,
  plan, or run; the UI reports that some process details are unavailable.
- Public failures use existing structured safe diagnostics. Raw Provider errors,
  prompts, credentials, signed output URLs, local paths, and context contents do
  not cross to the renderer.
- Context attachments remain task-scoped references. Removing one affects future
  turns but does not rewrite historical messages or approved plan evidence.
- Rolling summaries are Provider-generated but strict, bounded, and non-authority;
  the event journal remains the local conversation record.
- Model decisions cannot approve, start, save, export, delete, or mutate a task.
  Those operations remain explicit application commands with existing gates.
- Application shutdown interrupts open turns and planning work. Startup recovery
  shows an actionable interrupted state and permits retry without duplicate work.

## 13. Renderer Composition

Large existing components are split only where required by the new boundaries:

- `TaskSessionRoute` loads the stable task and chooses Agent/manual presentation;
- `AgentTaskConversation` owns task-scoped timeline/composer presentation, not
  persistence authority;
- `TaskRunPanel` owns run selection and shared run detail/output operations;
- `ManualTaskEditor` adapts persisted drafts to existing manual forms;
- `ProjectTree` consumes task-session projections and search state;
- `HistoryDetail` remains a pure selected-run view.

The new-task surface remains the only unsaved surface. After persistence succeeds,
the same editor/conversation is remounted under the stable task route. Focus moves
to the task heading, sidebar selection updates immediately, and long-running work
does not block navigation controls.

## 14. Testing Strategy

Implementation follows red-green-refactor cycles, beginning at contract and
domain boundaries and moving outward.

### 14.1 Domain and persistence

- strict task-session invariants, bounds, unknown-key rejection, and revisions;
- atomic create/update/link/delete, idempotent message append, cursor pagination,
  index search across all records, corruption behavior, and concurrent CAS;
- legacy run reconciliation, Agent-session inference, and repeated-startup
  idempotency.

### 14.2 Conversation and planning

- strict `continue` versus `plan` decisions;
- ordinary multi-turn replies do not create approval cards;
- Agent readiness and explicit generate both invoke the existing validated plan
  path;
- model context contains rolling summary, recent history, selected context,
  Memory/Knowledge counts, and trusted Skill references within bounds;
- revision/reject/approve/replan/re-run relationships;
- cancellation, shutdown interruption, recovery, duplicate command, malformed
  model output, Provider failure, and activity-store failure.

### 14.3 Desktop boundary

- exact IPC channel allowlist and strict main/preload parsing;
- sender/session ownership, task-session lookup, subscription snapshot race, and
  background navigation;
- no Node, paths, credentials, raw Provider output, or arbitrary IPC in renderer
  contracts.

### 14.4 Renderer

- first Agent send and first manual execute persist then navigate;
- sidebar contains drafts, conversations, approvals, active and historical tasks;
- search location, debounce, clear, all-record matching, auto-expand, restore, and
  empty/error states;
- group titles are not clickable while chevrons and right-side actions work;
- Agent history restores and permits continued chat, plan generation, revision,
  approval, and regeneration;
- manual task restores its editable form and selected detail without history
  query or task-list panes;
- Agent and manual outputs share version selection, playback, save-video, and
  export-task-package actions;
- newest-success selection survives a later failed run;
- accessibility, localization, compact/wide layouts, and keyboard focus.

### 14.5 Verification and acceptance

During TDD, run the smallest focused test and direct regression set. After the
final code change, run `pnpm verify:task` exactly once, following repository
instructions. Real Electron acceptance covers:

1. create Agent task, exchange multiple non-plan turns, quit, restart, and resume;
2. request a plan explicitly, revise it, approve it, and observe linked execution;
3. reopen the task, refine, generate again, and select prior/new output versions;
4. save and export the selected Agent-generated video;
5. create a manual task, navigate away during execution, reopen, edit, retry, save,
   and export;
6. search tasks across projects and **Other**;
7. verify group titles do not navigate and no group-history surface appears;
8. verify manual task detail has no global history filters or list pane;
9. simulate conversation, planning, start, and export failures and confirm the
   task remains recoverable with safe actionable errors.

Development checks are not Candidate or trusted release evidence. Packaging,
release-hardening, performance, stability, and supply-chain gates remain omitted
unless the task verifier escalates them.

## 15. Delivery Sequence

The implementation is one product capability delivered in reviewable slices:

1. task-session domain, stores, index, service, and legacy reconciliation;
2. closed task-session IPC/preload API and task-scoped subscriptions;
3. conversation decision adapter, rolling context, activity, and task-scoped
   Agent recovery;
4. sidebar search, non-navigable group headers, and stable task routes;
5. Agent task conversation, plan/approval lifecycle, and repeated generation;
6. manual task persistence/editor route;
7. shared run detail, version selection, save, and export parity;
8. recovery, deletion, localization, accessibility, and real Electron acceptance.

No slice is considered the completed user feature until every explicit outcome in
this specification is implemented and verified together.
