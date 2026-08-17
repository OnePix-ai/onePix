# Task 6 report — retryable Agent Batch workspace rollback

## Scope

Replaced the Agent workspace binder's swallowed best-effort cleanup with one
service-bound, process-local aggregate rollback authority. Partial root/child
creation now attempts every exact store-owned receipt in reverse order, reports
cleanup failure, retains only retryable ownerships, and lets execution-start
finish retained cleanup before the same deterministic idempotency binding can
create or start again.

The authorized lifecycle correction also adds a narrow typed classification,
cleanup-only continuation, and exact-approval coalescing to agent-planning. It
adds no task-ID deletion method, persistence export, renderer surface,
filesystem path, provider dependency, or durable serialization of process-local
authority.

## Genuine RED evidence

The pre-change focused baseline passed the existing suite:

```text
pnpm vitest run apps/desktop/test/utility/agent-service.test.ts \
  apps/desktop/test/utility/agent-execution-start-port.test.ts
PASS: 1 file, 16 tests
```

After adding the Task 6 tests and before changing production code, the exact
focused command failed for the intended missing behavior:

```text
FAIL: 2 files, 7 failed and 16 passed of 23
```

The failures proved that the old binder:

- rethrew raw creation errors, including path-bearing messages, instead of a
  fixed sanitized error with the primary failure as `cause`;
- exposed no aggregate ownership recognition or retry operation;
- could not reject cloned, forged, foreign, double, or overlapping aggregate
  use; and
- let execution-start lose retryable cleanup authority after its best-effort
  deletion pass.

The first implementation GREEN was:

```text
PASS: 2 files, 23 tests
```

A security self-review then added a terminal-only cleanup gate. Independent
review found two genuine lifecycle gaps, each corrected test-first:

```text
Disposal race RED: 2 failed and 24 passed of 26
Cause: awaited cleanup/bind could launch after disposal, and a late receipt had
no cleanup-only handoff.

Production lifecycle RED: 2 failed and 13 passed of 15
Cause: the coordinator terminalized every start rejection, so no production
caller could re-enter the retained digest.
```

Two further security REDs proved that a cleanup-only retry after disposal leaked
the raw aggregate, and that validating a persisted `starting` session before
cleanup could strand its exact authority when validation became stale. The first
focused failures were respectively one raw-aggregate classification mismatch and
one retained delete-attempt count of 1 instead of 2.

Final rereview produced two more exact RED gates:

```text
Retryable-to-terminal boundary RED: 2 failed and 6 passed of 8
Cause: cleanup-only retry rethrew the internal aggregate and its primary cause.

Cancellation lifecycle RED: 3 failed and 10 passed of 13
Cause: cancellation neither drained retained cleanup nor serialized with an
in-flight retry, so it could strand authority or permit a late start.
```

## Implemented behavior

### Service-bound aggregate authority

- The fixed `agent_workspace_rollback_failed` Error is also the opaque aggregate
  key. A private `WeakMap` binds it to exactly one
  `AgentWorkspaceBindingStore`, its original primary Error, its still-pending
  `TaskWorkspaceOwnership` values, and `available | in_flight | consumed`
  lifecycle state.
- `retryRollback` validates and claims the aggregate synchronously before its
  first awaited store deletion. A clone, forgery, foreign-service receipt,
  consumed receipt, or overlapping call is rejected before entering the store.
- Every pass traverses the current pending list by descending index and awaits
  each deletion sequentially. A failure never prevents later pending ownerships
  from being attempted in that pass.
- A fulfilled `deleteIfOwned` result, including `false`, is terminal and removed.
  A non-`TaskWorkspaceRetryableDeleteError` rejection is also terminal and
  removed. Only `TaskWorkspaceRetryableDeleteError` leaves the exact ownership
  pending for a later pass.
- Any cleanup rejection throws `agent_workspace_rollback_failed`; therefore a
  terminal-only cleanup failure is not confused with a clean rollback. A clean
  rollback followed by the original creation failure throws the distinct fixed
  `agent_workspace_binding_failed` error.
- A fully accepted binding never creates or retains an aggregate. The local
  ownership array goes out of scope after the binding becomes `bound`; no later
  Agent API can derive deletion authority from its task IDs.

### Execution-start retention

- `DesktopAgentExecutionStartPort` retains only an aggregate recognized by its
  injected workspace service, keyed by the already-validated idempotency digest.
- A later start for the same digest retries that exact aggregate before calling
  `bindBeforeStart`. If cleanup remains retryable, no workspace creation, Task
  start, or Batch start occurs. If all pending ownerships become terminal or
  successful, the aggregate reference is removed and the same deterministic
  root/child IDs may be created normally.
- Existing in-flight start memoization still coalesces overlapping starts for a
  digest. A separate cleanup-promise map coalesces cleanup-only calls before the
  lower service is entered. Successful starts remain memoized and never invoke
  rollback.
- The agent-planning port exposes only `retryPending({ idempotency_key })`; the
  aggregate remains private to Desktop. A retained cleanup rejection crosses
  that boundary only as `AgentExecutionStartRetryableError`, which has a fixed
  message/stack and no `cause`, aggregate, task ID, or enumerable fields.
- If a cleanup-only retry consumes its final ownership through a terminal
  failure, Desktop drops the aggregate and throws the distinct fixed,
  cause-free `agent_execution_start_rollback_failed` error. It is non-retryable
  to agent-planning and cannot expose the aggregate or primary cause.
- Disposal fences run after every awaited rollback and bind, before execution
  can launch. A receipt returned after disposal stays retained, and later calls
  for that exact digest perform cleanup only before rejecting as disposed. A
  still-retryable disposal cleanup also returns only the typed cause-free class.

### Coordinator lifecycle

