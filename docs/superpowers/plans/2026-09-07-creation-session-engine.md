# onePix creation session engine implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Persist work edits, stage reviews, execution policy, operation receipts and restart state behind an application service that the upcoming desktop/CLI loop will share.

**Architecture:** One atomic JSON aggregate commits current document, session and operation admission state together; historical document snapshots are separate immutable JSON records, and undo stacks contain revision references. The store uses existing guarded record files and leases in new versioned namespaces. The service mediates all decisions and dispatch, while actual media runs through existing application pipeline ports in the integration increment.

**Tech Stack:** strict TypeScript, Zod, existing guarded JSON persistence, Vitest.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, sections 5–7, 13–15. Full scope remains tracked by `2026-09-07-agent-creation-upgrade.md`.

## Global Constraints

- Existing navigation and direct/plan-review workflows remain. Automatic policy advancement creates no fake user confirmation.
- Application contracts do not import Node, Electron, React, SDKs or concrete persistence.
- Renderer and model never own scope, stage authorization, budget or ledger writes.
- JSON is authoritative. Source media and old task state remain untouched; new records use `creation-sessions-v1` and `creation-documents-v1`.
- Test-first runtime changes, narrow explicit exports and no new dependencies. Controller owns aggregate verification and commits.
- Keep exported runtime TypeScript erasable by the repository's Node strip-only CLI loader: use explicit fields/assignments instead of constructor parameter properties or enums. `pnpm agent-skills:check` imports the domain/application graph through this loader.
- All P1–P4 runtime integration and end-user acceptance remain required; this service alone is not a completed interactive product.

### Task 1: Recoverable session and edit transaction service

**Files:**
- Create `packages/application/src/creation/contracts.ts`, `session-service.ts`, `index.ts`; modify explicit exports in `packages/application/src/index.ts`.
- Create `packages/application/test/creation-session.test.ts` and task-local fixtures if needed.
- Create `packages/persistence/src/creation-session-store.ts`, `packages/persistence/test/creation-session-store.test.ts`; modify `packages/persistence/src/agent-record-file.ts` namespace allowlist and explicit exports in `packages/persistence/src/index.ts`.

**Consumes:** domain `CreationDocumentV1`, `CreationEdit`, `applyCreationEdit`, `ExecutionPolicyV1`, `CreationStage`, associated strict schemas, `taskSessionIdSchema`, `projectIdSchema`. Inspect reviewed implementations for exact fields. Use existing `withAgentRecordLease`, `readAgentRecord`, `writeAgentRecord` and record-file guards for store operations.

**Produces:**

```ts
interface CreationSessionStore {
  get(id: TaskSessionId): Promise<CreationStateV1 | undefined>;
  getDocument(id: TaskSessionId, revision: number): Promise<CreationDocumentV1 | undefined>;
  save(state: CreationStateV1, expectedRevision: number | null): Promise<boolean>;
}
class CreationSessionService {
  constructor(dependencies: { store: CreationSessionStore; clock: { now(): Date } });
  create(input: CreateCreationSessionInput): Promise<CreationStateV1>;
  get(id: TaskSessionId): Promise<CreationStateV1 | undefined>;
  edit(input: CreationEditInput): Promise<CreationMutationReceiptV1>;
  reviseDocument(input: ReviseCreationDocumentInput): Promise<CreationMutationReceiptV1>;
  submitReview(input: SubmitCreationReviewInput): Promise<CreationMutationReceiptV1>;
  confirmReview(input: ConfirmCreationReviewInput): Promise<CreationMutationReceiptV1>;
  setPolicy(input: SetCreationPolicyInput): Promise<CreationMutationReceiptV1>;
  undo(input: CreationHistoryInput): Promise<CreationMutationReceiptV1>;
  redo(input: CreationHistoryInput): Promise<CreationMutationReceiptV1>;
}
class FileCreationSessionStore implements CreationSessionStore {
  constructor(root: string);
}
```

