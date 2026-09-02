# Task Conversation Streaming And UI Reconciliation Design

**Date:** 2026-09-03  
**Status:** Approved in chat  
**Product:** onePix (`一素`)

## 1. Outcome

onePix keeps the durable, multi-turn task-session mechanism introduced by the
Harness task-session work while restoring the established Quick Create visual
language and controls. Agent tasks again present task settings, one conversation
textarea, Add context, Add Skill, model settings, and one Start/Cancel control.
The durable task session, conversation journal, plan attempts, Pipeline runs,
artifact preview, save-video, and export-task-package behavior remain the
authoritative task lifecycle.

Agent conversation replies use real Provider streaming when the selected
conversation model and binding support it. The Renderer displays safe reply
increments as they arrive; it does not wait for a complete reply and then apply
a cosmetic typewriter delay. The conversation decision and task plan remain
strict structured JSON. Planning starts only after the complete conversation
decision validates, and the existing planning, approval, budget, and
deterministic Pipeline boundaries are unchanged.

Observable process activity, the Agent reply, any plan review, and any
conversation or planning failure belong to the turn that triggered them. Each
assistant bubble contains a collapsed-by-default process disclosure and the
turn's result. The page no longer aggregates every task activity above the
conversation or duplicates a turn-scoped failure in a global banner.

The project sidebar restores direct navigation from Project and **Other** item
labels, removes the added history icon buttons, uses the correct pointer cursor,
and closes row action menus when the user clicks outside. The source-product
legacy-history import entry and active ingestion path are removed. Existing
already-normalized onePix history is not deleted.

This design supersedes the conflicting Renderer interaction, group navigation,
and two-action composer sections of
`2026-09-02-harness-task-sessions-design.md`.

## 2. Confirmed Existing-System Diagnosis

### 2.1 Sidebar interaction

`RowActionMenu` owns local open state and closes only when its trigger, an action,
or Escape is used. It has no outside pointer listener, so clicking elsewhere
cannot close it.

`ProjectTree` changed Project and **Other** labels from buttons into static
spans. Separate history icon buttons were added to preserve access to the old
group-history routes. Static label styling permits the inherited text cursor,
which makes the item look editable even though it is not.

### 2.2 Composer regression

`NewAgentTaskComposer` and `AgentTaskConversation` replaced the previous
`AgentPlanningWorkspace` presentation with a simplified textarea plus separate
Send and Generate buttons. The replacement does not expose the established Add
context, Add Skill, model settings, or single Start/Cancel interaction.

The durable task-session create/send contracts also do not persist the explicit
document, Skill, and model selections previously held by the old workspace, so
restoring controls without extending the durable task configuration would create
non-functional UI.

### 2.3 Process and error placement

`AgentTaskConversation` filters every `process.activity` event in the complete
journal and renders them in one disclosure above the timeline. It does not group
events into conversation turns, producing repeated Memory, Knowledge, Skill, and
decision rows after multiple messages.

Conversation request errors are retained only in the hook's current operation
state or reduced to broad system notices. The route renders the hook error as a
page-level banner, even when the failure belongs to one user turn. Reopening the
task can therefore lose useful failure placement.

### 2.4 Streaming and cancellation gaps

The current text-generation port exposes only buffered `generate`. LLM request
bindings force `stream: false`, the HTTP transport returns a complete response,
the Agent model bridge throws `agent_streaming_unsupported` from
`getStreamedResponse`, and the task-session subscription carries complete detail
snapshots rather than reply deltas.

The task-session service has no task-scoped controller for an active conversation
decision. Its cancel command expects a linked planning Agent session or Pipeline
run, so an in-flight context load or conversation model request cannot be
reliably cancelled.

### 2.5 Legacy-history import meaning

The History button labelled **Import legacy history** selects a directory and
passes it to `LegacyHistoryImporter`. It discovers the source product's task
directory layout and imports files such as `index.json`, `metadata.json`,
`storyboard.json`, frames, and `final.mp4` as `legacy-history` runs.