- `AgentPlanningCoordinator` leaves the persisted exact bundle in `starting`
  when and only when its execution port reports
  `AgentExecutionStartRetryableError`. Every other execution-start or terminal
  cleanup error preserves the existing `starting -> failed` behavior.
- A later approval must match the same persisted session, plan, bundle, context,
  and budget. Its cleanup-only continuation runs before current validation. If
  cleanup remains retryable, validation/binding/execution are not reached. Once
  cleanup is terminal/successful, the unchanged bundle is revalidated; stale
  validation blocks execution without stranding deletion authority.
- Process-local per-session approval state coalesces concurrent exact approvals.
  `approval_id` may differ, but a changed plan/bundle/context/budget is rejected
  rather than joined. Only the committed `execution.started` transition appends
  the trace, preventing duplicate execution or links.
- Cancellation registers synchronously against the session before yielding and
  serializes with any in-flight approval. A `starting` session cannot become
  terminal until `retryPending` succeeds or consumes its authority; a retryable
  cleanup rejection leaves it in `starting` so a later cancel or exact approval
  can retry. Cancellation fences validation/launch, and execution rechecks the
  persisted `starting` revision immediately before calling the start port.
- A process restart still fails closed under existing recovery behavior: neither
  the service WeakMap nor execution-start's retained aggregate map is durable.

### Error boundary

- Binding and rollback failures use fixed messages and a fixed path-free outer
  stack. Their exact primary creation Error remains the non-enumerable `cause`,
  preserving internal diagnosis and retry identity.
- The primary cause is confined to the workspace service boundary. Execution
  reports retryability to agent-planning through the cause-free typed class.
  `AgentUtilityService` catches coordinator errors and publishes only the fixed
  renderer-safe `internal_error` event; neither the aggregate nor its cause is
  serialized to Renderer.

## Test coverage

The focused suites cover:

- root and each child creation failure index, including ownership returned with
  a failed create and a later child conflict with no ownership;
- exact reverse initial cleanup and exact reverse reduced retries;
- multiple cleanup failures in one pass, mixed retryable/terminal outcomes, and
  partial retries that never revisit consumed ownerships;
- primary Error identity as `cause`, fixed path-free outer message/stack, and
  path-free JSON serialization;
- clone, forgery, foreign-service/store binding, double use, and overlapping
  aggregate claims;
- accepted binding lifecycle with no retained deletion authority;
- execution-start retention across repeated cleanup failures, with no create or
  start before retry completion;
- terminal-after-delete direct recreation and terminal-before-delete production
  failure with no recreation/start;
- disposal during successful rollback, disposal during bind failure, and
  retryable and retryable-to-terminal cleanup-only disposal sanitization;
- real coordinator + Desktop port retry, cleanup-before-stale-validation,
  same-bundle re-entry, exact concurrent approval coalescing, one committed
  transition/trace, losing-CAS trace suppression, generic terminal start
  failure, real retained-cleanup cancellation, and terminal cleanup reporting;
- retained-then-cancel, cancel-during-cleanup success and retryable failure,
  retryable cancellation re-entry, and prevention of late start/trace; and
- exact deterministic Batch root/child IDs becoming creatable after retained
  cleanup succeeds.

## Security and race self-review

- **Authority:** the aggregate contains no task ID or ownership fields. Only its
  service WeakMap can recognize it, and only lower-store opaque ownerships reach
  `deleteIfOwned`.
- **Claiming:** state changes to `in_flight` before the retry promise performs an
  await. Overlap therefore cannot enter a second lower-store deletion.
- **Failure reduction:** terminal ownerships are removed even when their deletion
  rejects; retryable ownerships are retained; every remaining entry is attempted
  despite earlier failures. The primary create failure is never replaced by a
  cleanup implementation error.
- **Start ordering:** the idempotency-key map is updated in the same rejection
  continuation that removes the failed start memo. The coordinator calls the
  cleanup-only continuation before validation; Desktop calls it again safely as
  a no-op before direct binding. No create/start occurs while authority remains.
- **Coordinator state:** only the package-owned retryable class preserves
  `starting`. The same canonical approval binding coalesces in flight, while the
  committed transition bit gates the single trace append. Cancellation is also
  coalesced per session, waits for active approval work, drains retained cleanup,
  and blocks new approvals before either operation yields.
- **Disposal:** retained authority is not explicitly discarded. Post-await
  fences prevent late launch, cleanup-only calls remain reachable after disposal,
  and no raw aggregate/cause crosses that path.
- **Paths:** fixed outer messages/stacks and renderer failure events contain no
  path. The exact raw primary cause is intentionally retained only at the
  internal service boundary required by the approved design.

## Verification

Fresh post-correction gates passed:

```text
pnpm vitest run apps/desktop/test/utility/agent-service.test.ts \
  apps/desktop/test/utility/agent-execution-start-port.test.ts \
  packages/persistence/test/task-workspace-store.test.ts \
  packages/persistence/test/agent-stores.test.ts
PASS: 4 files, 84 tests

pnpm vitest run packages/agent-planning/test/coordinator.test.ts \
  packages/agent-planning/test/session-machine.test.ts
PASS: 2 files, 17 tests

pnpm typecheck
PASS

git diff --check
PASS
```

Independent rereview after the cancellation correction returned **READY** with
no Critical or Important findings.

## Handoff

- Authorized adjacent files are
  `packages/agent-planning/src/{ports,index,coordinator}.ts` and
  `packages/agent-planning/test/coordinator.test.ts`. The session machine is
  unchanged; its existing `starting` state already supplies the required
  retryable continuation and remains covered by its adjacent test gate.

- The controller-owned `ledger.md` modification was not edited and will not be
  staged or committed by this task.
- The workspace is an externally managed detached linked worktree at the exact
  assigned base commit.
