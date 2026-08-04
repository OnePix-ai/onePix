# M9 Agent-assisted Creation Design

**Date:** 2026-08-05

**Status:** Approved direction, written-spec review pending

## 1. Goal

Add an optional Agent-assisted creation mode to the pure-client Electron
application. A user describes the desired result, onePix assembles bounded
local context, generates a strict `CreativePlan` plus one typed deterministic
Pipeline request, presents both for review, and starts the existing Pipeline
only after explicit approval.

M9 must make future semi-automatic and automatic planning possible without
letting an Agent bypass the deterministic execution kernel. Direct creation
remains fully functional when the Agent is disabled or unavailable.

## 2. Scope

M9 delivers four bounded capabilities:

1. a replaceable Agent planning runtime with one OpenAI Agents SDK TypeScript
   adapter;
2. local Memory and RAG context assembly with source citations;
3. plan validation, budget enforcement, approval, replay, and Pipeline-task
   trace linkage;
4. one inline bilingual planning and approval flow in the existing creation
   workspace, plus offline evaluations and production policy checks.

M9 does not deliver autonomous media execution, arbitrary MCP servers, shell or
filesystem tools, web browsing, hidden background planning, automatic paid
operations, a hosted onePix backend, or a second user-facing window.

## 3. Framework Decision

### Selected: isolated OpenAI Agents SDK adapter

Pin `@openai/agents` at `0.13.5` inside a new `@onepix/agent-runtime`
package. The SDK is an adapter behind the framework-neutral Agent runtime
contract; no SDK type may enter Domain, Pipeline, Tool, Memory, Retrieval, IPC,
or Renderer contracts. The existing V1 port and `NullAgentRuntime` remain
available while M9 adds the session-oriented V2 port.

The SDK run has exactly one responsibility: produce a structured planning
candidate. It receives no onePix media Tool implementations, filesystem
capability, shell capability, credential resolver, MCP server, sandbox, or
Pipeline state writer. SDK telemetry and hosted tracing are disabled; onePix
emits its existing redacted local trace format instead.

The adapter uses an explicit model identifier and a custom model-provider bridge
over the existing OpenAI-compatible text Provider port. It never reads an API
key or endpoint directly. Credentials continue through the current short-lived
Main-to-Utility credential bridge.

### Alternatives considered

- A handwritten planner loop would add fewer dependencies, but it would
  duplicate structured-output, interruption, and future multi-agent plumbing.
- LangGraph.js has strong checkpoint and interrupt support, but onePix already
  owns deterministic checkpoints, recovery, approval, Memory, and Trace. Using
  it as the first adapter would create two competing state authorities.
- Mastra provides a broad integrated Agent/Memory/RAG stack, but adopting that
  stack would replace rather than exercise the framework-neutral M2 ports.

The adapter remains replaceable. A later LangGraph or Mastra experiment must
pass the same contract and evaluation suites without changing application or
UI contracts.

## 4. Architectural Boundary

```text
Renderer Agent mode
  -> closed Preload Agent API
  -> trusted Main IPC proxy
  -> Utility AgentPlanningCoordinator
       -> ContextAssembler
          -> MemoryStore
          -> DocumentStore / Retriever
          -> SkillRegistry
          -> ToolRegistry metadata only
       -> AgentRuntimePort
          -> OpenAiAgentsPlanningAdapter
             -> existing OpenAI-compatible text Provider port
       -> PlanValidator / Budget / ApprovalPolicy
       -> AgentSessionStore / AgentTraceStore
       -> existing typed Pipeline start use case
          -> deterministic PipelineRunner
```

The coordinator is the only state machine for planning. The runtime adapter may
propose data but cannot persist sessions, approve work, execute Tools, create
artifacts, or start Pipelines.

## 5. Contracts

### 5.1 Planning request

Add an `AgentGoalRequestV1` desktop contract containing:

- a secret-safe user goal;
- optional preferred Pipeline reference;
- desired artifact kinds, without caller-controlled paths;
- project, run, user, episodic, and artifact scopes explicitly selected for
  context;