It does not read the ZIP package produced by onePix's current Export task action.
Renaming the button to **Import task** would therefore be incorrect.

## 3. Approaches Considered

### 3.1 Selected: real streamed conversation, buffered structured planning

Add streaming only to the conversation model path. The Provider emits SSE
chunks, the conversation adapter incrementally decodes the
`assistant_message`, and the Utility publishes safe transient deltas. The
complete response is still parsed as `AgentConversationDecisionV1`; a `plan`
decision invokes the unchanged buffered planning path.

This uses one model request per turn, keeps token cost effectively unchanged,
improves time to first visible text, and isolates streaming risk from plan
generation and validation.

### 3.2 Rejected: buffered result followed by a typewriter animation

This does not improve time to first response and makes the complete reply slower
to read. Unsupported streaming bindings must show the complete validated reply
immediately, without an artificial delay.

### 3.3 Rejected: separate streamed reply and structured routing calls

Using one call for visible text and another for `continue | plan` is easier to
decode but increases Provider calls, token cost, and latency and can make the
visible reply disagree with the routing decision.

### 3.4 Deferred: streamed task-plan JSON

Streaming the creative plan would cross plan normalization, validation, budget,
approval, and immutable evidence boundaries for little benefit. Task planning
continues to publish only a complete validated plan.

## 4. Sidebar Interaction

### 4.1 Row action menu dismissal

`RowActionMenu` owns a root element reference while open and installs a bounded
document-level `pointerdown` listener in capture phase. A pointer event outside
that root closes the menu before another row control handles its click. An event
inside the trigger or popover does not close it prematurely.

- clicking outside closes without stealing focus from the clicked target;
- Escape closes and returns focus to the trigger;
- selecting an action closes and returns focus according to the existing action
  flow;
- unmount removes every listener;
- opening another row menu closes the previous one through the same outside
  event.

### 4.2 Project and Other navigation

Project and **Other** labels become semantic buttons again. Clicking the label
navigates to the corresponding history group. The chevron only expands or
collapses, and New task and More retain their own actions. The extra history icon
buttons and related copy are removed.

The label button uses `cursor: pointer`; rename text inputs retain `cursor: text`.
Hover, keyboard focus, and `aria-current` styles remain distinct. The row must
not add nested interactive elements or make the full row swallow chevron/action
clicks.

## 5. Durable Agent Composer

### 5.1 Presentation

The Agent new-task and existing-task routes share one durable composer
presentation based on the established `AgentPlanningWorkspace` structure:

1. task settings summary and expandable settings panel;
2. per-turn conversation timeline;
3. labelled multiline prompt field;
4. selected context document chips with remove actions;
5. model settings disclosure;
6. Add context and Add Skill controls;
7. one Start/Cancel control.

There are no separate Send and Generate-plan buttons. When idle, Start submits
the current text as an ordinary Agent conversation turn with trusted
`planning_intent: "auto"`. The Agent may ask for more information or return a
validated `plan` decision. A user can explicitly request a plan in natural
language; there is no Renderer keyword list. While context assembly,
conversation, planning, or execution is active, the same control becomes
Cancel.

Approval and Revise remain actions inside the validated plan card. The composer
is disabled only where required by an in-flight operation, approval decision, or
execution authority.

### 5.2 Persisted Agent configuration

The versioned task-session record gains an optional Agent composition
configuration containing only safe references and selections:

- imported Agent document IDs and bounded public labels;
- selected Skill `{ id, version }` references;
- model overrides using the existing automatic-or-explicit model policy;
- a configuration revision/digest used by conversation and plan attempts.

Create persists the configuration before the first Provider request. A
task-session update command replaces it under the existing revision and
idempotency rules while the task is editable. Existing task sessions without the
field resolve to empty explicit documents, no explicitly selected Skills, and
automatic model selection.

