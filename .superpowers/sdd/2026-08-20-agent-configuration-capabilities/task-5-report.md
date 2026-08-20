# Task 5 implementation report — durable AgentRun snapshots

Status: DONE — all independent-review findings addressed

Implementation commits: `0f7c150`, `b065c70`

## Scope delivered

- Added the required, closed `AgentRunStorePort` and explicit `InMemoryAgentRunStore`.
- Made store injection mandatory in `AgentExecutionOrchestrator`, `ManagedAgentExecutionStartPort`, `AgentCapabilityRunner`, Utility ConfigurationAgent, and Desktop Utility composition.
- Persisted the exact revised snapshot before every public event; persisted `awaiting_approval` and terminal snapshots without requiring an event sink.
- Replaced the orchestrator-global sequence with a run-local sequence closure, including concurrent reuse coverage.
- Kept persistence failures authoritative and outside command-effect error handling, so a committed effect is not reclassified as a command failure.
- Added `FileAgentRunStore` under the trusted Agent root at `runs/<run-id>.v1.json`, shared by managed media and configuration execution.
- Added strict/canonical snapshot codec support at the Agent execution boundary.

## TDD evidence

### RED

The first focused run was executed before production implementation:

```text
CI=1 pnpm exec vitest run \
  packages/agent-execution/test/run-store.test.ts \
  packages/agent-execution/test/orchestrator.test.ts \
  packages/agent-execution/test/managed-start-port.test.ts \
  packages/agent-execution/test/capability-runner.test.ts \
  apps/desktop/test/utility/agent-run-store.test.ts \
  apps/desktop/test/utility/configuration-agent.test.ts

Test Files: 6 failed
Tests: 33 failed, 1 passed
```

Expected feature failures included:

- `InMemoryAgentRunStore is not a constructor`.
- `run.started` reached the event sink before any stored state.
- a rejecting fixture store did not reject execution or suppress the transition event.
- the closed store-port constructor test did not reject extra/inherited/accessor authority.

The Desktop test file had two test-syntax mistakes in the initial aggregate run; those were corrected before accepting its RED. Its clean RED was the expected missing `apps/desktop/src/utility/agent/run-store.js` module.

A later focused RED changed the expected task-completion revisions from `[...3,5,...7,9,10]` to contiguous persisted transitions `[...3,4,...6,7,8]`; it failed against the old two-update completion path before that path was combined into one revised snapshot.

### GREEN

Fresh pre-commit verification:

```text
CI=1 pnpm exec vitest run packages/agent-execution/test \
  apps/desktop/test/utility-runtime.test.ts \
  apps/desktop/test/utility/agent-configuration-capabilities.test.ts \
  apps/desktop/test/utility/agent-execution-start-port.test.ts \
  apps/desktop/test/utility/agent-recovery.test.ts \
  apps/desktop/test/utility/agent-run-store-composition.test.ts \
  apps/desktop/test/utility/agent-run-store-io.test.ts \
  apps/desktop/test/utility/agent-run-store.test.ts \
  apps/desktop/test/utility/agent-service.test.ts \
  apps/desktop/test/utility/agent-workspace.test.ts \
  apps/desktop/test/utility/configuration-agent.test.ts

Test Files: 19 passed
Tests: 226 passed
```

Also passed:

```text
CI=1 pnpm typecheck
CI=1 pnpm agent-skills:check
AGENT_SKILLS_CHECK_PASS manifests=8
git diff --check
```

### Independent-review fix loop

The independent review of `94aa357` found three Important durability gaps. Precise regressions were added before the production fixes:

```text
CI=1 pnpm exec vitest run \
  packages/agent-execution/test/orchestrator.test.ts \
  apps/desktop/test/utility/agent-run-store-io.test.ts

Test Files: 2 failed
Tests: 7 failed, 17 passed
```

The RED failures proved:

- a timeout between worker turns durably passed through `cancelled` before `failed`;
- caller-aborted, timed-out, and non-abort verifier rejections escaped without the required terminal snapshot;
- an early temp-path `lstat` failure leaked the exclusively created owned temp;
- Windows `EPERM` and POSIX `EOPNOTSUPP` directory-sync results incorrectly rejected an already installed target.