State fields: `schema_version: 1`, nonnegative CAS `revision`, current `document`, `session`, `undo_stack`, `redo_stack`, `receipts`, `operations`. Undo/redo stacks contain nonnegative document revision numbers, not embedded documents. Session includes task-session ID, project/global scope (project_id present only for project), execution_policy, current_stage, phase (`working` / `awaiting_review` / `completed`), optional pending_review, confirmations, resource_catalog_revision, created_at/updated_at. Review includes stage, exact document revision, artifact revision refs, summary. Confirmation includes exact pending review identity and real timestamp; automatic completion never appends confirmations. `awaiting_review` requires an exact current pending review; final-stage advancement sets `completed` without inventing another stage or repeating final generation. A changed document or undo/redo reopens `working`, while old completed work remains in history. Receipts include the resulting phase.

For this task, `operations` contains strict minimal ledger entries: bounded id, stage, document_revision, input_digest, status (prepared/dispatched/running/succeeded/failed/cancelled/unknown), created_at/updated_at, optional opaque provider_receipt. Task 2 extends the same entries with admission and result data. An entry in prepared/dispatched/running/unknown state blocks incompatible edits/policy changes; no implementation-owned placeholder or untyped record field.

Mutation inputs have task_session_id, expected_revision, operation_id; edit also has domain edit; review has stage/document_revision/artifact refs/summary; policy has execution_policy; confirm has stage/document_revision; history has only common fields. IDs are bounded safe identifiers; receipts bind operation_id to canonical command identity and preserve original resulting state/document revisions. A repeated identical operation returns the original receipt even with a stale expected_revision; reusing an ID with a different payload raises OPERATION_ID_REUSED. Actor/scope are application-owned, not accepted as model assertions.

