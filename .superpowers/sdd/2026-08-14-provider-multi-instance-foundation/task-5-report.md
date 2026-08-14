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

---

## Fix round 1 (2026-08-15)

Fix base: `25faae99a3621a39c859d5a99ea789fdf74676ca`.

### Finding 1 — authoritative retained-task discovery

Root cause: `ProviderRetainedReferenceIndex` treated the derived `FsTaskIndex`
as the task universe even though ordinary `DefaultTaskCoordinator` transitions
persist through `FsTaskStore.saveRun`. Agent and Batch starts could likewise be
absent from that index in the live Utility generation. A retained provider
snapshot could therefore be invisible until restart reconciliation.

Behavior test/mutation caught: three real before-restart integrations start an
ordinary, Agent, and Batch task using a provider snapshot, then query the exact
profile and credential without relying on a restart or index reconciliation.

RED:

```text
pnpm vitest run apps/desktop/test/provider-profile-references.test.ts -t "discovers a retained"
```

Result: exit 1; 3/3 selected tests failed because both exact references were
reported absent.

Implementation: `FsTaskStore.listTaskIds()` now securely enumerates the
repository-owned task artifact directories. The Utility reference index loads
the authoritative run artifact for each discovered task, retains
pending/running/failed/interrupted plus runtime-active task IDs, excludes only
completed/cancelled, and loads only the corresponding retained snapshots.
Missing, corrupt, unreadable, duplicate, mismatched, or unknown state remains
fail-closed. The Utility composition injects the shared `FsTaskStore`; the
derived index is no longer authoritative for removal safety.

GREEN:

```text
pnpm vitest run apps/desktop/test/provider-profile-references.test.ts -t "discovers a retained"
```

Result: exit 0; 3/3 selected tests passed.

```text
pnpm vitest run apps/desktop/test/provider-profile-references.test.ts packages/persistence/test/task-store.test.ts packages/persistence/test/provider-snapshot-store.test.ts
```

Result: exit 0; 73/73 tests passed.

### Finding 2 — Utility-owned removal reservation

Root cause: the prior Boolean reference response ended before settings
prepare/persist/activation or credential deletion. A new direct, Agent, Batch,
restore, connection-test, or pending credential-bridge reference could begin in
that interval.

Behavior tests/mutations caught:

- The barrier unit test closes the gate before the asynchronous retained query,
  holds it after issuing the opaque ID, rejects new snapshot and credential
  trackers, and reopens only for the exact release.
- Utility contract/client/runtime tests require strict reserve/release commands,
  an opaque response only, and no task ID, path, snapshot, reference inventory,
  or secret in Main-visible events.
- Host tests prove retained and restored registry leases block removal and that
  retain/restore cannot cross an active reservation.
- Credential bridge tests prove pending resolution and the returned one-use
  lease remain tracked through abort/timeout/failure/use/revoke/dispose.
- Main coordinator and credential-service tests prove the opaque reservation is
  held through prepare, persistence, activation/recovery, or atomic deletion and
  released in `finally`.

RED commands/results:

```text
pnpm vitest run apps/desktop/test/provider-profile-references.test.ts -t "closes the retain"
```

Exit 1; 1 failed because `ProviderRemovalReservationBarrier` did not exist.

```text
pnpm vitest run packages/contracts/test/utility.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts -t "removal reservation|safe command|safe event"
```

Exit 1; 7 failed: five strict discriminator rejections, one missing client
method, and one Utility runtime failure.

```text
pnpm vitest run apps/desktop/test/utility-provider-host.test.ts -t "tracks every retained"
pnpm vitest run apps/desktop/test/provider-credential-bridge.test.ts -t "serializes pending"
```

Each exited 1 with one failure because its active reference was invisible and a
reservation was wrongly issued.

```text
pnpm vitest run apps/desktop/test/provider-configuration-coordinator.test.ts -t "holds the Utility profile-removal"
pnpm vitest run apps/desktop/test/provider-credential-service.test.ts -t "holds a Utility credential-removal"
```

Each exited 1 with one failure: Main never reserved profile removal, and
credential GC still called the point-in-time Boolean seam.

Implementation: Utility owns one shared `ProviderRemovalReservationBarrier`.
Its strict `provider_removal_[a-z0-9]{26}` IDs are bounded, non-reissued, and
one-use. The gate closes before authoritative reference validation and remains
closed through exact release or bounded orphan cleanup. `UtilityProviderHost`
tracks every `retainCurrent`, `restore`, connection-test, and nested retained
lease; `ProviderCredentialBridgeClient` tracks before pending registration and
through the resulting credential lease. Main holds only the opaque reservation
ID across mutation/GC and releases it on success, discard, rollback, and error.
The original strict reference queries still return only `{referenced:boolean}`.