After the minimal fixes, the focused suite passed 24/24. Fresh final review-fix verification passed:

```text
Task 5 focused review-fix suites: 2 files, 24 tests passed
Full agent-execution plus relevant Desktop suites: 19 files, 234 tests passed
CI=1 pnpm typecheck: passed
CI=1 pnpm agent-skills:check: passed (manifests=8)
git diff --check: passed
```

## Behavioral and security coverage

- Store-first event ordering for `run`, `task`, and `command` events, including identical-revision `command.started` observations.
- `awaiting_approval`, cancelled terminal state, persistence rejection, post-effect persistence rejection, reused orchestrator, and concurrent run-local sequence zero.
- Strict immutable get, invalid/extra-field put, monotonic revision, canonical same-revision idempotency, divergent same-revision rejection, and failed-queue recovery.
- 16 MiB read/write bounds, duplicate-key/malformed/schema-invalid/wrong-run-ID JSON, and fixed non-leaking file errors.
- Normalized absolute/canonical roots; parent/root/runs/target/temp symlink rejection; non-regular and multi-link rejection; `0700`/`0600` repair.
- Unique temp creation with `O_CREAT | O_EXCL | O_NOFOLLOW`, complete write, file sync before rename, directory sync after rename, pre-rename replacement rejection, post-rename inode revalidation, and owned-temp cleanup.
- Concurrent direct readers observe only complete old/new JSON; concurrent `store.get()` calls are serialized with root operations and return only valid old/new snapshots.
- One real `FileAgentRunStore` instance persists both a managed media run and a configuration capability run to separate completed JSON ledgers.
- Aggregate worker cancellation and timeout always use one terminal finalizer: caller abort stores `cancelled`, while time-budget expiry stores only `failed`; verifier rejection cannot leave a running ledger.
- Early post-open temp failures clean only the inode owned by the writer, and platform-supported directory-fsync-unavailable results do not turn an atomically installed target into a reported failure.

## Implementation decisions

1. The store port captures exactly own data-method properties `get` and `put`, returning a frozen zero-extra-authority facade. Class implementations expose those methods as own arrow properties.
2. Every public event performs an idempotent store put even when no revision changed (for example `command.started`). This makes persistence rejection authoritative for that event and lets the sink observe an exact-or-newer ledger.
3. Reads and writes share one module-level per-root queue across store instances. Atomic rename already protects bytes, while serialization also prevents safe-open path identity checks from producing transient reader failures during a local rename.
4. The exported snapshot boundary is one frozen codec object rather than unrelated canonicalization/freezing helpers, keeping package exports narrow while allowing the Desktop adapter to share strict semantics.
5. File-store errors collapse to `Agent run storage unavailable`; core in-memory errors remain fixed and diagnostic (`snapshot is invalid`, `revision conflict`, invalid port/ID).
6. Worker execution retains the original caller signal alongside the aggregate caller-or-timeout signal. The original signal is used only to classify the terminal state; all aggregate exits share the same store-first finalizer.
7. A non-abort artifact-verifier rejection becomes the fixed bounded failure `The worker Agent artifact verification failed.` Private verifier details are not persisted.
8. Temp ownership is pinned from the opened handle's first successful `stat`, before path checks or chmod. Directory sync uses the repository's platform-aware unsupported policy: Windows also accepts `EPERM`, POSIX also accepts `EOPNOTSUPP`, and real I/O failures still reject.

## Self-review

- Confirmed Desktop has no in-memory/default fallback: exactly one `FileAgentRunStore(agentRoot)` is passed to both managed media and configuration composition.
- Confirmed the Renderer/IPC receives no new filesystem or storage authority.
- Confirmed no Task 6 sedimentation behavior or Task 7 documentation/SBOM work was added.
- Confirmed JSON snapshots remain above the deterministic Pipeline and do not bypass it.

## Open issues

No known implementation issue within Task 5. The review-fix commit remains subject to the controller's independent re-review. Task 6 remains responsible for learning context and settlement after this durable boundary.