Add context reuses the closed document-import API and persists only the returned
safe reference. The Utility resolves the referenced document from its private
store; the Renderer never receives a path or document body. Add Skill reuses the
library picker and resolves the selected active manifests from the trusted
registry. Memory and Knowledge continue to be recalled by global/project scope.

The resolved model policy is used for both the conversation model and the
unchanged plan attempt where applicable. A stale or unavailable selected item
produces a typed turn failure; it is never silently ignored.

### 5.3 First submission

The first Start action performs this sequence:

1. validate task settings, text, context, Skills, and model selections;
2. create and persist a draft Agent task session without making a Provider call;
3. navigate to that task using the same composer presentation;
4. subscribe to task and reply-delta events;
5. send the first message under a new operation ID.

This retains a recoverable task before external work starts and allows the first
turn's activity and reply to appear live.

## 6. Turn Model And Process Disclosure

The Renderer derives turns from the ordered conversation journal. A
`user.message` begins a turn; subsequent process, assistant reply, plan link, and
failure events belong to that turn until the next user message. The service
serializes conversation operations per task, making this sequence boundary
unambiguous without migrating existing journals.

Each assistant bubble contains:

- a process disclosure at the top when activity exists;
- the current streamed or final reply;
- a plan review when that turn produced a validated plan;
- a turn-scoped failure when conversation or planning failed.

The process disclosure is expanded while its operation is actively changing,
collapses after successful completion, and opens once when a new failure occurs.
It shows observable work and safe counts only, never hidden reasoning, raw
prompts, Provider responses, Memory values, Knowledge content, Skill
instructions, credentials, endpoints, or unrestricted paths.

Context, Memory, Knowledge, Skill, decision, and planning activity publishes
after each persisted state transition rather than only after the complete
request. The UI reduces repeated running/completed events by activity identity
and status; it does not count status transitions as separate user-visible steps.

## 7. Conversation Streaming

### 7.1 Model and Provider boundary

`TextGenerationPort` gains an optional streaming method returning a bounded
`AsyncIterable` of typed text deltas followed by terminal metadata. Buffered
`generate` remains the required compatibility path and remains the only method
used by task planning.

LLM protocol bindings explicitly advertise whether their chat endpoint's SSE
dialect is supported. The OpenAI-compatible binding receives the first
implementation. Request construction uses `stream: true` and
`Accept: text/event-stream` only for the streaming conversation path. The
transport enforces the existing endpoint, redirect, credential, response-size,
deadline, and abort rules while parsing bounded SSE frames incrementally.

Once the first valid delta has been emitted, automatic transport retry is
disabled because replay could duplicate visible content. A pre-delta retry may
use the existing bounded retry policy.

Bindings without supported streaming call buffered `generate`; their complete
validated reply appears immediately and is never replayed as a fake typewriter
animation.

### 7.2 Agent model bridge and structured decision

The Agent model bridge implements `getStreamedResponse` for the conversation
model. The conversation output remains the strict JSON object containing:

- `assistant_message`;
- `decision: "continue" | "plan"`;
- `rolling_summary`;
- `schema_version: 1`.

An incremental JSON-string decoder observes only `assistant_message`. It handles
UTF-8 boundaries, JSON escape sequences, surrogate pairs, arbitrary SSE chunk
boundaries, output byte limits, and malformed/truncated JSON. Raw Provider bytes
never cross into the public Utility or Renderer contract.

Safe completed text segments are checked cumulatively against the existing
conversation text safety rules before publication. The decoder holds an
unfinished lexical tail so secret-bearing syntax, absolute paths, or URLs split
across chunks cannot be assembled in the UI. If a candidate segment makes the
cumulative text unsafe, that segment and later content are not published and the
turn terminates with a safe typed failure.

The full Provider result is still parsed and validated by
`agentConversationDecisionSchema`. The final persisted assistant text must
exactly equal the validated accumulated message. `decision: "plan"` cannot
invoke planning until this validation succeeds.

### 7.3 Transient delta protocol

The closed Utility event contract gains a versioned transient reply-delta event:

