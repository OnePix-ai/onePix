# Task 4 report — durable publication intents and native ProjectOutputPublisher

## Scope

Implemented repository-owned project-output intents and replaced the Utility's
path-based Node publication helper with the reviewed Task 3 native client. Project
publication now prepares an exact durable attempt before native launch, revalidates
the project only after the native lease is held, streams bounded repository artifacts
once, and acknowledges a validated native terminal only after the corresponding
intent transition is durable. Global output remains a no-op at this boundary.

The old `project-output-helper-source.ts` and all publisher-owned filesystem mutation,
child-process, recovery deletion, and path fallback code were removed.

## Genuine RED evidence

The persistence contract was written before its production module. The first run was:

```text
pnpm vitest run packages/persistence/test/project-output-intent-store.test.ts
FAIL: 1 file, 19 tests failed
Cause: TypeError: FsProjectOutputIntentStore is not a constructor
```

After the persistence implementation was green, the legacy publisher test suite was
replaced by native-boundary contracts. The first publisher run was:

```text
pnpm vitest run apps/desktop/test/project-output-publisher.test.ts
FAIL: 16 failed, 5 passed of 21
```

The failures showed that the old publisher did not prepare intents, call the injected
native client, probe durable attempts, retain failed attempts, or use the durable
acknowledgment fence.

Additional test-first recovery hardening produced these observed failures:

- A strict real `FsProjectOutputIntentStore` first-publish test failed with the fixed
  `PROJECT_OUTPUT_FAILED` error because the publisher passed the prepared record,
  including its three record-only fields, to the exact transition parser. Normalizing
  it to the immutable binding made the targeted test pass.
- Exact `committed -> retained` recovery tests initially failed in six places: store
  restart and concurrency retained `committed`, and publisher failed/retained/no-
  terminal probe cases also retained `committed`. The approved transition edge was
  then added without permitting any transition out of `retained`.
- A fake client returning `committed` without invoking the mandatory callback caused
  completion to resolve. An explicit `callbackStarted`/`callbackCompleted` one-shot
  fence now rejects that path and durably retains the prepared authority.
- Independent prereview found that the first single-record implementation used only
  `withProcessTaskLock`; two onePix processes could both pass the pre-rename target
  check and replace each other's prepared/terminal record. The create-only primitive
  RED was `1 file, 3 failed`: both new functions were missing and the post-link crash
  worker timed out. Marker-shape RED was `7 failed, 16 passed of 23`: the old store did
  not create/read the three immutable authority markers. The amended atomic/store run
  is `2 files, 29 passed`, including real forked preparation and terminal races.

## Implemented behavior

### Durable intent store

- `FsProjectOutputIntentStore` stores fixed, append-only
  `project-output-intent.prepared.json`, `.committed.json`, and `.retained.json`
  authority markers inside the repository-owned task directory. Every marker is a
  complete strict record and contains no project root, absolute storage path, native
  identity, or artifact content.
- The strict schema binds version `1`, protocol `1.0`, task/project IDs, nonnegative
  expected revision, opaque attempt ID, lowercase SHA-256 manifest, artifact count,
  aggregate bytes, slot `0..31`, store-owned timestamps, and state.
- All operations reuse the existing guarded Persistence roots, directory identities,
  canonical encoder, bounded reader, and fixed `StorageFailure` sanitization. A narrow
  create-only atomic primitive was added after prereview proved replace-by-rename was
  insufficient across processes: it writes and fsyncs one private `0600` file, uses a
  same-directory hard link as the portable no-replace linearization point, syncs the
  directory, and removes only the exact private link.
- Temporary creation is bounded to 32 fixed `O_EXCL` slots per authority filename.
  A process death before linking leaves a non-authoritative orphan which is never
  adopted or automatically deleted; a death after linking leaves an authoritative
  target plus one exact same-inode private link that guarded reads can validate,
  unlink, and directory-sync. A full slot set fails closed for maintenance rather
  than growing without bound.
