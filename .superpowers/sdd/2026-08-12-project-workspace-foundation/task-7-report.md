# Foundation Task 7 report — group-aware History and task resource usage

## Scope and base

- Base: `64ab505b10610047c9d66864dd559f8654ba72a2`.
- Implemented only Foundation Task 7 History, resource-usage persistence/observation,
  deletion cleanup, and the closed Main/Preload read boundary.
- No Renderer production component, native helper, release packaging, configuration
  library, or legacy source was changed.
- Both controller-owned SDD ledgers were left untouched and are not part of the
  Task 7 path set.

## RED evidence

All RED commands were run before their corresponding production implementation.

1. Initial focused command:

   `pnpm vitest run apps/desktop/test/history-services.test.ts apps/desktop/test/task-resource-usage.test.ts packages/persistence/test/task-resource-usage-store.test.ts packages/persistence/test/history-deletion.test.ts`

   Exit 1. The four requested files reported failures; 28 tests were collected
   (`9 failed`, `19 passed`) and the resource-recorder suite could not collect tests
   because its production module did not exist. The failures proved that grouping
   was ignored (five tasks returned instead of two), statistics were calculated
   before filters (three instead of one), post-commit cleanup was not invoked, the
   bounded cleanup warning was absent, and the strict store/recorder modules were
   absent.

2. Domain aggregate:

   `pnpm vitest run packages/domain/test/task-resource-usage.test.ts`

   Exit 1: `2 failed`, `1 passed`. The strict V1 aggregate schema and its
   cross-field invariants did not exist.

3. Closed IPC/Preload/Main lifecycle:

   `pnpm vitest run packages/contracts/test/task-resource-usage.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/ipc-handlers.test.ts`

   Exit 1: `6 failed`, `142 passed`. The fixed channel, strict request/response,
   Preload method, Main handler, and navigation/destroy stale-response suppression
   were all absent.

4. Pipeline lifecycle integration and pre-start terminal behavior:

   `pnpm vitest run apps/desktop/test/task-resource-usage.test.ts apps/desktop/test/utility-runtime.test.ts`

   Exit 1: `2 failed`, `69 passed`. Pipeline events did not reach the usage port,
   and a terminal event before an active interval produced a storage failure.

5. Missing-token truthfulness correction:

   `pnpm vitest run packages/domain/test/task-resource-usage.test.ts apps/desktop/test/task-resource-usage.test.ts`

   Exit 1: `2 failed`, `7 passed`. A token-applicable request with no reviewed
   usage was incorrectly projected as zero rather than `null` plus `partial`.

6. Zero-request reporting invariant:

   `pnpm vitest run packages/domain/test/task-resource-usage.test.ts`

   Exit 1: `1 failed`, `2 passed`. A zero-generation snapshot still admitted the
   inconsistent `partial` reporting state.

7. Review replay correction:

   `pnpm vitest run packages/persistence/test/task-resource-usage-store.test.ts`

   Exit 1: `1 failed`, `4 passed`. Replaying the same logical request after a
   process restart changed only epoch/monotonic evidence but conflicted with the
   original observation digest. The corrected digest covers stable logical payload
   only while the first accepted epoch/timing evidence remains immutable.

8. Review corruption-evidence correction:

   `pnpm vitest run packages/persistence/test/task-resource-usage-store.test.ts`

   Exit 1: `1 failed`, `4 passed`. A persisted record could retain a fabricated
   first-response snapshot after removing its first-request/validated-response
   evidence. Request records now persist response epoch/monotonic evidence, and
   strict load reconstructs the first-response aggregate before accepting it.

9. Agent planning lifecycle integration:

   `pnpm vitest run apps/desktop/test/task-resource-usage.test.ts apps/desktop/test/utility/agent-service.test.ts`

   Exit 1: `5 failed`, `26 passed`. The failures proved that Agent model calls were
   not wrapped, planning intervals were not opened/closed, plan bundles were not
   captured for later binding, and approved starts did not flush usage to the
   deterministic task.

10. History list read amplification:

    `pnpm vitest run apps/desktop/test/history-services.test.ts`

    Exit 1: `1 failed`, `12 passed`. Three list queries performed 15 resource-usage
    reads even though summaries do not contain usage. After correction, list reads
    none and the selected detail performs exactly one read.

11. Final-rereview recovery and request-order corrections:

    `pnpm vitest run packages/persistence/test/task-resource-usage-store.test.ts`

    Exit 1: `2 failed`, `5 passed`. A same-event active-start replay in a new
    monotonic epoch retained the stale anchor, so the terminal snapshot reported
    `0` instead of `25` milliseconds. Separately, a later-monotonic request that
    reached storage first made first-response latency `44` instead of `45`
    milliseconds after the earlier request evidence arrived.

    A follow-up strengthened the second interleaving so the later request and its
    response both commit before the earlier request. It produced the expected RED
    (`1 failed`, `6 passed`) until first-response evidence was recomputed when the
    earlier request arrived.