GREEN: all focused commands above passed. The combined reference, contract,
client, runtime, host, bridge, coordinator, and credential matrix passed
194/194 tests.

Lifecycle/deadlock review: the gate rejects new ownership rather than waiting,
so it introduces no lock-order cycle. A restore overlapping an already-issued
reservation fails at lease handoff and releases its raw registry lease. Pending
credential abort, timeout, post failure, failed response, client dispose, lease
use, and lease revoke each release exactly once. Utility-generation shutdown
destroys the in-process gate, while its bounded timeout prevents an orphaned
request ID from blocking the next live operation indefinitely.

### Finding 3 — remove Renderer whole-profile authority

Root cause: `provider:upsert` accepted a Renderer-authored V3 profile, including
create identity and template-controlled adapter/model/result-origin authority.
Credential attachment also rebuilt a whole draft, and trusted upsert silently
reselected defaults.

Behavior tests/mutations caught:

- IPC contracts require only strict create/update/set-default/remove requests;
  create rejects caller `profile_id`, update rejects adapter, provider,
  template, credential placement, and result-origin authority.
- IPC handler tests prove valid narrow update routing, strict rejection before
  coordinator invocation, and dedicated credential attachment without whole
  `apply`.
- Preload tests prove no `upsert` method remains and each new operation maps to
  its fixed strict channel.
- Settings tests prove an update cannot silently clear a current default and a
  credential attachment leaves defaults byte-for-byte unchanged.

RED commands/results:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts -t "exposes only narrow provider mutation"
```

Exit 1; legacy `providerUpsert` was still present.

```text
pnpm vitest run apps/desktop/test/ipc-handlers.test.ts -t "routes only strict narrow provider mutations|stores a credential once"
```

Exit 1; 2/2 failed because update was unrouted and credential attachment called
whole-profile `apply`.

```text
pnpm vitest run apps/desktop/test/preload-api.test.ts -t "exposes strict narrow provider mutation"
```

Exit 1; public `upsert` was still exposed.

```text
pnpm vitest run apps/desktop/test/provider-settings-service.test.ts -t "leaves defaults unchanged"
```

Exit 1; update silently changed defaults from the exact prior selections to
`{}`.

Implementation: `provider:upsert` and the Renderer draft schema/export were
removed. Fixed strict Renderer channels are now `provider:create`,
`provider:update`, `provider:set-default`, and `provider:remove`. Their responses
contain only mutation/default summaries. The preload re-reads the already-safe
list after an update for UI display; it never sends that profile back as write
authority. Credential set calls a trusted `prepareAttachCredential` lane that
changes only the exact credential reference after repository/template and
credential validation. Normal create, update, and attachment preserve defaults;
an edit that would invalidate a default is rejected until an explicit
set-default/removal decision. Trusted `prepareUpsert` remains reachable only by
the existing migration/workflow-refresh compatibility code, not IPC/preload.

GREEN: all four focused commands passed. Full IPC contracts, IPC handlers,
preload, provider settings, Renderer settings, and Renderer workbench suites
passed in the later 417/417 matrix.

Source audit:

```text
rg -n "provider:upsert|providerUpsert|providers\.upsert" apps/desktop/src packages/contracts/src tests/contract
```

Result: no matches.

### Finding 4 — reject Utility candidate digest before persistence

Root cause: the coordinator trusted `provider.prepared.snapshot_id`, committed
settings, and compared identity only after Utility activation. An adversarial or
corrupt Utility response could therefore persist the settings candidate first.

Behavior test/mutation caught: Utility prepares a different exact snapshot ID;
the test requires both candidates to be discarded, no settings commit or
restart, and the old persisted/current readiness to remain intact.

RED:

```text
pnpm vitest run apps/desktop/test/provider-configuration-coordinator.test.ts -t "mismatched snapshot"
```

Exit 1; the create unexpectedly resolved after settings persistence.

Implementation: both the narrow mutation lane and trusted compatibility apply
lane compare `utilityCandidate.snapshot_id` with the settings candidate's exact
`snapshot_id` immediately after Utility prepare. A mismatch enters the shared
pre-persistence discard path for both opaque candidates.

GREEN: the same command exited 0; 1/1 selected test passed.

### Final verification

Exact Task 5 Step 4 command:

```text
pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts packages/persistence/test/provider-snapshot-store.test.ts packages/persistence/test/task-index.test.ts
```

Result: exit 0; 9/9 files, 170/170 tests.

Directly affected contracts, IPC, credential bridge, provider host, preload,
Renderer settings/workbench, and task-store persistence:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts tests/contract/ipc.contract.test.ts apps/desktop/test/provider-credential-bridge.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx packages/persistence/test/task-store.test.ts
```