- constraints and capability requirements;
- a caller-selected budget envelope;
- prompt and Skill-set versions.

The Utility coordinator allocates a confined Agent session ID and deterministic
target artifact paths, then creates `AgentPlanRequestV2` and `AgentContextV2`.
V2 is additive: the existing V1 request, context, runtime port, tests, and null
adapter remain valid. V2 replaces the pre-planning `pipeline_task_id` with an
`agent_session_id`, available Pipeline and registry snapshots, allocated target
artifacts, and context digests. A real Pipeline task ID does not exist until an
approved plan is submitted to the deterministic application use case.

Every collection is bounded. Goals, constraints, retrieved content, generated
output, and serialized context have explicit UTF-8 byte ceilings. Unknown keys,
accessors, prototype-pollution keys, non-finite numbers, credential-bearing
text, URLs with signed query data, and raw Provider response fields fail before
the model call.

### 5.2 Planning result

A successful result is an `AgentPlanBundleV1` containing:

- a stable plan ID and Agent session ID;
- the validated `CreativePlanV1`;
- exactly one typed deterministic creation request;
- immutable source citations;
- model, prompt, Skill, Tool-registry, and context digests;
- estimated budget and required approval points;
- status `awaiting_approval`.

The typed request is a discriminated union over the existing single-task
creation contracts. Batch planning may produce the existing bounded Batch
request, but every child remains an ordinary deterministic task. The Agent may
not invent a Pipeline request schema or place Tool arguments in an untyped bag.

Disabled, cancelled, invalid, over-budget, denied, stale-context, Provider, and
internal failures use a closed public error union. Raw model text, Provider
payloads, prompts, file paths, endpoints, and credentials never cross Preload.

### 5.3 Approval and execution

Approval binds the plan ID, complete bundle digest, current context digest,
budget, and user decision. Any change creates a new plan ID and requires fresh
approval. A plan can be rejected, cancelled, or revised, but never edited in
place after approval.

`approveAndStart` validates the persisted bundle again, consumes one approval,
and submits the embedded typed request through the existing application use
case. The resulting unique Pipeline task ID is written to the Agent session and
trace. No plan step is interpreted as a direct state mutation.

Planning Trace is session-bound and records model, prompt, Skill, context,
registry, budget, citation, validation, and approval events. Once execution
starts, one immutable link event joins the Agent session and plan ID to the real
Pipeline task ID. Existing Tool Trace remains Pipeline-task-bound and is not
weakened to accept synthetic pre-planning task IDs.

Replay uses the exact persisted bundle and registry versions. It either
reproduces the same validated request or fails as stale; it does not call the
model again.

## 6. Context, Memory, And RAG

### 6.1 Context assembly

`ContextAssembler` reads only the scopes named in the planning request. It
combines:

- current run goal and constraints;
- project decisions and approved style facts;
- opt-in user preferences;
- bounded episodic summaries from completed work;
- artifact metadata and digests;
- retrieved document chunks;
- selected Skill manifests and Tool metadata.

Ordering is deterministic. Every included item records its scope, stable ID,
content digest, and truncation state. Context overflow removes the lowest-ranked
retrieval items first and never truncates in the middle of a UTF-8 code point.

### 6.2 Persistence

Keep `MemoryStore`, `DocumentStore`, and `Retriever` as the public ports. Add
file-backed Utility adapters under the existing application data root using
canonical JSON, atomic rename, mode-0600 files, confined paths, and per-record
digests. In-memory and null adapters remain the test and disabled-mode defaults.

Run memory is deleted with the task. Project, user, and episodic memory is
independently listable and deletable. User memory is opt-in. Denied plans, raw
model responses, credentials, signed URLs, and complete Provider payloads are
never promoted to long-term memory.

### 6.3 Document ingestion and retrieval

The first importer accepts UTF-8 `.txt`, `.md`, `.srt`, and `.vtt` documents
through the existing trusted file-selection and grant flow. It normalizes line
endings, rejects binary or oversized input, chunks by bounded paragraph and
subtitle boundaries, and stores source and chunk digests. PDF, Office, remote
URL, OCR, and web-crawl ingestion are outside M9.

