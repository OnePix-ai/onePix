# onePix creator decision and execution loop

> Use superpowers:subagent-driven-development for task implementation/review. This is part of the approved v0.7 upgrade, not a replacement for its P0–P4 scope.

**Goal:** Replace planner-only conversation with typed, tool-using creation decisions, execute them through the application session/operation services, and retain exact stage previews across turns.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, sections 5–8, 12.10 and 15.

## Global constraints

- Existing UI navigation, direct form generation and approved-plan execution remain. New interactive controls use existing conversation and preview surfaces.
- The model proposes actions. Application-owned policy, resource scope, budget, revision checks and operation receipts authorize and commit them. Model output cannot confirm its own stage or supply an approval grant.
- The deterministic pipeline/media kernel remains the only media execution path. Provider SDKs stay in runtime adapters; contract modules depend only on domain and Zod.
- JSON remains authoritative. Creator turns project persisted state; prompts and rolling summaries never become a parallel work/approval store.
- New tools and resources must remain available at every safe model decision boundary, with catalog changes consumed after tool execution and restart.
- Run focused test-first checks; aggregate verification remains controller-owned. No paid network calls are needed for contract/loop fixtures.

## Task 1: Bounded creation turn and decision contracts

**Files:** `packages/agent-contracts/src/creation.ts`, explicit exports in `src/index.ts`, `packages/agent-contracts/test/creation.test.ts`.

**Consumes:** reviewed domain CreationDocumentV1, CreationStage, ExecutionPolicyV1, artifact revision/opaque media refs, task-session/project/tool identifiers, and existing portable JSON schema/preflight helpers. This task has no dependency on the in-progress external-operation service.

**Produces:** strict `creationTurnSchema`, `creationDecisionSchema`, `parseCreationTurn`, `parseCreationDecision`, and inferred V1 types. Public parse functions run bounded, accessor-free JSON structural preflight before Zod and return detached parsed values.

A turn contains schema_version 1, task_session_id, project/global scope (project_id iff project), current_stage, phase working/awaiting_review/completed, execution_policy, current document, at most 64 recent user/assistant messages, at most 128 tool descriptions, at most 64 observations, resource_catalog_revision, up to 256 resource change summaries and remaining model/tool-call counts. Tool descriptions carry tool reference, description, portable input schema and side-effect classification; duplicate references are rejected. Messages contain text and controlled artifact previews, not a model-writable system role. Observations identify a tool and operation, status succeeded/failed/running/unknown, and bounded JSON output. URL citations and confined file paths are allowed as data; the runtime tool checks actual scope and origins.

Decision union:
- `reply`: assistant message plus rolling summary; yields to the user without changing policy/stage.
- `command`: assistant message plus tool reference and bounded JSON input. Controller allocates operation IDs, attaches authoritative scope/revision and executes through the registered command boundary.
- `revise_document`: assistant message plus fully typed proposed document; session service validates next revision, immutable artifacts and locks before commit. Newly supplied media refs also require verification against admitted tool outputs in Task 4.
- `submit_review`: assistant message, stage, document_revision, artifact revision refs and summary. Application reviews exact current state, then returns its actual phase/preview data. There is no model `confirm`, `approve`, `set_policy`, or arbitrary executable decision.

Total turn input bounded at 2 MiB, decision input at 1 MiB, generic tool input/output at 256 KiB, recursion depth 64, and finite JSON numbers. Message/summary sizes are bounded in UTF-8 bytes. Bounded JSON structural validation must not impose the old blanket URL/path ban; workspace/browser commands still validate those data against application capabilities before access.

- [x] Write failing tests for all four actions, tool+source context, strict authority-field rejection, scope mismatch, invalid work refs, duplicate tools/observations, UTF-8/total/depth limits, accessors/cycles, and detached parsing.
- [x] Implement narrow contracts and run their tests plus existing conversation/command/research contract regressions and typecheck.
- [x] Independent task review before runtime integration.

## Task 2: Runtime decision adapter

**Files:** `packages/agent-runtime/src/creation-adapter.ts`, narrow index exports and `test/creation-adapter.test.ts`; adjust model bridge/provider generation ports only where the chosen model capability requires it.