No timing sleeps were added. Concurrency tests use atomic operations and replay
keys; IPC stale-response tests use deferred promises and explicit lifecycle events.

## Implementation and invariants

### History projection

- Workspace `project_id` is resolved through the current `ProjectRepository.get`.
  Only a currently existing project produces a `project_id`; absent workspace,
  removed project, unresolved project, and legacy tasks project into `Other`.
- Group, pipeline, status, and search filters are applied to the complete projected
  set before statistics, sorting, and pagination.
- A workspace `display_title` overrides only the projected title. The immutable
  stored `task_id` remains the summary/detail identity.
- Projection reads are bounded in chunks. Reader failures degrade to `Other` or an
  unavailable summary without leaking storage data.
- History detail and the dedicated closed request both use the same parsed
  `TaskResourceUsageV1` snapshot.

### Resource-usage authority

`TaskResourceUsageV1` is a strict Domain schema rather than a contracts-only schema.
That keeps the persistence implementation dependent on the pure Domain authority
instead of forcing persistence to import the desktop IPC contracts package. The
Domain package exports only the schema and type; Contracts narrowly re-exports the
same authority.

The public snapshot contains exactly:

- logical `generation_requests`;
- reviewed aggregate input/output tokens and `complete | partial | not_applicable`;
- first logical request to first validated response monotonic latency;
- summed monotonic active pipeline intervals;
- explicit cache hits and eligible lookups, or both fields `null`.

Every number is a finite safe non-negative integer. Unknown keys, mismatched cache
fields, hits above eligibility, mismatched token fields/reporting, a first response
without a request, and token reporting without a generation request are rejected.
When token usage is applicable but no invocation reports reviewed usage, totals stay
`null` and reporting is `partial`; missing usage is never coerced to zero. Once at
least one reviewed observation exists, known totals are retained while missing
observations keep the state `partial`.

### Persistence and replay

- `resource-usage.json` is canonical JSON under the repository-owned task directory.
- Reads/writes use the existing guarded atomic JSON primitives and task lock.
- Every request, response, cache event, interval start, and interval stop carries a
  bounded idempotency key. Replaying the same key and payload is a no-op; reusing a
  key with a different payload fails closed.
- A same-key active-start replay in a new process epoch is the one bounded replay
  exception: if that exact interval is still open, the store refreshes its active
  epoch/monotonic anchor in place. It does not append an applied observation or a
  second interval identity, so post-recovery work is measured without double count.
- First-request evidence is derived from the minimum `(monotonic_ms, request_key)`
  in the originating request epoch, independent of store-lock order. A late-arriving
  earlier request recomputes first-response latency from persisted validated-response
  evidence. Strict load derives the same value and rejects a repointed later request.
- Internal record arrays are bounded (`10,000` observations/interval identities and
  `5,000` logical requests), duplicate identities are rejected, and totals use safe
  addition.
- The monotonic process epoch prevents subtracting clocks across restarts. A prior
  epoch interval is abandoned rather than converted into wall-clock duration.
- Strict parsing rejects duplicate JSON keys, unknown fields, inconsistent records,
  missing or mismatched request/response timing evidence, symlink/hard-link aliases,
  root replacement, unsafe integers, and corrupt records. Storage errors remain the
  fixed sanitized `STORAGE_FAILED` failure.

### Metric provenance

- Pipeline provider leases are wrapped at normalized model/media boundaries. Agent
  planning text calls are wrapped separately by strict Agent session identity.
- Agent assembly/planning opens a provisional monotonic interval. Model requests,
  reviewed responses, and the close at `awaiting_approval` (or failure/cancellation)
  remain in a bounded in-memory session ledger. The approved bundle digest binds to
  exactly one Agent session; only after the workspace creates the deterministic real
  task does the execution-start port idempotently flush those observations. The
  pre-approval test proves that the task root remains empty and the model bridge's
  synthetic request `task_id` never becomes a task directory. The approval wait is
  therefore excluded and concurrent/different plans cannot mix.
- Text and vision count one token-applicable logical invocation around the normalized
  port call. Image, video, speech, and workflow submission count one
  token-not-applicable logical invocation.
- Provider transport retries occur below the wrapper, so retries do not increment the
  aggregate. Workflow `collect`, status polling, and cancel do not increment it.
- Responses are counted only after the existing normalized result schema validates.
- Pipeline `started`/`resumed` opens a monotonic active interval. Terminal
  `completed`/`failed`/`cancelled` closes it. The interval is closed before any later
  user/approval wait, so the wait gap is excluded.
- There is no reviewed task-generation cache observation port in the current runtime;
  therefore production cache fields truthfully remain `null`. The recorder accepts
  only an explicit eligible hit/miss observation for future audited cache boundaries.

### Deletion ordering