Result: exit 0; 11/11 files, 417/417 tests.

Ordinary, Agent, and Batch affected suites:

```text
pnpm vitest run packages/application/test/task-coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility-batch-service.test.ts
```

Result: exit 0; 3/3 files, 23/23 tests.

The workflow-host suite initially hit sandbox `listen EPERM` on
`127.0.0.1`; the required loopback-permitted rerun passed 31/31 tests.

Provider core (loopback-permitted):

```text
pnpm test:provider-core
```

Result: exit 0; 35/35 files, 1009/1009 tests, 372 loopback connections,
0 external connections, and 36 guard-ready processes.

Final static/audit gates:

```text
pnpm typecheck
git diff --check
```

Both exited 0. The changed-file audit found no forbidden legacy-project name,
path/dependency/file linkage, or Python, and no secret/reference inventory was
added to Renderer or Main-visible Utility events.

### Fix-round files and self-review

Production changes cover authoritative task enumeration, Utility reference and
reservation ownership, provider host/credential bridge tracking, strict Utility
contracts/client/runtime, Main mutation/credential/settings coordination, strict
IPC/preload/Renderer routing, and contract exports. Tests cover each boundary,
the real ordinary/Agent/Batch origins, rollback/restart, and renderer authority.

Self-review confirms exact profile/credential equality (never provider/model
fallback), one shared Utility gate, fail-closed corrupt/unreadable state,
candidate identity comparison before persistence, sanitized error boundaries,
no Main-visible task IDs/paths/snapshots/inventories/secrets, and no unrelated
profile or credential deletion. No known fix-round correctness concern remains.

## Fix round 2 — renewable removal leases and safe Renderer updates

Fix base: `c56df9e4d286ce8627455a6351c199440768be79`.

### Finding 1 — keep the removal reservation live for the full operation

Root cause: Utility issued a reservation with an unconditional 30-second
timeout. Main held the opaque ID through profile persistence/activation or
credential persistence, but it had no renewal command. An operation that
outlived the timeout therefore lost the retain/restore/credential-registration
barrier before its destructive work finished.

Behavior tests and production mutation caught:

- a short three-unit Utility lease is renewed twice by Main while the protected
  operation remains pending beyond the original expiry;
- queued expiry callbacks from both pre-renewal lease generations cannot open
  the gate;
- only the exact live reservation can renew, and neither release nor expiry can
  be resurrected;
- stopping the heartbeat on an operation failure waits for an in-flight renewal,
  releases exactly once, and leaves queued Main callbacks inert;
- a stopped/crashed heartbeat expires without an explicit release.

RED:

```text
pnpm exec vitest run apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-removal-lease.test.ts
```

Exit 1; 2/2 files failed. The barrier test failed because `renew` did not exist;
the Main lifecycle suite could not load because the lease keeper did not exist.
The existing reference suite otherwise had 11 passing tests.

Implementation:

- strict V1 Utility control messages add only
  `provider.removal-renew { reservation_id }` and
  `provider.removal-renewed { reservation_id }`;
- Utility renews only the matching live reservation and re-arms its bounded
  timeout. Each arm has a monotonically increasing in-memory generation, so an
  already queued stale timeout cannot clear the renewed lease;
- Main uses a recursive timeout heartbeat at 10 seconds against Utility's
  shared 30-second lease duration. It runs only while the protected operation
  is active, stops scheduling before cleanup, awaits any in-flight renewal, and
  then releases. Timer cleanup failure is safe because queued callbacks check
  the inactive flag;
- profile removal and credential garbage collection both use this lifecycle
  helper. Their existing prepare/persist/activate, rollback, and fail-closed
  behavior is unchanged;
- request failure stays sanitized, and a lost Main heartbeat or crash still
  permits bounded Utility cleanup.

GREEN:

```text
pnpm exec vitest run apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-removal-lease.test.ts
```

Exit 0; 2/2 files, 14/14 tests passed.

The directly affected lease, contracts, client/runtime, coordinator, credential,
and Renderer settings selection later passed 8/8 files and 179/179 tests.

### Finding 2 — omit template-owned limits from Renderer updates