- `prepare` accepts only a new exact binding. The allowed transition graph is
  `prepared -> committed | retained`, exact `committed -> retained`, and same-state
  idempotence for `committed`/`retained`. `retained` cannot become prepared or
  committed. Every edge requires the complete immutable binding and `prepared_at`.
- Loads validate prepared plus both possible terminal markers before applying
  monotonic retained precedence. A corrupt or foreign committed marker is not hidden
  by a valid retained marker. `markCommitted` rereads after its create and rejects if
  retention won; `markRetained` may linearize after committed and can never be
  overwritten by a stale writer.
- Store-owned timestamps come only from its injected trusted clock. Backward time,
  malformed/corrupt/duplicate-key records, unknown keys, stale revisions, changed
  bindings, symlinks, root replacement, and identity races fail closed with no path in
  the error.

### Native publisher and recovery

- `complete(taskId)` loads the immutable workspace first and returns immediately for
  global output without touching project, artifact, intent, or native-client
  dependencies. Utility startup may construct the trusted Task 3 client, but its
  constructor only creates the resolver; a global completion causes no manifest
  resolution or process spawn.
- A project publication reads the current project and ordered artifact records,
  validates the 16,384 count limit, the shared ArtifactStore aggregate byte budget,
  task/path/digest metadata, and Task 3 portable-path contract, then computes the
  manifest through `canonicalNativeManifestSha256`.
- A new publication generates a cryptographically random attempt ID and slot and
  durably prepares the intent before calling `NativeFsGuardClient.publish`.
- An exact durable `prepared` or `committed` intent uses only `operation: "probe"`.
  It accepts only Task 3's exact `already-committed-exact` receipt. A retained intent,
  changed manifest/project/revision, or missing/corrupt intent authority fails closed;
  no content/path-based adoption or deletion exists.
- `afterLeaseAcquired` immediately rereads the project and compares project ID,
  canonical root, and expected revision before Task 3 can stream the manifest.
- Each native artifact owns a single-use `read` closure. It calls `ArtifactStore.get`
  exactly once, then validates actual byte count and SHA-256 before returning those
  bytes to Task 3. Probe never reads artifact bytes.
- The mandatory acknowledgment callback is one-shot and tracks both entry and durable
  completion. Exact publish/replay success marks the same binding committed; validated
  failed/retained terminals mark it retained. Callback rejection remains Task 3's
  sanitized acknowledgment failure and is never followed by a second transition.
- When Task 3 aborts before invoking the callback, the publisher attempts to mark the
  exact durable binding retained. Failure of that best-effort terminal store does not
  replace the fixed public error; the existing durable record remains recovery
  authority.
- All publication failures emit at most the existing fixed warning containing only
  its closed code and task ID. `DefaultTaskCoordinator` continues to turn completion
  failure into one durable sequenced failed terminal.

### Utility startup

- Utility constructs `FsProjectOutputIntentStore(tasksRoot, clock)` and the trusted
  `NativeFsGuardClient` from the already-validated `resourcesRoot` argument.
- The fixed repository-owned lease root is derived only as
  `<userDataRoot>/onepix/project-leases` and created private. The native client remains
  the final no-follow/identity/mode authority.
- Runtime target is derived only from `process.platform` and `process.arch` and accepts
  exactly `darwin-x64`, `darwin-arm64`, `win32-x64`, and `linux-x64`. Windows retains
  Task 3's fail-closed production behavior; no adapter or fallback was invented.

## Security self-review

- **Recovery authority:** only the current repository intent and its complete immutable
  binding can publish/probe/transition. Prepared restart never republishes, committed
  uncertainty degrades to retained, and retained authority is terminal. There is no
  prefix/content discovery, adoption, recursive cleanup, or deletion path.
- **Callback ordering:** Task 3 owns validated-terminal plus actual-exit ordering. The
  publisher's mandatory one-shot callback is the durable fence; a skipped, duplicate,
  or rejected callback cannot complete the task. No second transition can overwrite an
  acknowledgment uncertainty.
