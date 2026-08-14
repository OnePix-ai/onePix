# Task 5 Report: Atomic provider-instance mutations and retention

## Summary

- Added strict, narrow create, update, set-default, and remove command schemas.
  Main creates profile IDs, selects repository-owned templates, allocates the
  deterministic lowest unused normalized alias, and returns only profile
  summaries rather than trusted V4 authority.
- Reconstructed updates from the current repository template plus declared
  editable/user state. Provider/template/adapter/credential placement, result
  origin policy, model authority, undeclared config, and undeclared limits remain
  outside caller control. Profile and template identities are preserved.
- Routed every mutation through settings prepare, Utility Registry prepare,
  atomic persistence, and Utility activation. Prepared settings IDs are bounded,
  opaque, one-use, snapshot-identity protected, and rollback/restart recovery is
  shared by create, update, default, and removal.
- Added exact default validation and fail-closed removal. A profile cannot be
  removed while it is a current default or while Utility reports an active or
  recoverable retained snapshot reference.
- Added fail-closed credential garbage collection. It deletes one exact reference
  only after it is absent from all live profiles, pending credential bridge
  resolutions, and Utility active/recoverable retained snapshots.
- Added strict Main/Utility reference commands. Each request carries one validated
  opaque profile ID or credential reference; each response carries only a
  Boolean `referenced` value in the standard correlated envelope.
- Added `ProviderRetainedReferenceIndex` inside Utility above the repository task
  index and verified snapshot store. It unions runtime-active tasks with
  pending/running/failed/interrupted indexed tasks, ignores only
  completed/cancelled tasks, loads only retained snapshots, stops at the first
  exact match, and returns referenced on corrupt, missing, unreadable, duplicate,
  or unknown state.

## RED evidence

Exact focused command from the brief:

```text
pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts
```

Result before production implementation: exit 1. Six of seven files failed;
two new suites could not resolve their missing production modules, eight focused
tests failed on missing mutation/reference methods and event variants, and 116
pre-existing tests passed. This was the intended failure because only whole-
profile upsert and no retained-reference RPC/index existed.

## GREEN evidence

Final exact Task 5 Step 4 command:

```text
pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts packages/persistence/test/provider-snapshot-store.test.ts packages/persistence/test/task-index.test.ts
```

Result: exit 0; 9/9 files and 160/160 tests passed.

Direct contract, credential-bridge, and IPC boundary command:

```text
pnpm vitest run packages/contracts/test/utility.test.ts apps/desktop/test/provider-credential-bridge.test.ts apps/desktop/test/ipc-handlers.test.ts
```

Result: exit 0; 3/3 files and 138/138 tests passed. The bridge suite includes an
exact pending-reference lifecycle test.

The directly affected workflow-host test initially encountered the sandbox's
loopback `EPERM`; rerunning with test-only loopback permission passed 31/31 tests.

Provider core, run with permission for test-only loopback listeners:

```text
pnpm test:provider-core
```

Result: exit 0; 35/35 files and 993/993 tests passed, with 372 loopback
connections, zero external connections, and 36 guard-ready processes.

Final root typecheck:

```text
pnpm typecheck
```

Result: exit 0.

## Security, isolation, and lifecycle proof

- Create accepts only template identity and optional alias. Two instances of the
  same template are valid; omitted aliases use the lowest normalized unused
  suffix and explicit normalized collisions fail transactionally.
- Update accepts only alias, enabled state, and the generic editable-field
  containers declared by the approved interface. The repository template decides
  which endpoint, model ID, config, or limit field is actually editable; all
  undeclared and template-controlled authority is rejected.
- Set-default requires the exact enabled, verified profile/model/capability
  identity. Workflow defaults additionally require an exact workflow identity,
  and Utility Registry preparation must resolve it without provider/model fallback.
- Removal identifies and persists only the requested profile. Default and retained
  references fail before persistence. Failures before persistence discard both
  candidates; failures after persistence restart Utility onto the persisted
  snapshot, leaving restart application idempotent.
- Credential deletion is serialized with credential writes, validates all input
  references, retains on live or Utility references, and retains on query, read,
  parse, decrypt, or write failure. It never returns credential values or the
  reference inventory.
- Main sends no task IDs to Utility reference commands and receives no task IDs,
  paths, snapshots, file details, credential refs, or secrets. Runtime-owned
  active IDs and repository-owned recoverable IDs remain entirely inside Utility.

## Files changed

- Main mutation and persistence:
  `apps/desktop/src/main/provider-profile-mutations.ts`,
  `provider-settings-service.ts`, `provider-configuration-coordinator.ts`,
  `provider-credential-service.ts`, `provider-credential-bridge-host.ts`, and
  `index.ts`.
- Typed Main/Utility boundary:
  `packages/contracts/src/utility.ts`,
  `apps/desktop/src/main/provider-utility-client.ts`,
  `apps/desktop/src/utility/runtime.ts`, and
  `apps/desktop/src/utility/index.ts`.
- Utility-owned retention:
  `apps/desktop/src/utility/provider/profile-references.ts`.
- Focused tests under `apps/desktop/test` for mutation schemas, settings,
  coordinator rollback/restart/removal, credential GC and bridge leases, retained
  references, Utility client/runtime, plus Utility contract assertions.

## Self-review and remaining risk

- Confirmed strict Zod request/event objects reject extra task IDs, paths,
  snapshots, credential material, and undeclared mutation authority. New safe
  mutation results and settings candidates are frozen; settings snapshots remain
  recursively frozen and canonically reconstructed before commit.
- Confirmed active/recoverable retention uses exact profile and credential
  equality, never provider/model fallback, and fails closed for unknown task
  status, duplicate index entries, missing snapshots, and unreadable/corrupt
  index or snapshot state.
- Confirmed Task 3 template authority and Task 4 exact profile isolation and
  versioned recoveries remain intact. The existing whole-profile upsert is retained
  only for the established migration/workflow-refresh and pre-Task-7 compatibility
  path; the new mutation coordinator methods do not expose it.
- Confirmed no Task 6 verification UI, Task 7 Renderer settings UI, Task 8-10
  task inputs/forms, provider expansion, reference-project linkage, or Python was
  added. No persistence task-index or snapshot-store format was changed.
- `git diff --check` is clean. The focused mutation, contract/IPC, provider-core,
  workflow-host, and root typecheck gates are green. No known Task 5 correctness
  concern remains.

## Commit

`feat: manage provider instances atomically` (this report is included in the
commit).
