# Agent Process Visibility Design

**Date:** 2026-08-28
**Status:** Approved in chat
**Product:** onePix (`一素`)

## 1. Outcome

onePix Agent conversations expose the real planning work that already happens:
model selection, Skill application, Memory loading, Knowledge retrieval, Tool
validation or invocation, plan generation, plan validation, and Pipeline start.
Each Agent turn renders a compact process disclosure. Completed work is collapsed
by default, current work names the active step, and a new failure opens the failed
step once so that its safe diagnostic is visible.

The process record is durable. Restarting the application restores the current
Agent session's process, and a started Pipeline task can resolve the planning
process that created it through the persisted `pipeline_task_id` link.

The feature exposes observable system actions and bounded outcomes only. It does
not expose chain of thought, raw Memory or Knowledge content, prompts, Provider
responses, credentials, endpoints, unrestricted paths, or Skill instructions.

## 2. Existing-System Diagnosis

The planning stack already performs the requested work:

- `ContextAssembler` resolves selected Skill manifests and their allowed Tools;
- it loads Memory entries for the selected scopes;
- it retrieves and validates Knowledge chunks against the Document store;
- `DesktopAgentPlanningPreparer` selects a retained Provider snapshot and planning
  model;
- the runtime may return a bounded managed-Tool trace;
- the coordinator normalizes, validates, persists, and starts the plan.

The public conversation cannot show that work because the current boundary
projects only a coarse session status, the final plan, selected Skill references,
citations, and safe failures. `AgentConversationTimeline` therefore renders only
labels such as "Assembling context" or "Planning" before the final plan arrives.
The existing Agent trace is not a substitute: it records execution Tool evidence,
does not cover all planning milestones, and has an audit-oriented payload that
must not become a Renderer contract.

Renderer conversation turns are bounded presentation state. JSON Agent sessions
remain authoritative, but there is no durable process journal associated with a
session or a query that resolves a planning session from a started task.

## 3. Approaches Considered

### 3.1 Selected: independent safe activity journal

Introduce a versioned, bounded activity contract and a dedicated append-only
store keyed by `agent_session_id`. Agent Planning emits observable milestones
through an application port. Desktop Utility persists the safe event before
publishing it, exposes a recovered snapshot with the current session, and resolves
the journal by `pipeline_task_id` for task history.

This keeps activity writes out of the session revision/CAS state machine, supports
live updates and restart recovery, and makes the Renderer projection deliberately
smaller and safer than internal context or trace data.

### 3.2 Rejected: reconstruct activity from the final plan

The final plan can identify a Skill and final citations, but it cannot prove when
Memory or Knowledge was queried, which retrieved items were excluded, whether
Tool metadata was checked, or which step failed before a plan existed. This
approach would fabricate a narrative rather than report actual work.

### 3.3 Rejected: store activity directly in `AgentSessionV1`

Updating a session array for every milestone would increment the same optimistic
revision used by planning, cancellation, approval, and recovery. It would create
write conflicts, duplicate the entire session artifact, and couple UI frequency
to the deterministic state machine. The independent journal avoids that coupling.

### 3.4 Rejected: project the existing raw trace

The trace has a different purpose, incomplete planning coverage, and arguments
that are safe for controlled audit storage but not appropriate as stable UI copy.
Renderer must consume a purpose-built public projection.

## 4. Activity Contracts

### 4.1 Internal persisted event

`@onepix/agent-contracts` owns `AgentActivityEventV1`:

```ts
type AgentActivityKind =
  | "request_resolution"
  | "model_selection"
  | "skill_resolution"
  | "memory_loading"
  | "knowledge_retrieval"
  | "tool_validation"
  | "plan_generation"
  | "managed_tool_invocation"
  | "plan_validation"
  | "task_start";

type AgentActivityStatus =
  | "running"
  | "completed"
  | "skipped"
  | "failed"
  | "interrupted";

interface AgentActivityEventV1 {
  readonly schema_version: 1;
  readonly agent_session_id: string;
  readonly sequence: number;
  readonly activity_id: string;
  readonly kind: AgentActivityKind;
  readonly status: AgentActivityStatus;
  readonly timestamp: string;
  readonly duration_ms?: number;
  readonly detail?: AgentActivityDetailV1;
  readonly error?: AgentPublicErrorV1;
}
```

`activity_id` is a stable identifier for one milestone in one planning attempt.
A running event and its terminal replacement share the same ID. `sequence` is
monotonic within the session and is the ordering and de-duplication authority.

The discriminated detail union permits only bounded safe metadata:

- public Skill `{ id, version }` references;
- public Provider/model display labels and capability purpose, not credentials or
  endpoints;
- selected Memory scopes and retained item count, not record IDs or values;
- Knowledge retrieved count, retained count, final citation count, and existing
  public citation labels;
- Tool `{ id, version }` references for validation and managed Tool names plus
  bounded public citations for actual calls;