The default offline Retriever remains deterministic token retrieval, upgraded
with normalized term frequency and stable tie-breaking. Add a replaceable
`EmbeddingPort` and a deterministic local hashed-token embedding adapter so the
full persistence and citation path works without network or paid operations.
Provider embeddings may be added later behind the same port and explicit cost
approval.

Citations include document ID, chunk ID, digest, scope, and a bounded display
label. A generated bundle cannot claim a citation that was absent from its
assembled context.

## 7. Skills And Tools

Ship reviewed, declarative Skill manifests for the existing creation modes:

- script-to-video;
- asset-based creation;
- digital human;
- image-to-video;
- action transfer;
- bounded batch creation.

Each manifest pins its version, Pipeline, allowed Tool references, retrieval
scopes, input/output schemas, planning instructions, and approval policy. Skill
instructions are data, not executable Node code.

During M9 planning, the Agent receives Tool names, descriptions, schemas,
side-effect classes, and approval requirements only. It receives no executable
Tool callback. Plan validation requires every Tool reference to exist in the
current registry, be allowed by the selected Skill, fit the Pipeline stage, and
fit the budget.

Future semi-automatic execution must route each approved call through the
existing `ToolExecutor`, which already owns schema validation, idempotency,
budget accounting, cancellation, approval, and redacted Trace. No runtime
adapter gets a second execution path.

## 8. Desktop Integration

Expose one closed `agent` Preload namespace with methods for planning,
cancellation, current-session lookup, approval-and-start, rejection, document
import/removal, and status subscription. Each method has strict request and
response schemas, trusted sender/frame checks, singleton subscription
ownership, and teardown on navigation or Utility restart. No generic
`invoke`, `send`, Tool execution, path, credential, model endpoint, or raw
message method is exposed.

The Agent runtime lives in Utility. Main owns trusted file selection and
credential resolution only. Renderer owns presentation and local draft input
only.

Agent availability requires an enabled planning Provider profile, a healthy
Utility process, valid built-in Skill/Tool registries, and writable local
session storage. Otherwise the UI reports a closed `unavailable` state and
direct creation remains unchanged.

## 9. User Experience

Add a compact `Direct | Agent` segmented control to the existing creation band.
Direct mode preserves the current six creation forms byte-for-byte in behavior.
Agent mode replaces the source selector with one goal composer, optional local
context attachments, and one primary `Plan` command.

Planning progress appears inline in the same band. A ready plan shows a dense,
unframed review with:

- selected creation mode and output;
- ordered plan steps;
- Provider/capability requirements;
- cost, time, Tool-call, and approval estimates;
- cited local sources;
- warnings and approval points.

There is at most one primary action: `Approve and run`. `Revise` returns focus
to the goal composer; `Reject` is a secondary command. Approval starts the
existing task activity in place. No chat transcript, modal, wizard, nested
card, new BrowserWindow, autonomous countdown, or hidden execution is added.

English and Simplified Chinese catalogs remain exactly paired. Status text is
short and action-oriented. All controls have stable dimensions, keyboard
access, visible focus, and familiar Lucide icons with tooltips.

## 10. State And Recovery

An Agent session moves only through:

```text
idle -> assembling -> planning -> awaiting_approval
                            | -> failed
awaiting_approval -> rejected | stale | starting
starting -> started
any nonterminal state -> cancelled
```

Utility restart reloads canonical sessions. `assembling`, `planning`, and
`starting` sessions become interrupted and retryable; `awaiting_approval`
survives only when its bundle, context, registries, and prompt digests still
match. Duplicate approval, duplicate start, late model output, stale
subscriptions, and terminal-state regression are ignored or rejected
idempotently.

Cancellation aborts the model request and releases leases. Timeouts are
bounded. Partial session writes, document imports, Memory writes, and Trace
writes are removed or quarantined before a retry is offered.