The existing History deletion commit remains authoritative: the task root is moved
to recoverable trash and the History index removal commits first. Only after that
commit do the injected workspace and resource-usage cleanup callbacks run, both are
attempted, and then committed trash is removed. Cleanup failure does not roll back a
committed History deletion; it returns only `persistence_warning: true`. The warning
is retained for same-instance idempotent retries.

### IPC and Renderer security

- One fixed `task:resource-usage` request accepts only `{ task_id }` validated by the
  existing opaque task ID schema.
- The response is the strict aggregate. Provider payloads, prompts, content, request
  or trace identifiers, prices, paths, raw timestamps, secrets, and arbitrary metric
  maps are rejected as unknown fields.
- Main reuses the existing trusted-sender/frame, Utility-ready, sender lifecycle,
  abort, and live-entry History request path. Deferred reads are aborted on both
  navigation and sender destruction; their resolved values are suppressed and only
  `M1_IPC_UNAVAILABLE` is returned.
- Preload exposes only `history.resourceUsage(taskId)`. No generic invoke, Node API,
  filesystem API, or Renderer path authority was introduced.

## Expanded-file justification

The source plan minimum was expanded only where required for a truthful production
path:

- `packages/domain/src/task-resource-usage.ts` and Domain tests/index: pure schema
  authority shared by persistence and contracts.
- Contracts index/history-utility/tests: narrow type/schema re-export, strict Utility
  detail transport, fixed channel registry, and contract coverage.
- Persistence index: narrow store/mutation export.
- Utility `runtime.ts`, `index.ts`, and runtime tests: Pipeline lifecycle observation,
  provider-lease instrumentation, and production composition.
- Utility Agent preparer/service/runtime-factory/execution-start port and focused
  tests: bounded session observation, exact lifecycle close, unique bundle capture,
  and trusted session-to-real-task flush. This is the narrow Agent lifecycle
  expansion required by the brief; it adds no Renderer or filesystem authority.
- Main `index.ts`: read-only store composition for the closed request.
- Preload `api.ts`, Preload tests, and IPC contract test: the required narrow public
  method and fixed-channel mapping.
- Renderer-facing test fixtures (`history-workbench`, provider settings, renderer app,
  localization) changed only to satisfy the newly required `OnePixApi.history`
  method in typed mocks. No Renderer production file or behavior was changed.

## GREEN and verification evidence

- Focused core after final review corrections: 4 files, 37 tests passed.
- History compatibility after final review corrections: 6 files, 46 tests passed.
- Domain/store/recorder semantic correction: 3 files, 14 tests passed.
- Closed contracts/Preload/Main: 3 files, 148 tests passed.
- Agent provisional/trusted binding: 2 files, 31 tests passed.
- Directly affected contracts/IPC/Preload/runtime/Agent/typed fixtures: 16 files,
  465 tests passed.
- Fresh Foundation Task 8 matrix: 16 files, 474 tests passed.
- `pnpm typecheck`: passed.
- `pnpm test:m2`: 73 files passed; 1,182 passed and 1 skipped.
- `pnpm migration:scan`: passed; output contained only the existing bounded
  `process-artifact` inventory.
- `pnpm --filter @onepix/desktop build`: passed for Main, Utility, Preload, and
  Renderer bundles.
- `git diff --check`: passed.
- `rg -n "root_path|absolutePath|showOpenDialog|node:fs" apps/desktop/src/renderer apps/desktop/src/preload`:
  no matches (expected exit 1).

The focused, compatibility, full Foundation, static, architecture, build, and diff
gates are rerun fresh after any review correction; the final results below supersede
intermediate results.

## Independent review

The first bounded read-only review returned `NOT READY`, with no Critical findings,
three Important findings, and two Minor findings:

1. replay digests incorrectly included process-local timing/epoch evidence;
2. Agent planning/model/lifecycle observations were absent end to end;
3. strict persisted records did not prove first-response evidence;
4. list projection unnecessarily read usage for every candidate (Minor);
5. Pipeline first-response timing samples before the durable request write (Minor).

Findings 1-4 were reproduced and fixed with the REDs above. For finding 5, the
durable request intent remains intentionally committed before the provider call;
removing that ordering without a new two-phase persistence protocol would increase
crash-loss risk. Agent provisional observations sample immediately at the normalized
outbound call. The first rereview then identified the two additional recovery
findings below.

The first final rereview returned `NOT READY`, with no Critical findings and two
additional Important recovery/evidence findings: an active replay retained an old
epoch anchor, and first-request authority followed lock order rather than monotonic
evidence. Both were reproduced by item 11, fixed without widening scope, and all
required/affected/Foundation/static/build gates were rerun fresh. The post-fix
bounded independent rereview returned `READY`: zero Critical and zero Important.
It verified the in-place active replay refresh, deterministic/reconstructible first
request and response evidence, all prior Agent/History/IPC/deletion/security fixes,
and both untouched controller ledgers. The known durable-write-before-outbound
latency tradeoff remains Minor and non-blocking.