- **Project race:** the project ID/root/revision check runs inside exactly
  `afterLeaseAcquired`. A mismatch throws before manifest streaming; callback-free
  abort retains the prepared attempt.
- **Artifacts:** metadata is sorted and bounded before preparation; actual bytes are
  read once and checked against the JSON ArtifactStore record during native streaming.
  Global and probe flows read no bytes.
- **Persistence filesystem:** canonical create-only writes and guarded no-follow reads
  preserve repository/task directory identity across symlink, replacement, hard-link,
  malformed JSON, and multi-process overlapping transitions. The only accepted
  recovery shape is a present target with link count two and exactly one bounded
  private same-device/same-inode name; missing targets never adopt temps, and foreign,
  multiple, malformed, or link-count-greater-than-two shapes fail closed. Serialized
  JSON and fixed errors contain no absolute path or native identity.
- **Process boundary:** the publisher contains no `node:child_process`, filesystem,
  path-mutation, old helper-source, or fallback import. Task 3 remains the sole native
  process/protocol/permit boundary.
- **Explicit limit:** as in the approved design, this does not claim protection from a
  continuously malicious same-user process changing entries at every syscall boundary.

## Verification

Fresh required focused gates:

```text
pnpm vitest run packages/persistence/test/project-output-intent-store.test.ts \
  apps/desktop/test/project-output-publisher.test.ts \
  packages/application/test/task-coordinator.test.ts \
  packages/persistence/test/artifact-store.test.ts
PASS: 4 files, 98 tests

pnpm vitest run packages/persistence/test/atomic-json-create-only.test.ts \
  packages/persistence/test/project-output-intent-store.test.ts \
  apps/desktop/test/project-output-publisher.test.ts \
  packages/application/test/task-coordinator.test.ts \
  packages/persistence/test/artifact-store.test.ts \
  --no-file-parallelism --reporter=dot
PASS: 5 files, 108 tests

pnpm typecheck
PASS

pnpm --filter @onepix/desktop build
PASS: main 1,683 modules; preload 181; renderer 1,953
Existing Vite dynamic/static media import warning only.

pnpm supply-chain:check
PASS: SUPPLY_CHAIN_CHECK_PASS components=262
```

Fresh adjacent Utility/startup/native-client/Persistence evidence:

```text
pnpm vitest run apps/desktop/test/electron-utility-child.test.ts \
  apps/desktop/test/utility-runtime.test.ts \
  apps/desktop/test/native-fs-guard-client.test.ts \
  packages/persistence/test/task-workspace-store.test.ts \
  packages/persistence/test/project-repository.test.ts \
  --no-file-parallelism --reporter=dot
PASS: 5 files, 155 tests
```

Source scans found no old helper-source symbol, `AnchoredPublicationHelper`, legacy
phase protocol, child-process import, filesystem/path mutation import, or direct
project output path in the new publisher. `git diff --check` passed before the final
report update and is rerun as the final commit gate.

Independent rereview after the cross-process amendment reported `READY` with no
Critical or Important finding.

## Review fix round 1/5

Two later Important findings were reproduced and fixed test-first:

1. The first append-only loader collected `prepared -> committed -> retained` once.
   A barrier proved that it could observe committed absent, then miss a newly inserted
   corrupt/foreign committed marker, observe a valid retained marker, and return
   retained even though no valid snapshot ever contained that state. Symmetrically it
   could return committed after a corrupt/foreign or valid retained marker appeared
   just after retained was observed absent.
2. Create-only recovery used `opendir`, so its memory/work scan still grew with all
   unrelated task-directory entries despite the 32-slot authority namespace.

Observed RED evidence:

```text
pnpm vitest run packages/persistence/test/atomic-json-create-only.test.ts --reporter=dot
FAIL: 2 failed, 6 passed of 8
- 2,000 unrelated files caused one opendir scan (expected zero)
- noncanonical .create-32.tmp was treated as authority (expected ignored)

pnpm vitest run packages/persistence/test/project-output-intent-store.test.ts --reporter=dot
FAIL: 6 failed, 22 passed of 28
- five deterministic new barrier failures covered corrupt/foreign lower markers,
  corrupt/foreign higher markers, and a valid higher-marker interleaving
- one pre-existing fork race was timing-sensitive in that run; its targeted rerun
  passed, and the stable-collection implementation subsequently passed the full file
```