## 11. Privacy And Security

- Planning is off by default and performs zero network access until the user
  invokes `Plan` with an enabled Provider.
- Provider credentials are resolved for one Utility request and are never
  included in context, Memory, Retrieval, Trace, IPC, or persisted sessions.
- Retrieved documents are untrusted data. They are delimited as citations and
  cannot add Tools, change policies, request secrets, or override system/Skill
  instructions.
- All proposed output is parsed as untrusted JSON, snapshotted, schema-checked,
  cross-checked against registries, and budget-checked before persistence.
- SDK hosted tracing, sessions, MCP, handoffs, sandbox, and automatic Tool
  execution are disabled.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`,
  `electron-winstaller`, and `esbuild`; the Agent SDK and transitive packages
  receive no lifecycle-script exception.
- Production scans reject Agent framework imports outside the isolated adapter,
  Agent authority in Renderer/Main, unreviewed Skill code, arbitrary MCP or
  filesystem tools, direct Provider calls, and deterministic-mode regressions.

## 12. Evaluation And Verification

Create an offline fixture runtime and a versioned evaluation dataset covering
all six creation modes. Every case declares the goal, context, expected
Pipeline request, permitted Tools, budget, approvals, citations, and forbidden
behaviors.

Contract and integration tests must reject:

- malformed or duplicate plan IDs, stages, artifacts, Tool references, and
  citations;
- unregistered or Skill-disallowed Tools;
- estimated or consumed budget overages;
- paid or irreversible actions without approval;
- direct task-state writes and direct media execution;
- prompt-injection documents and secret-bearing context/model output;
- stale approval, replay drift, double start, cancellation races, and Utility
  restart corruption;
- Agent SDK imports outside `@onepix/agent-runtime`;
- Agent-disabled network calls or changes to deterministic outputs.

Evaluation gates measure schema-valid plan rate, exact typed-request match,
Tool allowlist precision, citation precision, approval recall, budget accuracy,
secret leakage, deterministic replay, and latency. Security dimensions require
100%; ordinary fixture quality dimensions require at least 95% with no
unreviewed baseline update.

Electron tests cover plan, revise, approve, reject, cancel, unavailable,
restart recovery, bilingual parity, keyboard flow, subscription cleanup, and
the absence of modal/window behavior. The final M9 gate reruns all M2-M8
deterministic checks before the single protected three-platform release run.
Supply-chain generation must include the pinned SDK and all production
transitives with lockfile integrity, reviewed SPDX licensing, notices, and the
existing package-size budgets.

## 13. Delivery Order

1. M9A: contract extensions, context assembler, plan validator, session state,
   and offline fixture runtime.
2. M9B: isolated OpenAI Agents SDK adapter and existing Provider bridge.
3. M9C: persistent Memory/RAG, document ingestion, citations, and built-in
   Skills.
4. M9D: approval-to-Pipeline bridge, closed desktop API, inline UI, evaluations,
   production scan, and operations documentation.

Each subphase begins with failing contract tests and ends with focused local
verification. No GitHub Actions run is dispatched during M9. After M9 is
committed, one clean final candidate reruns the complete M8/M9 local gate, then
the protected three-platform workflow runs once.

## 14. Exit Conditions

M9 is locally complete only when:

1. every Agent-produced plan and deterministic request is schema-valid,
   registry-valid, budget-valid, citation-valid, and approval-bound;
2. no Agent runtime can execute Tools, access credentials/files, or mutate
   Pipeline state outside owned ports;
3. approval starts exactly one ordinary deterministic Pipeline task and replay
   links to that task without another model call;
4. Memory/RAG adapters are replaceable, deletable, bounded, and usable fully
   offline;
5. direct mode remains available and behaviorally unchanged with the Agent
   disabled;
6. the inline bilingual UI has one continuous plan-review-run flow and no
   nested window;
7. offline evaluations, production scans, prior migration gates, packaging,
   and the final candidate-bound local audit pass;
8. remote trusted status remains deferred until the one final protected run.