Root cause: the Renderer constructed every update with the complete sanitized
`profile.limits` object. The strict settings service correctly rejects fields
not declared editable by the trusted template; the built-in
`openai-compatible` template declares origin and model ID, not execution
limits. An ordinary save therefore failed before persistence.

Behavior test and production mutation caught: a production Renderer update
builder is sent through the real preload API, a registered IPC handler,
`ProviderConfigurationCoordinator`, and `PersistentProviderSettingsService`.
It must save the built-in successfully while preserving exact limits and
defaults. The fixture uses unique prepared IDs so the observed rejection is the
undeclared limits behavior, not a prepared-ID collision.

RED:

```text
pnpm exec vitest run apps/desktop/test/ipc-handlers.test.ts -t "saves a built-in through Renderer, preload, IPC, and the real settings service"
```

Exit 1; 1 selected test failed and 88 were skipped. The preload received the
sanitized IPC failure because Main rejected the complete undeclared limits
object.

Implementation: the Renderer update omits `limits`. Timeout and concurrency
remain visible as canonical template-owned values but are read-only, so the UI
does not imply that an ignored edit will persist. Main's strict template
authority and `ProviderProfileUpdateCommand` validation are unchanged; no
additional limits became editable. Normal saves continue to send only the
narrow enabled state, this built-in's permitted endpoint/model edits, and the
exact profile identity.

GREEN:

```text
pnpm exec vitest run apps/desktop/test/ipc-handlers.test.ts -t "saves a built-in through Renderer, preload, IPC, and the real settings service"
```

Exit 0; 1 selected test passed and 88 were skipped. Renderer component and
workbench regressions additionally assert read-only limits and no `limits`
property in update payloads.

### Round-2 final verification

Exact Task 5 Step 4 matrix:

```text
pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts packages/persistence/test/provider-snapshot-store.test.ts packages/persistence/test/task-index.test.ts
```

Exit 0; 9/9 files, 172/172 tests passed.

Contracts, IPC, credential bridge, Utility host, preload, Renderer, persistence,
and the new lease lifecycle:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts tests/contract/ipc.contract.test.ts apps/desktop/test/provider-credential-bridge.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx packages/persistence/test/task-store.test.ts apps/desktop/test/provider-removal-lease.test.ts
```

Exit 0; 12/12 files, 422/422 tests passed.

Ordinary, Agent, and Batch:

```text
pnpm vitest run packages/application/test/task-coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility-batch-service.test.ts
```

Exit 0; 3/3 files, 23/23 tests passed.

The combined run's workflow-host tests hit the expected sandbox
`listen EPERM` on `127.0.0.1`; the permitted rerun passed 31/31 tests.

```text
pnpm test:provider-core
```

Exit 0 with loopback permission; 35/35 files and 1012/1012 tests passed,
with 372 loopback connections, 0 external connections, and 36 guard-ready
processes.

```text
pnpm typecheck
git diff --check
```

Both exited 0.

### Round-2 files and self-review

Production files:

- `packages/contracts/src/utility.ts`
- `packages/contracts/src/index.ts`
- `apps/desktop/src/utility/provider/profile-references.ts`
- `apps/desktop/src/utility/runtime.ts`
- `apps/desktop/src/utility/index.ts`
- `apps/desktop/src/main/provider-removal-lease.ts`
- `apps/desktop/src/main/provider-utility-client.ts`
- `apps/desktop/src/main/provider-configuration-coordinator.ts`
- `apps/desktop/src/main/provider-credential-service.ts`
- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`

Tests cover strict renew schemas, sanitized client/runtime payloads, stale
expiry races, stop/await/release ordering, crash expiry, profile and credential
integration, the real Renderer-to-service path, read-only template limits, and
the unchanged default snapshot.

Lifecycle audit: renewal and release serialize in Main; Utility operations are
synchronous per message and compare the exact live ID; stale callbacks carry a
generation and cannot clear a later arm; release/expiry cannot be renewed; all
success, failure, rollback, and corrupt-bundle returns pass through cleanup;
lost heartbeat cleanup remains bounded. The renewal command contains only an
opaque reservation ID, and its response adds no task IDs, paths, snapshots,
inventories, credentials, or secrets. Main receives none of those details.

Scope audit found no legacy whole-profile Renderer upsert reachability, no
provider/model fallback, no reference-project linkage or dependency, and no
Python. The changes do not alter exact profile/credential isolation, trusted
template authority, V1 compatibility, or task snapshot recovery. No known
round-2 correctness concern remains.