Define the SDK-independent decision port/options in `packages/agent-contracts/src/creation-port.ts` and export them narrowly. Runtime implements this port; the execution runner consumes the contract instead of importing the concrete runtime package. The options carry an abort signal and bounded applied resource context resolved by the application: resource ID, kind, version, digest and content. Selected active registered skill content is method guidance; applicable styles and memories are creative constraints/preferences; knowledge is evidence. Raw file/web observations cannot promote themselves into this applied context or grant tools, policy, scope or budget. Validate and detach the context before composing the request; at most 32 selected resources, 32 KiB UTF-8 per content and 256 KiB total.

Produce a CreationDecisionPort accepting a bounded CreationTurnV1 and abort signal. Tools, observations, resource notices and current document are projected distinctly; trusted user input and verified skill instructions have clear roles, while web/files/tool payloads remain evidence. Use structured JSON decisions for current providers without native client tools. When a provider supports native calls, normalize them into the same command decision and pass through the same schema/authorization path; never give SDK tool callbacks direct filesystem/provider execution authority. Report actual unsupported vision/tool capabilities; optional vision observations use existing vision ports.

The current bridge supports structured JSON text decisions and no native client tool callbacks or visual inputs. Expose these capabilities honestly. Opaque preview refs are provenance, not evidence the model has seen their pixels. Preserve the bridge's existing prompt/output budgets and return an explicit failure if projected context does not fit; no silent truncation. The runner will choose a bounded context before calling the port. Test through the real SDK and bridge with a counting text-generation port, inspecting actual provider requests rather than mocking the SDK's final output.

Tests must inspect actual generated provider requests and responses: multi-round tool observation is visible; old planner-only continue/plan is rejected; schemas are passed; tool data cannot inject grants/system roles; cancellation and malformed replies preserve failure; JSON/native command normalization has equivalent semantics where native support is implemented.

- [x] Implement pure port/resource-context validation and real SDK adapter test-first.
- [x] Run focused adapter, contract, bridge and public-boundary regressions plus typecheck.
- [x] Independent spec/quality review approved; future runner/resource/vision integration remains required.

## Task 3: Durable creator journal

**Files:** strict journal/run/event contracts and pure store port in `packages/agent-contracts/src/creation-journal.ts`; guarded implementation in `packages/persistence/src/creation-journal-store.ts`; explicit exports and focused contract/persistence tests. Reuse existing guarded JSON, record leases, canonical serialization and namespace validation. Do not add a dependency from domain/application to the Agent runtime.

The journal is the creator's conversation and execution-cursor record. CreationSessionService remains the sole current document, stage, policy, review and confirmation authority. Journal entries reference a task session, document revision, stage and operation; they cannot independently approve or replace the current work. The master plan's P1c UI integration will project these events into existing conversation cards instead of writing a duplicate authoritative chat transcript.

One journal head per task session owns a monotonic revision, event count and current bounded continuation. A continuation has a host-issued ID, finite model/tool-call limits and consumed counts, status, and an optional active decision/action reference. A fresh continuation requires the previous one to have yielded/finished or explicit trusted cancellation; it cannot silently replace unresolved work or reset the counters on restart. Model output cannot create or expand continuation limits. Preparing a model request reserves its call durably; a committed decision is attached to that request exactly once. A request without a committed response after interruption is explicit unknown; recovery cannot silently issue another paid model call. The controller may close it under an explicit retry intent and start a new counted request while retaining the original record.

Events cover user message, model request intent, model decision or failure/unknown, tool action intent and observation, application mutation receipt, assistant response with verified previews, and control notices. Every event has a stable host-issued ID, contiguous sequence, timestamp and task binding. Action intents retain the validated tool input/proposed action needed to reconcile after restart, including its allocated application operation ID and pinned document revision. Existing application operation receipts remain external-generation truth; journal observations reference them and never overwrite them. Applied resource version references and the catalog cursor used in a model turn remain inspectable.

Store methods read the head, append an event plus the next continuation state under one expected-head CAS, and page committed events. Publish each bounded event in its own immutable JSON record before the head update; do not accumulate all history or 64 maximum-size events in one 1 MiB file. A failed/interrupted append above the committed head is invisible and can be reconciled/replaced under the same lease; committed events cannot be changed. Identical event ID and content replay returns the original result even with stale expected revision; changed content under that ID conflicts. Validate and detach caller data before awaiting, preserve missing-versus-corrupt state, and reject traversal/symlink escapes through the existing guard. The outer event bound must account for record-envelope bytes, returning an explicit size error before publication if it cannot fit the guarded-record limit.

