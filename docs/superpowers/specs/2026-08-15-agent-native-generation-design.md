# Agent-native Generation Design

**Date:** 2026-08-15

**Status:** Approved by explicit user authorization to design and implement without a review pause

## 1. Outcome

onePix exposes two peer creation entrances:

- **Direct** accepts explicit parameters and starts a typed deterministic Pipeline request.
- **Agent** accepts an outcome, context, constraints, and an autonomy budget. A manager Agent decomposes the goal, delegates bounded tasks to worker Agents, observes results, repairs recoverable failures, and finishes only when the requested artifact and evidence exist.

Both entrances converge on the same Pipeline kernel, Provider ports, artifact store, history, budgets, approvals, and traces. The Agent entrance has broader orchestration authority, never a second media execution path.

## 2. Existing-system diagnosis

M9 already provides a strong planning boundary: declarative Skill manifests, read-only Tool metadata, bounded RAG, a structured plan, one explicit approval, and one typed Pipeline request. Its deliberate limitations are now the upgrade boundary:

- the model is single-turn and planning-only;
- exactly one request is produced;
- there are no executable Agent commands, file commands, worker Agents, replanning turns, or completion evaluation;
- the session becomes `started` as soon as a Pipeline task is dispatched and does not own an end-to-end Agent run;
- built-in Skills describe how to plan a workflow but do not expose an executable command surface.

The existing deterministic kernel, ToolExecutor, SkillRegistry, retrieval, persistence, Provider bridge, and Direct UI are retained as foundations. Legacy compatibility is not a design constraint.

## 3. Approaches considered

### 3.1 Selected: onePix-owned manager loop

onePix owns the run state machine, task graph, budgets, approvals, observations, retries, cancellation, persistence, and trace. Model adapters return strict decisions only. The manager delegates a bounded task; a worker can call only the commands admitted by its selected Skill. Command results return as observations for the next decision.

This creates one authority, keeps all SDKs replaceable, supports deterministic fixtures, and allows a failed or low-quality result to cause a bounded new decision.

### 3.2 Rejected: SDK-native handoffs and executable tools as authority

Native handoffs and agents-as-tools are useful adapter primitives, but allowing an SDK runner to own the durable session and invoke onePix effects would create competing state, retry, approval, and trace authorities. SDK-native orchestration may be used inside an adapter only when every handoff is projected back into onePix decisions before effects occur.

### 3.3 Rejected: compile the goal once into a static workflow

A static DAG is simple and replayable, but it is equivalent to a more elaborate M9 plan. It cannot evaluate intermediate media, recover intelligently, or ask a specialist to revise one failed sub-result. Static DAGs remain an optimization for already-known deterministic portions of a run.

## 4. Architecture

```text
Renderer: Direct | Agent
                     |
                     v
        closed Main/Preload Agent API
                     |
                     v
Utility AgentRunService ------------------------------+
  |                                                    |
  +-> AgentExecutionOrchestrator (state authority)     |
       |                                               |
       +-> ManagerDecisionPort                         |
       |    plan / delegate / request approval / finish|
       |                                               |
       +-> AgentWorker                                 |
       |    +-> WorkerDecisionPort                     |
       |    +-> Skill command whitelist                |
       |    +-> AgentCommandExecutor ------------------+
       |          |                                    |
       |          +-> pipeline.execute -> PipelineRunner
       |          +-> workspace.list/read/write -> confined workspace adapter
       |          +-> artifact.inspect -> media metadata/evaluation port
       |
       +-> run store / task ledger / redacted trace
```

The OpenAI Agents SDK remains isolated in `@onepix/agent-runtime`. It may produce structured manager and worker decisions, but receives no raw Node filesystem, Provider credential, unrestricted IPC, FFmpeg, storage implementation, or direct Pipeline callback.

## 5. Manager and worker responsibilities

### Manager Agent

The manager owns outcome decomposition, dependency ordering, worker selection, retry/revision decisions, approval requests, and completion evaluation. It never executes shell commands and never writes an arbitrary path. It may request a file command only when a durable intermediate artifact or user-requested output makes the write necessary.

Each manager turn sees only the goal, current bounded task ledger, admitted Skill summaries, artifact summaries, remaining budget, and redacted failures. A decision is one of:

- `delegate`: add one bounded worker task with a Skill and command allowlist;
- `request_approval`: pause before a cost, external write, destructive action, or budget expansion;
- `finish`: return a result only when required artifact/evidence predicates pass;
- `fail`: stop with a closed public failure.

### Worker Agent

A worker receives one task, one Skill version, explicit inputs, dependency outputs, a command allowlist, and a per-task turn/budget limit. It can request one command per turn or return a structured task result. It cannot create workers, change the graph, broaden permissions, persist session state, approve itself, or bypass the command executor.

Workers are isolated logically even when they share a model adapter. Parallel execution is allowed only for dependency-independent tasks whose declared output paths and side-effect classes do not conflict. The first implementation uses deterministic scheduling and exposes concurrency as a bounded policy rather than assuming parallelism is always safe.

