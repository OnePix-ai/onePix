## Task 6: Retryable Agent Batch workspace rollback

**Files:**
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/test/utility/agent-service.test.ts`
- Modify: `apps/desktop/src/utility/agent/execution-start-port.ts`
- Test: `apps/desktop/test/utility/agent-execution-start-port.test.ts`
- Modify: `packages/agent-planning/src/ports.ts`
- Modify: `packages/agent-planning/src/index.ts`
- Modify: `packages/agent-planning/src/coordinator.ts`
- Modify: `packages/agent-planning/test/coordinator.test.ts`

**Interfaces:**
- Consumes: store-bound opaque `TaskWorkspaceOwnership` values and their existing retryable-delete semantics.
- Produces: one WeakMap-backed aggregate rollback receipt per Agent binding; exact reverse retry without task-ID authority or swallowed cleanup failure.
- Produces: one cause-free typed retryable start classification and cleanup-only
  continuation owned by agent-planning so the persisted exact approved bundle can
  re-enter process-local rollback before validation and execution.

- [ ] **Step 1: Add deterministic aggregate rollback RED tests**

Cover root/child create failure at every index, multiple cleanup failures, exact
reverse ordering, primary creation error preservation, retryable versus terminal
delete outcomes, partial retry, process-local clone/forgery rejection, store/
service binding, overlapping calls rejected synchronously, double use, accepted
binding discarding deletion authority, and exact deterministic task IDs becoming
creatable after a successful retry.

Cover the production coordinator lifecycle: only the typed rollback-retryable
classification keeps the exact bundle in `starting`; later exact approvals first
retry pending cleanup, then revalidate before binding/starting; stale validation
cannot strand authority or start an unvalidated attempt; concurrent exact approvals
coalesce to one execution and trace; every other start failure remains terminal.
Cancellation must serialize with an in-flight approval, drain retained cleanup
before committing a terminal state, preserve retryable authority on cleanup
failure, and fence a late launch from a stale `starting` snapshot.

- [ ] **Step 2: Run Agent tests and verify RED**

Run:

```bash
pnpm vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-execution-start-port.test.ts
```

Expected: FAIL because `deleteIfOwned` rejection is swallowed and receipts are lost.

- [ ] **Step 3: Implement aggregate claim and retry state**

Store opaque receipt state in a service-bound WeakMap:

```ts
interface AgentWorkspaceRollbackState {
  readonly primary: Error;
  readonly pending: TaskWorkspaceOwnership[];
  status: "available" | "in_flight" | "consumed";
}
```

Claim before the first await. Attempt every pending ownership in reverse order,
remove only terminal/successful entries, return failed retry authority internally,
and throw a sanitized error that preserves the primary error as `cause` without
paths. The execution-start port retains and retries the aggregate before allowing
the same deterministic binding to start again.

- [ ] **Step 4: Run Agent GREEN and adjacent persistence tests**

Run:

```bash
pnpm vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-execution-start-port.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/agent-stores.test.ts
pnpm vitest run packages/agent-planning/test/coordinator.test.ts packages/agent-planning/test/session-machine.test.ts
pnpm typecheck
```

Expected: PASS; no owned workspace cleanup failure is swallowed.

- [ ] **Step 5: Commit Agent rollback**

```bash
git add apps/desktop/src/utility/agent/service.ts apps/desktop/src/utility/agent/execution-start-port.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-execution-start-port.test.ts packages/agent-planning/src/ports.ts packages/agent-planning/src/index.ts packages/agent-planning/src/coordinator.ts packages/agent-planning/test/coordinator.test.ts
git add -f .superpowers/sdd/2026-08-13-native-project-output-publication/task-6-brief.md .superpowers/sdd/2026-08-13-native-project-output-publication/task-6-report.md
git commit -m "fix: retain agent workspace rollback authority"
```