Edits commit once using CAS, push previous document revision to undo stack, clear redo, and invalidate pending review/confirmations for changed current content (preserve historical confirmation records, don't treat them as current approval). Undo/redo load the referenced immutable document with getDocument and create a new monotonically increasing document revision using its content; never decrement revision or replay provider calls. Domain locks stay enforced for normal edits; history is an explicit user command in the later controller layer. Receipts carry changed document revision and current session phase/review metadata without duplicating full media.

`reviseDocument` is the typed application path used later to submit an AI-authored brief/script/storyboard or a pipeline-generated artifact revision: common mutation fields plus `document: CreationDocumentV1`. It requires the same work identity and next document revision, preserves every existing artifact revision byte-for-byte, allows only new artifact identities/revisions, and preserves locked shot fields and identities. It may add/reorder/remove unlocked shots under current stage admission. It must not permit changing a locked field or silently replacing immutable artifact contents by submitting a whole document. A successful proposal uses the same history, review invalidation and CAS transaction as direct edits. The model cannot bypass this boundary by returning a document as plain assistant text.

Submit-review requires current stage and exact current document revision, resolvable artifact refs, and no conflicting pending review. Direct/approved-plan policies may advance automatically when the stage is submitted; interactive waits unless domain policy authorizes its interval. An unapproved plan cannot advance. Confirm requires an exact current pending review and clears it after recording the real confirmation. Editing while a review is pending clears the old pending review; an old confirmation command must then fail. Policy switching at a safe boundary retains work and receipts; a persisted active operation prevents switching until it settles. If the current completed stage has a pending review and the new policy authorizes its automatic progression, consume that pending review by advancing (or completing final) without adding a human confirmation. Otherwise keep the existing pending review. This allows “finish the rest automatically” to resume a waiting interactive task without an artificial edit or confirmation. Policy changes do not invent new approved plan revisions: callers in the later application/controller boundary supply actual trusted approval evidence.

Store save enforces create revision 0, subsequent revision expected+1, task identity and schema validity under the same session record lease; stale writes return false and cannot overwrite newer content. Document revisions begin at zero and either stay identical for session-only changes or advance by exactly one. Before committing the aggregate pointer/current document, write its document snapshot under a key derived from task ID and document revision. Revisions already committed by the current aggregate are immutable; same-revision content changes fail. A snapshot above the aggregate's current document revision is an uncommitted orphan, invisible to getDocument and replaceable when retrying a different uncommitted change. This handles a crash between snapshot publication and aggregate commit without blocking the next valid edit or exposing uncommitted state.

Evidence: existing guarded JSON records have a 1 MiB limit (`packages/persistence/src/atomic-json.ts:39`), so storing full undo documents in the aggregate would cause ordinary multi-round creation to hit that limit. Keep history as separate guarded records with compact revision stacks. Parsed snapshots are isolated from caller mutation before awaits. Missing and corrupt files are distinguished. Guard against symlink/path traversal using existing storage functions. Storage limits return an explicit failure without discarding history/media; do not silently prune accepted undo state to force a write through. Tests must show a sequence whose total historical bytes exceeds 1 MiB still supports undo because each current/snapshot record remains within the existing limit.

- [x] Write failing service tests for the following behaviors:

```ts
const initial = await service.create(input);
const first = await service.edit({ task_session_id: id, expected_revision: 0,
  operation_id: "edit-1", edit: { type: "set_caption", expected_revision: 0,
    shot_id: "shot_3", caption: "A new caption" } });
expect((await service.get(id))?.document.shots[0]?.selected_visual)
  .toEqual(initial.document.shots[0]?.selected_visual);
expect(await service.edit(theSameEditInput)).toEqual(first);
await expect(service.edit({ ...theSameEditInput,
  edit: { ...theSameEditInput.edit, caption: "different" } })).rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
```

Additional required cases: stale parallel writes; review after three revisions accepts only the last; direct/approved-plan submit without waiting; unapproved plan cannot advance; interactive has no automatic confirmations; undo/redo preserves artifact digests with monotonic revisions; switching policy preserves current work; current in-flight operation blocks a switch.

Also cover AI document proposals: adding a new shot/artifact revision succeeds, replacing an existing artifact revision or changing/removing a locked shot fails without modifying state, and accepted proposals participate in undo/redo. Use real parsed work fixtures, not a fake object that omits locks/references.

- [x] Run `pnpm exec vitest run packages/application/test/creation-session.test.ts packages/persistence/test/creation-session-store.test.ts` and record actual missing-feature failures.
- [x] Implement strict aggregate/input/receipt schemas and service methods with one CAS commit per mutation. Use stable typed `CreationSessionError` codes: NOT_FOUND, REVISION_CONFLICT, OPERATION_ID_REUSED, REVIEW_CONFLICT, ACTIVE_OPERATION, INVALID_STATE. Keep pure validation and store concerns separate.
- [x] Implement guarded atomic store and real temporary-directory tests: new store instance resumes identical pending review and policy; concurrent store instances yield one winner; stale/corrupt/symlink state cannot be overwritten; interrupted write recovery uses the existing record mechanism; old task namespace/source files unchanged.
- [x] Run focused tests plus existing task-session application/store regressions and `pnpm typecheck`. Write report with exact interfaces and results; controller reviews before integration.

### Task 2: Durable external operation admission and reconciliation

**Files:**
- Create `packages/application/src/creation/operation-service.ts`; extend creation contracts and index with narrow exports.
- Test `packages/application/test/creation-operations.test.ts` and persistence restart cases in `packages/persistence/test/creation-session-store.test.ts`.

**Consumes:** Task 1 state/store/service mutation conventions and domain policy.
**Produces:** `CreationOperationService` methods `prepare`, `markDispatched`, `recordOutcome`, `reconcile`, `cancel`, and `recover`. All inputs carry task_session_id, operation_id and expected_revision; preparation pins stage, document revision, input digest, immutable resource versions, capability and estimated budget. Provider submission is behind a supplied application operation port with `submit`, `lookup`, optional `cancel`, and declared idempotency support; no provider SDK imports.

Also expose `execute`: it performs the durable dispatched transition, invokes `submit` exactly once, and records the observation. `markDispatched` itself commits intent only and never invokes a provider, so the crash test below represents a real crash window. Repeated `execute` on dispatched/running/unknown entries reconciles or returns their state; it never invokes `submit` again. Identical preparation returns the pinned existing operation despite a stale CAS expectation; the same operation ID with changed preparation content raises OPERATION_ID_REUSED. Ledger action IDs identify the external operation, not session mutation receipts: moving that operation through its lifecycle must not be mistaken for reusing an edit command ID.

Admission is an application-owned dependency that resolves current authorization by task-session ID, not a grant supplied by the model. It returns the scope, authorized capabilities, current input/plan approval evidence and total call/cost limits. The service checks exact current stage and document revision, phase `working` with no pending review, and matching project/global scope before reserving. An unchanged completed work admits no new generation; a real document edit first reopens work. Interactive work within the current stage is allowed; advancing to another stage still belongs to the review service. Direct mode must match its submitted input revision, plan mode must match a real approved plan revision, and an unapproved plan admits no external execution. A later desktop adapter derives this evidence from existing trusted task input and approval stores. Tests use controlled authorization ports to prove missing/revoked grants, stale approvals and wrong project scopes do not reach submit.

Budget accounting uses safe integers (microunits and external-call counts). Store the admitted estimate, capability, pinned resource versions and dispatch evidence in each operation; derive totals from the same aggregate so concurrent reservations have one CAS winner. Prepared operations reserve one call and their known estimate; cancelling an undispatched preparation releases both. Dispatched attempts consume one call even if a provider reports failure, and unknown outcomes retain their cost reservation. A provider with unknown monetary cost must be admitted under a finite call limit and represented as unknown cost, never zero known cost. Terminal observations record actual cost when available; exceeding an estimate is recorded honestly and prevents further over-budget admission instead of discarding a paid result. Missing actual cost retains an explicit unknown/estimated accounting state. Repeating a terminal observation cannot charge twice or replace its artifact digests.

Provider outcome contracts must distinguish running/succeeded/failed/cancelled/unknown, preserve the opaque original receipt when present, and carry typed artifact references on success. An exception or malformed reply after dispatch becomes unknown. A late provider result after cancellation remains attached to the original operation as a candidate; the application integration checks the pinned document revision before adopting it. Reconciliation uses a known receipt first, or the same operation ID only when the port declares support for lookup by that idempotency key. If neither is available, return an explicit unresolved operation without submitting again. Do not turn a missing lookup result into an affirmative cancellation or zero-cost failure.

The ledger states are prepared/dispatched/running/succeeded/failed/cancelled/unknown. Commit prepared/reserved budget before dispatch; commit dispatched before invoking an external submission. Persist provider receipt when known. Unknown outcome blocks blind resubmission and retains budget reservation; reconciliation queries the original provider receipt or idempotency key. Resume never creates a new operation ID for the same request. A succeeded operation returns its original artifacts and cannot regenerate them. Terminal outcomes release/settle reservations once. Admission checks current policy/stage, locks/pinned input revision, scope and budget separately; no stage approval inferred from an operation success.

- [x] Write failing deterministic tests using a side-effect-counting port and a durable store: normal execution once, crash after submit with missing reply, duplicate prepare/dispatch, exact stage revision gating, budget exhaustion, cancellation, cancelled provider still returning a receipt, unknown provider without lookup support.

```ts
await operations.prepare(request);
await operations.markDispatched(request);
await operations.recover(id);
expect(submissionCount).toBe(0); // recovery observes unknown state; it does not issue another paid request
expect((await store.get(id))?.operations[0]?.status).toBe("unknown");
```

- [x] Run focused failures; implement state transition validation, receipt persistence and reconciliation. Do not hide errors as empty success.
- [x] Run focused operation tests and Task 1 regressions; independent review and scoped accounting fix re-review pass.
- [ ] Controller runs `pnpm verify:task` after the final integrated changes; implementation remains ongoing in the master plan.

## Next integration boundary

Wire this service into the creator tool loop, registered media commands, desktop task-session routes and CLI. The aggregate has no parallel mutable chat authority. New UI stage controls remain unadvertised until their actual engine path is connected. Tests above establish durability primitives; full restart with real provider receipts, three end-to-end creation workflows, local media editing and section 12.10 resource behavior remain mandatory in subsequent increments.