## 6. Skills and commands

A Skill is an immutable, versioned execution package rather than prompt text alone. Its manifest declares:

- purpose, input/output JSON schemas, instructions, and completion criteria;
- Pipeline reference when the Skill wraps a complete workflow;
- allowed command references and approval policy;
- worker role, maximum turns, retry ceiling, and retrieval scopes;
- artifact kinds it consumes and produces.

The first executable command catalog is deliberately small:

| Command | Side effect | Purpose |
|---|---:|---|
| `pipeline.execute@1.0.0` | external cost/local write | Submit one of the six typed creation requests through the existing Pipeline start port. |
| `workspace.list@1.0.0` | none | List bounded entries below a run workspace. |
| `workspace.read-text@1.0.0` | none | Read bounded UTF-8 text from a granted relative path. |
| `workspace.write-text@1.0.0` | local write | Atomically write bounded UTF-8 text to an allocated relative path. |

Workflow Skills wrap script-to-video, asset-based creation, digital human, image-to-video, action transfer, and bounded batch generation. Pipeline nodes remain deterministic internal steps; nodes that need independent Agent use become commands only when they have a stable schema, useful standalone result, and an owned application port. This avoids turning every implementation detail into an unstable public tool.

## 7. File policy

AI decides whether a file operation is useful; code decides whether it is allowed.

- All paths are normalized relative paths below one run workspace; absolute paths, traversal, symlinks, devices, URLs, and caller-controlled application paths are rejected.
- Reads are UTF-8, size-bounded, and returned with a digest and truncation flag.
- Writes are atomic, size-bounded, keyed/idempotent, and require an allocated target path. Parent creation is owned by the adapter.
- The manager does not receive an unrestricted filesystem object. The worker command receives a revocable capability for the duration of one admitted call.
- Media artifacts stay in the artifact store. File commands are for JSON task artifacts, scripts, subtitles, manifests, reports, and user-requested exports.

This modifies the requested implementation detail: the manager schedules file writes but a deterministic file command performs them. That is safer and more testable than direct model writes while preserving the intended capability.

## 8. Run state and data model

The source of truth is a canonical `AgentRunV1` JSON artifact:

```text
created -> running -> awaiting_approval -> running -> completed
                   |                                  |
                   +-> cancelled / failed <-----------+
```

The run contains a stable run ID, goal, autonomy policy, revision, remaining budget, task ledger, artifacts, approvals, event sequence, and final result. Each task moves through `pending -> running -> completed | failed | cancelled`, records its Skill and worker role, and stores only schema-validated command observations.

Optimistic revision checks make transitions idempotent. Recovery marks an in-flight worker turn interrupted, preserves completed command results, and resumes from the last canonical ledger. A keyed command is replayed by key; an unsafe command is never replayed automatically.

## 9. Desktop experience

The existing segmented `Direct | Agent` surface remains the peer entrance. The Agent composer changes from “Plan” to outcome execution:

- the primary action is `Run with Agent`;
- the user selects an autonomy envelope (safe local actions, approved budget, and whether cost checkpoints may be grouped);
- the run view shows manager status, active worker, task ledger, artifacts, budget, and the next approval if any;
- the user can pause/cancel and can inspect the immutable plan/trace, but does not need to approve every safe local step;
- external cost, irreversible action, target expansion, or budget expansion still pauses explicitly.

Direct forms remain unchanged and use the same deterministic execution services.

## 10. Failure, quality, and completion

Failures are classified as invalid model decision, command denied, command failed, budget exhausted, approval denied, interrupted, quality threshold not met, or internal error. Raw model/provider payloads and paths never cross Preload.

A worker may retry only a retryable command within its Skill ceiling. The manager may revise or delegate a repair task within the global ceiling. Completion requires:

- every required task is terminal and successful;
- required artifact kinds exist and validate;
- no unresolved approval or failed dependency remains;
- the manager's structured completion result passes deterministic predicates.

The model's statement “done” is never sufficient by itself.

## 11. Verification

Tests cover strict schemas, task transitions, dependency ordering, worker isolation, command admission, file confinement, idempotency, cancellation, budget exhaustion, recovery, multi-worker synthesis, and Direct/Agent peer UI behavior. Offline fixtures cover all six workflow Skills. Production scans continue to reject Agent SDK imports outside the adapter and add rejection of direct Node filesystem or Pipeline authority in manager/worker model adapters.

The architecture follows the current [official OpenAI model guidance](https://developers.openai.com/api/docs/guides/latest-model): define autonomy and approval boundaries centrally, expose only relevant tools, prefer direct calls when each result changes the next decision or an approval is required, and evaluate final artifacts rather than call count alone.

## 12. Delivery boundary

This implementation establishes the production architecture and a complete deterministic vertical slice: strict run contracts, manager/worker orchestration, executable Skill command catalog, confined file commands, Pipeline delegation, JSON/CLI validation, Utility integration at the approved execution boundary, and focused tests. Provider-backed manager/worker adapters can then replace deterministic decision ports without changing application, Pipeline, command, or desktop contracts.