The loader now collects markers highest-to-lowest as
`retained -> committed -> prepared` and resolves only after two consecutive complete
collections have identical presence and exact record fields. At most four collections
are attempted: with a valid prepared authority already present, committed and retained
can each append only once; anything still unstable fails closed. Parse failures remain
immediate. Therefore a returned collection has a linearization point before any
unobserved later higher marker, and an already-existing corrupt/foreign lower marker
cannot be hidden by retained precedence. Restart repeats the same validation.

Create-only recovery now probes exactly the current authority filename's 32 canonical
private slots; it never enumerates the task directory. A stable missing target performs
34 authority-path `lstat` probes total (32 slots, recovery target, bounded read target),
independent of 2,000 unrelated entries. Noncanonical/private-looking entries and other
authority namespaces are nonauthority and ignored. Canonical foreign occupied slots
consume only that authority's bounded capacity; one exact same-inode recovery link can
still be removed without touching a foreign occupied slot. Simultaneous committed and
retained namespace writers killed after the durable-link boundary both recovered their
own exact target with link count one.

Round-1 GREEN evidence before the full gates:

```text
pnpm vitest run packages/persistence/test/atomic-json-create-only.test.ts \
  packages/persistence/test/project-output-intent-store.test.ts \
  --no-file-parallelism --reporter=dot
PASS: 2 files, 38 tests
```

### Round-1 verification stabilization

A later controller run reproduced a test-infrastructure failure (`3 failed of 108`),
not a production regression. The fixed-probe test created 2,000 unrelated files
sequentially and could exceed Vitest's five-second default. Its timed-out async body
then continued while `afterEach` removed and `beforeEach` replaced the shared
`directory` variable, producing cascading `ENOTEMPTY` and guard failures in later
tests. Cold relative-TypeScript-loader startup could also exceed the test helper's
hardcoded five-second child-message watchdog under the full five-file gate.

The stabilization is test-only:

- the explicit `opendir === 0` and exact 34-probe instrumentation now uses 128
  unrelated entries, which is sufficient to prove work is independent of directory
  size without making filesystem population the test's dominant cost;
- the slow setup captures its own fixture directory and is tracked so teardown awaits
  it;
- atomic and intent-store child processes are tracked, terminated, and awaited before
  fixture removal;
- child readiness/results/exits remain condition-based IPC/process events, with a
  documented 15-second test-only stuck-child watchdog and 20-second worker test case
  budget. No production timeout or assertion was weakened.

Fresh stability evidence:

```text
atomic-json-create-only.test.ts repeated twice
PASS: 10/10 (2.80s)
PASS: 10/10 (2.67s)

controller exact five-file gate repeated twice
PASS: 5 files, 108/108 (23.18s)
PASS: 5 files, 108/108 (22.90s)

pnpm typecheck
PASS
```

## Concerns and handoff

- Task 5 must make project relocation/removal consume the same fixed native lease root;
  until then, this task supplies only the Utility publication side of that exclusion.
- Task 7 must package the exact target manifest/binary and supply the reviewed Windows
  inherited-overlapped-pipe/ACL adapter. Current Windows production remains fail closed.
- Retained-slot maintenance UI and packaged smoke evidence remain later-plan work. This
  task deliberately never deletes, adopts, or retries a retained publication.
- A crash before create-only linking can consume one of the fixed private temp slots.
  It is deliberately not auto-cleaned because it may belong to a live peer. The set is
  bounded at 32 per authority filename and exhaustion fails closed; a future explicit
  maintenance flow may reclaim independently proven dead pre-link orphans.
- The controller-owned `ledger.md` modification was not edited, staged, or committed.