```ts
interface TaskSessionReplyDeltaV1 {
  readonly schema_version: 1;
  readonly task_session_id: TaskSessionId;
  readonly operation_id: TaskSessionOperationId;
  readonly turn_sequence: number;
  readonly delta_sequence: number;
  readonly text: SafeConversationDelta;
  readonly timestamp: IsoDateTime;
}
```

Deltas are ordered and de-duplicated by operation and delta sequence. They are
not written to the conversation journal. The final validated reply is appended
once as the durable authority, after which the Renderer replaces transient text
with the persisted event.

If the window reconnects, partial transient text may be absent; activity and the
eventual final reply/failure restore from durable state. Late deltas for a
cancelled, replaced, failed, or completed operation are ignored.

## 8. Cancellation And Concurrency

The task-session service owns one active operation record per task session with
an operation ID and `AbortController`. Send/Start rejects a second concurrent
conversation operation for the same task. The controller covers context load,
document/Skill resolution, conversation streaming, and the transition into a
plan attempt.

Cancel semantics are phase-aware:

- active conversation: abort the conversation controller;
- active planning attempt: abort/cancel the linked Agent session through the
  existing planner boundary;
- active Pipeline run: call the existing deterministic run cancellation;
- no active work: return the current detail idempotently.

The cancellation command is handled concurrently with the long-running send
command. The cancelled operation seals running activity, appends one durable
cancelled failure/notice, publishes the resulting detail, and leaves the task in
an editable state. Completion and cancellation use operation identity plus
compare-and-swap so a late completion cannot overwrite cancellation.

The Start/Cancel control switches to Cancel as soon as the operation is locally
accepted. It does not wait for a persisted planning phase or Agent session ID.

## 9. Turn-Scoped Failures

### 9.1 Durable failure event

The conversation event union gains a strict `assistant.failure` payload with no
free-form internal error text:

```ts
interface TaskAssistantFailureV1 {
  readonly type: "assistant.failure";
  readonly stage:
    | "context"
    | "conversation"
    | "planning"
    | "cancellation";
  readonly code: PublicErrorCode;
  readonly reason?: BoundedPublicReasonCode;
  readonly retryable: boolean;
}
```

The event is appended to the active turn before the failed request settles. It
is idempotent by task operation ID. Existing `system.notice` events remain
readable and are projected into the nearest turn using their existing bounded
notice/code fields.

### 9.2 Presentation

A failed assistant bubble contains:

1. localized failure stage and explanation;
2. the stable safe error or reason code;
3. whether retry is appropriate;
4. one relevant action, such as retry, edit the request, or review model
   configuration.

If safe reply text was streamed before failure, the bubble marks it as incomplete
and places the failure beneath it. It is not presented as a successful durable
assistant reply. A planning failure appears beneath the assistant text and
process disclosure in the same turn; no empty page-level error banner is added.

The route-level banner is reserved for failures that cannot belong to a turn,
including task detail load failure, task record corruption, unavailable Utility
generation, and persistence failure before a user message can be durably
appended. Turn and route errors are never duplicated.

No error projection exposes raw exception messages, HTTP bodies, Provider
payloads, prompts, credentials, endpoints, local paths, stack traces, or
unbounded metadata.

## 10. Legacy-History Import Removal

The user-facing **Import legacy history** toolbar and empty-state actions are
removed. The active source-product ingestion capability is also removed from
the closed application surface:

- Preload history API method and IPC channel;
- Main directory picker and short-lived import grant;
- Utility import command/event and client request;
- desktop history service import entry;
- the legacy directory importer composition and import-only contracts;
- tests and localized copy whose sole purpose is initiating a new legacy import.

This is not replaced with **Import task**, because current onePix export ZIPs do
not have a matching import contract.

The change does not delete user data. Repository-owned read/projection support
needed to display already-normalized `legacy-history` records may remain so an
existing local record is not made unreadable by a UI cleanup. It receives no new
ingestion route and does not invoke or bundle the legacy runtime. A future
onePix task-package import would require a separate versioned format and design.