Tests use real temporary directories: restart with completed decision/action references, simultaneous CAS writers, duplicate exact replay and mismatched ID reuse, unresolved model-call accounting, forbidden silent continuation replacement, multiple large events whose total exceeds 1 MiB, page ordering, interrupted append visibility/recovery, caller mutation during await, and corrupt/missing committed event detection. No model/provider SDK or real network is needed.

## Task 4: Persistent creator runner and tool composition

**Files:** `packages/agent-execution/src/creation-runner.ts`, command descriptor projection, explicit exports and runner tests; desktop composition adapters consume the same service later in the integration plan. Move the existing portable Zod-to-JSON-Schema projection into a pure agent-contracts helper if needed so execution does not import the SDK runtime; update existing callers/re-exports and direct converter tests without duplicating that logic. Add the required application workspace dependency to execution for the reviewed services and keep its core SDK/platform independent.

Integration refinement: the reviewed journal's page method validates all committed history per call. Add an optional narrow synchronous observational `visit` method to the pure journal port and its guarded file implementation, reusing the existing full-history validation under lease, so the runner can retain bounded selected context without accumulating every historical document or rescanning all history for each single-event page. Visitor inputs are detached/readonly; callers use collected results only after complete head validation and cannot dispatch actions during visitation. Keep bounded paging fallback for alternate stores and state its disk-work cost. Capture the pre-edit persistence baseline and include focused order/orphan/corruption/visitor-isolation tests in this task's independent review; do not introduce a generic index/checkpoint system.

Consume reviewed CreationSessionService and CreationOperationService plus registered commands, a decision port, resource-context port, immutable artifact verifier and Task 3's persisted creator journal. Recover before execution. Per decision, read current work/revision/phase, consume resource changes, build bounded context, reserve and request one model decision, execute/commit it, persist its observation, then repeat until waiting/completed/blocked/cancelled/budget bound. Re-read state after every awaited operation; stale outputs are retained as candidates and never overwrite newer work. No model call runs while waiting for user review. The same task can continue after feedback with original artifacts and receipts.

Use existing command authorization and deterministic pipeline registrations, not arbitrary code execution. Generation submissions use the durable operation ledger; read-only commands use bounded safe reads; resource/file mutations own durable keyed receipts. Rendered stage previews are verified artifact refs stored with conversation events. Only trusted UI/user-intent evidence can change policy or confirm a stage; model output has no such authority. Direct/approved-plan adapters may invoke the complete pipeline directly within their existing grants and share the same work commit path.

Extend the registered command descriptor projection with its actual portable input schema without importing the concrete runtime adapter. The caller's trusted composition restricts the catalog and supplies authorization. Revalidate against the actual registered Zod input and live grant before a side effect; descriptions/schemas are model context, not execution permission. A keyed mutation must expose its owner's durable reconciliation contract; the registry's current in-memory result cache alone is insufficient after restart. Refuse unsupported durability for a mutation rather than treating it as a safe read or blindly rerunning it. Bounded safe reads can be retried as fresh observations. Operation adapters resolve the journal's immutable validated payload by task/session and operation ID, check its digest against the operation ledger, and use the pinned document/resource revisions for media execution.

Keep the existing metadata snapshot contract usable for current callers; expose creator descriptors through a narrow dedicated method/projection with exact reference, description, side effect and detached portable input schema. Apply the current trusted allowed-command filter before exposing descriptions or schemas to the model. Add regression coverage for descriptor/schema mutation, unknown tools and invalid command input before the execution port is reached.

Distinguish a structurally valid outer turn from a provider-sized projection. Always include current user intent, work identity/revision, active stage/locks, current tool schemas, unresolved actions and relevant new observations/resource changes; select recent context and on-demand resource excerpts within the actual adapter budget. If indispensable content does not fit, yield an explicit context limitation without silently dropping locks, tool errors, user corrections or approval state. Applied skill methods come only from the registered enabled resource resolver, never from a file named SKILL.md or an observation field.

Acceptance tests execute a scripted decision port against real session persistence and counting tool/provider ports: research command -> observed evidence -> script proposal -> review -> user edit -> exact-version confirmation -> later stage; automatic policy interval; restart after missing provider reply without resubmit; local edit leaves unrelated digests; resource changes visible in next turn; wrong tool/scope/grant/budget rejected before side effects. These tests prove runner behavior, not final desktop/CLI/media acceptance, which remains required by the master plan.