- plan step count and public failure diagnostics.

The persisted snapshot contains at most 32 activities, at most 64 references in
one detail, labels of at most 128 characters, and a bounded serialized size.
Unknown fields fail strict Zod parsing.

### 4.2 Public snapshot and live event

`@onepix/contracts` owns a narrower `AgentActivityViewV1` and
`AgentActivitySnapshotViewV1`. Public projection removes internal identity data
that is unnecessary for presentation and preserves only the safe detail
variants. The public snapshot includes `record_status: "available" | "missing" |
"unavailable"`; an available snapshot carries the persisted activities, a
missing snapshot marks a legacy or not-yet-recorded journal, and an unavailable
snapshot marks a storage failure without carrying a free-form diagnostic.

The existing current-session response gains an optional `activity` snapshot for
backward-compatible restoration. A distinct `agent.activity` Utility event carries
one public event for low-latency updates without repeating the full session.
Main and Preload continue exposing closed, schema-validated APIs only.

For a started task, a read-only `activityForTask(taskId)` query returns the same
snapshot only when a persisted Agent session owns that `pipeline_task_id`.

## 5. Persistence And Recovery

`FileAgentActivityStore` uses the existing private Agent record-file primitives
under an `agent-activities` namespace. One strict snapshot is stored per Agent
session. The store provides:

```ts
interface AgentActivityStore {
  get(agentSessionId: string): Promise<AgentActivitySnapshotV1 | undefined>;
  append(event: AgentActivityEventV1): Promise<AgentActivitySnapshotV1>;
  interruptOpen(agentSessionId: string, timestamp: string): Promise<AgentActivitySnapshotV1>;
}
```

Append holds the existing per-record lease, rejects non-monotonic sequences,
replaces the current value when an `activity_id` receives a newer status, and
persists before returning. Terminal activities cannot return to `running`.

During Utility initialization, every recovered non-terminal Agent session seals
its open activities as `interrupted`. A later legitimate replay creates new
activity IDs; it does not rewrite historical activity.

Activity persistence is observability, not execution authority. If the journal
cannot be read or written, planning and deterministic Pipeline execution continue.
The Utility emits a bounded `record_unavailable` public state so the disclosure
can say that some process details are unavailable. An activity-store failure must
never replace the primary Agent result or public planning error.

The existing persisted `pipeline_task_id` is the task-to-session link. Task lookup
scans the bounded Agent session repository using an indexed in-memory map rebuilt
at initialization; no Renderer-provided session identity becomes authority.

## 6. Planning Instrumentation

`@onepix/agent-planning` defines an optional `AgentActivitySink` port. Its methods
accept safe typed milestones, never raw context values. A no-op implementation
keeps non-desktop and test composition compatible.

The coordinator and preparer emit events around actual boundaries:

1. request resolution starts and completes after Pipeline and Skill selection;
2. model selection completes after the retained Provider snapshot resolves;
3. Skill resolution completes after every manifest is present;
4. Memory loading completes with the number actually retained;
5. Knowledge retrieval completes with retrieved and context-retained counts;
6. Tool validation completes after Skill allowed Tools match the registry;
7. plan generation runs around the Provider request;
8. actual managed Tool trace entries become invocation activities after the
   Provider returns; selected-but-unused managed Tools are not shown as calls;
9. plan validation runs around normalization and validation;
10. task start runs around the existing deterministic start port.

Every caught planning failure terminates the currently open activity with the
same bounded `AgentPublicErrorV1` that the coordinator persists. Cancellation or
application shutdown interrupts open work. Zero results are valid completed or
skipped outcomes with explicit counts; they are never rewritten as successful
matches.

`ContextAssembler` returns an `AgentContextAssemblyReportV1` alongside the
context. The report contains only counts and public references, so higher layers
can emit a coherent terminal milestone without inspecting raw context content.
The assembler may also notify a sink at Memory and Knowledge boundaries to keep
the active step current during a long assembly.

Managed Tool evidence is sourced from the runtime's existing bounded managed
Tool trace. Tool registry validation is labelled as validation, never invocation.

## 7. Desktop Data Flow

```text
Agent planning boundary
  -> AgentActivitySink receives safe milestone
  -> Utility appends to FileAgentActivityStore
  -> persisted snapshot is authoritative
  -> Utility publishes agent.activity(sequence, event)
  -> Main filters by the subscribed owned session/task
  -> Preload validates and forwards the closed event
  -> useAgentSession merges by session + sequence
  -> AgentProcessDisclosure renders current snapshot
```

Initial and recovery flow:

```text
Renderer subscribes first
  -> Renderer requests agent.current
  -> response includes session + persisted activity snapshot
  -> hook merges any newer already-received sequence
```

Task-history flow:

```text
Renderer requests activityForTask(task_id)
  -> Main validates sender and task ID
  -> Utility resolves persisted Agent session by pipeline_task_id
  -> returns read-only activity snapshot or null
```