## 11. Compatibility And Recovery

- Existing task-session and conversation JSON remains readable.
- Existing turns without explicit failure events use current notice/error
  fallback projection.
- Existing task sessions without persisted Agent composition configuration use
  automatic defaults.
- Existing non-streaming Providers use immediate buffered replies.
- Existing Agent plan bundles, approvals, Pipeline runs, task history, save
  video, and export packages are unchanged.
- Existing already-imported history is not deleted.
- No source-product runtime or source tree is modified or invoked.

Streaming deltas are presentation state and never become recovery authority.
The final decision, assistant reply/failure, plan attempt, and Pipeline run remain
durable JSON sources of truth.

## 12. Error Handling And Safety Invariants

- every external request receives a bounded deadline and AbortSignal;
- output, SSE frame, delta, journal, and page sizes remain bounded;
- incomplete JSON never becomes a durable reply or planning input;
- no plan starts before full conversation-decision validation;
- no execution starts before full plan validation and approval;
- no streamed delta contains raw Provider transport data;
- one failed observer cannot interrupt persistence or other subscribers;
- cancellation and terminal completion are idempotent and race-safe;
- unsupported streaming falls back to immediate complete output, not animation;
- context, Skill, and model settings are persisted before they authorize work;
- Renderer remains unable to access Node.js, arbitrary IPC, credentials, or
  unrestricted filesystem APIs.

## 13. Verification And Acceptance

Implementation follows test-first development. Focused tests must cover:

### Sidebar

- outside pointer closes a row menu;
- inside pointer does not close before action handling;
- Escape closes and restores focus;
- Project and Other labels navigate directly;
- chevron and row actions do not navigate;
- history icon buttons are absent;
- labels use pointer cursor and rename fields use text cursor.

### Composer and durable configuration

- new and existing Agent tasks use the established task settings, textarea,
  context, Skill, model, and one-control layout;
- the first Start persists and navigates before Provider work;
- context, Skills, and model settings restore after reopen;
- Start changes to Cancel during conversation, planning, and execution;
- a second concurrent turn is rejected safely.

### Turn projection and failures

- process events appear only in their owning assistant bubble;
- current work updates live and completed work collapses;
- old journals group deterministically without migration;
- conversation, stream, and planning failures render in the owning reply bubble;
- route-level errors are not duplicated for turn-scoped failures;
- retryable state and safe code are visible after reopening the task.

### Streaming

- SSE frames split across arbitrary byte boundaries decode correctly;
- JSON escapes, Unicode, and surrogate pairs reconstruct correctly;
- unsafe or oversized incremental text is never published;
- valid deltas render before final response completion;
- final reply replaces transient state exactly once;
- unsupported bindings display the full reply immediately;
- no post-first-delta automatic retry occurs;
- cancellation stops publication and ignores late chunks;
- malformed/truncated final JSON cannot start planning.

### Legacy import removal

- History toolbar and empty state have no import action;
- Renderer/Preload cannot invoke a legacy import channel;
- Utility no longer accepts a legacy import command;
- existing normalized history remains readable;
- task export and save-video still work.

After the final code change, run `pnpm verify:task` exactly once. Full E2E,
packaging, Release Hardening, performance, stability, and supply-chain gates are
omitted unless the task verifier escalates or the implementation changes those
systems. The passing task-verification result is invalidated by any later code
change.

## 14. Cost And Risk Boundary

The selected streaming path uses one conversation model request and therefore
does not materially increase Provider token cost. It improves time to first
visible reply while leaving total model completion and structured planning time
approximately unchanged.

The engineering risk is medium for the OpenAI-compatible conversation path and
medium-high if every Provider dialect must stream in the first release. This
design limits the first implementation to explicitly supported bindings and
requires buffered fallback elsewhere. The highest-risk areas are incremental
JSON/safety decoding, abort and late-event races, and transient/durable
reconciliation. The unchanged buffered task planner remains low risk.