Session ownership checks remain mandatory for live subscriptions and mutation.
The task-history query is read-only and follows the same trusted task-access
policy as existing history APIs.

## 8. Conversation Interaction

Each Agent assistant turn renders `AgentProcessDisclosure` before its final plan
or failure reply.

Collapsed summaries are derived from structured activity data:

- running: `Planning · Retrieving knowledge`;
- completed: `Completed 8 steps · 2 memories · 4 knowledge citations · 1 Skill`;
- failed: `Failed during plan validation · View details`;
- missing or empty legacy session: `No process record`;
- damaged or unavailable journal: `Some process details are unavailable`.

Expanded content is an ordered vertical activity list. Every row has a status
icon, localized title, optional duration, and safe structured details. Memory
shows scopes and count. Knowledge shows retrieved, retained, and cited counts
plus public citation labels. Skill and Tool rows show exact public references.
Model rows use Provider/model display labels already permitted by the capability
catalog; profile, Provider, and model IDs are not primary visible copy.

Interaction rules:

- completed and historical disclosures are collapsed by default;
- the collapsed running row always names the current activity;
- the first newly received failure expands its disclosure once and moves focus
  only when the user's current focus is already inside that Agent turn;
- a user collapse is respected and is not reopened by duplicate events;
- a user who scrolls upward is not forced to the bottom by activity updates;
- returning to the bottom resumes follow-latest behavior;
- reloading restores data, not the transient expanded/collapsed preference.

The disclosure is a controlled button and labelled region rather than an opaque
click target. It exposes `aria-expanded`, `aria-controls`, keyboard activation,
semantic lists, `role="status"` for the current activity, and `role="alert"` for
new failures. Historical items are not repeatedly announced by the parent log.

The existing `TaskActivity` and `BatchActivity` remain the Pipeline execution
surface. Process activity stops at successful task start and does not duplicate
Pipeline progress, cancellation, result playback, or retry controls.

## 9. Compatibility, Limits, And Failure Handling

- Existing Agent session files remain schema-version 1 and parse without an
  activity journal.
- Existing current/subscribe clients tolerate the additive optional snapshot and
  ignore the new event until upgraded.
- The activity contract is versioned independently of the session state machine.
- Journals use repository-owned JSON artifacts only and never invoke legacy code.
- Renderer cannot request arbitrary paths, records, prompts, or Provider payloads.
- Invalid stored activity fails closed at the store boundary and projects only a
  bounded unavailable state.
- Activity publication failure does not roll back a persisted event; the next
  snapshot query repairs the Renderer view.
- Duplicate and out-of-order events are ignored by sequence.
- A terminal planning error remains the primary user-facing error; the process
  row adds location and context but never changes retryability or recovery rules.

## 10. Verification

Development follows red-green-refactor with the smallest direct tests first.

1. Agent activity schemas accept every valid bounded detail and reject unknown
   fields, secret-bearing strings, oversized lists, invalid transitions, and
   inconsistent failure states.
2. `FileAgentActivityStore` persists ordered events, replaces a milestone with
   its terminal state, rejects stale sequences, recovers snapshots, and
   interrupts open events after restart.
3. `ContextAssembler` reports the exact Memory, retrieved Knowledge, retained
   Knowledge, Skill, and Tool counts without copying raw content.
4. Coordinator success, zero-result, failure, cancellation, and task-start paths
   emit truthful ordered activities and preserve the primary Agent result when
   activity persistence fails.
5. Managed Tool invocation rows appear only from actual runtime trace entries.
6. Utility current-session and task lookup return persisted activity; activity
   events cross strict Utility, Main, IPC, and Preload boundaries without leaking
   unsafe data or accepting untrusted session ownership.
7. Renderer merges snapshots and events monotonically, renders localized running,
   completed, skipped, interrupted, unavailable, and failed states, defaults to
   collapsed completion, and opens a new failure once.
8. Conversation scrolling follows new work only when already near the bottom.
9. Restart recovery and task-history integration restore the same activity
   snapshot associated with the persisted Session or Pipeline task.
10. Existing planning, approval, recovery, conversation, task activity, security,
    and deterministic Pipeline tests remain green.

After the final source change, run `pnpm verify:task` once as the authoritative
development verification. Full release, packaging, Candidate, performance,
stability, and supply-chain gates remain outside this ordinary task unless the
verifier escalates or a changed subsystem requires them.

## 11. Explicit Non-Goals

- Displaying chain of thought, hidden reasoning, prompts, or raw model output.
- Displaying raw Memory values or Knowledge chunks.
- Turning Skill instructions into Renderer-visible text.
- Replacing the existing plan review or Pipeline activity engine.
- Server-synchronized chat or cross-device process history.
- Editing Memory, Knowledge, Skill, Tool, or Provider configuration from the
  process disclosure.
