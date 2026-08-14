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

## Fix round 3 — fenced removal completion and compensation

Base: `0bda9be44484802af8a568d7f5a1bfdf2cc201ea`.

### Root cause and protocol

The round-2 heartbeat recorded renewal failure but did not revoke or fence the
writer. The destructive promise could therefore persist or delete after the
Utility TTL reopened `retainCurrent`/`restore`/credential admission. A
post-operation error did not undo the completed side effect.

The correction adds a strict one-use protected phase. Main synchronously renews
the exact opaque reservation and sends `provider.removal-protect` before work.
Ordinary, unprotected reservations still expire and reopen normally. A
protected expiry becomes terminal/lost and rejects renew and exact fenced
activation, but keeps Utility admission closed until compensation settles and
the exact reservation is released. The Main supervisor holds the same opaque
fence across Utility child generations, blocks direct/Agent/Batch/provider-test
admission, and defers a new generation's credential bridge registration until
release. Utility runtime disposal clears its dead owner epoch; Main client
disposal clears the corresponding supervisor owner fence.

`withProviderRemovalLease` now passes an `AbortSignal`, performs the initial
renew/protect synchronously, stops and awaits the heartbeat, never races a
detached operation, and invokes compensation while exclusion is still held.
If compensation fails, it deliberately does not release the fence. Settings
and credential writes renew once more immediately before the irreversible
write. Removal activation uses the strict
`provider.removal-activate(prepared_id, reservation_id)` command; Utility
authorizes the exact still-live protected reservation before activation.

Profile compensation atomically writes the old trusted snapshot, prepares and
activates that exact snapshot in Utility, and restores readiness before
release. It runs for any failed removal after preparation, including an
expired activation fence observed before the next heartbeat. Credential
compensation retains the exact parsed bundle, waits for an in-flight save to
settle, rewrites the original bundle, restores the exact reference, and only
then releases; queued `resolve` calls remain serialized behind the credential
write lane.

### RED evidence

Initial renew/protected-expiry behavior:

```text
pnpm exec vitest run apps/desktop/test/provider-removal-lease.test.ts apps/desktop/test/provider-profile-references.test.ts
```

Exit 1; 3 failed, 14 passed, with one expected unhandled error from the absent
AbortSignal. The tests caught all three old mutations: destructive work began
without a synchronous renew, `protect` did not exist, and TTL immediately
reopened the gate.

Main owner fencing across a Utility generation crash:

```text
pnpm exec vitest run apps/desktop/test/utility-supervisor.test.ts -t "keeps provider-reference admission fenced"
```

First exit 1; 1 failed, 39 skipped because the supervisor had no owner fence.
After adding the owner fence, extending the same regression to credential
registration produced a second exit 1; the restarted generation had already
received a bridge transfer instead of deferring it.

Removal activation correlation:

```text
pnpm exec vitest run apps/desktop/test/provider-configuration-coordinator.test.ts -t "holds the Utility profile-removal reservation"
```

Exit 1; 1 failed, 21 skipped. The coordinator called ordinary
`utility.activate` rather than the reservation-correlated activation command.

Paused profile operations:

```text
pnpm exec vitest run apps/desktop/test/provider-configuration-coordinator.test.ts -t "aborts before settings commit|compensates a settings commit|holds the Utility profile-removal"
```

The first run exited 1; 2 failed, 1 passed, 21 skipped because lease loss leaked
`ProviderRemovalLeaseError` instead of the sanitized profile mutation error.
The behavior regressions force loss before commit and while commit is in
flight; they assert no commit in the first case and exact settings, Utility,
and readiness restoration before release in the second.

An additional audit found a separate pre-heartbeat window. Exact RED:

```text
pnpm exec vitest run apps/desktop/test/provider-configuration-coordinator.test.ts -t "expired activation fence"
```

Exit 1; 1 failed, 24 skipped. Settings remained on the new removal snapshot
after Utility correctly rejected an expired activation fence. The fix routes
every failed removal through old-snapshot compensation, independent of whether
the heartbeat callback has observed expiry.

The credential save/resolve regression was constructed against the shared
protected-phase seam and its first isolated execution occurred after that seam
was present:

```text
pnpm exec vitest run apps/desktop/test/provider-credential-service.test.ts -t "restores an exact credential"
```

It passed 1 selected test (13 skipped). This is a TDD evidence deviation: the
earlier shared RED proved gate reopening and missing abort delivery, but a
credential-specific failing run was not captured before the compensation code.
The regression deterministically pauses deletion save, expires the Utility
lease, fails renewal, attempts concurrent credential tracking and resolution,
then proves the original secret is restored before admission and that exactly
one compensating write occurred.

### GREEN evidence

Focused concurrency, contract, runtime, coordinator, and credential matrix:

```text
pnpm exec vitest run apps/desktop/test/provider-removal-lease.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/utility-supervisor.test.ts packages/contracts/test/utility.test.ts
```

Exit 0; 8/8 files and 226/226 tests passed.

Exact Task 5 Step 4 matrix:

```text
pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts packages/persistence/test/provider-snapshot-store.test.ts packages/persistence/test/task-index.test.ts
```

Exit 0; 9/9 files and 181/181 tests passed.

Contracts, IPC, credential bridge, Utility host, preload, Renderer, task
persistence, lease, and supervisor:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts tests/contract/ipc.contract.test.ts apps/desktop/test/provider-credential-bridge.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx packages/persistence/test/task-store.test.ts apps/desktop/test/provider-removal-lease.test.ts apps/desktop/test/utility-supervisor.test.ts
```

Exit 0; 13/13 files and 468/468 tests passed.

Ordinary, Agent, and Batch:

```text
pnpm vitest run packages/application/test/task-coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility-batch-service.test.ts
```

Exit 0; 3/3 files and 23/23 tests passed.

`apps/desktop/test/provider-workflow-host.test.ts` first hit the expected
loopback sandbox `listen EPERM` in 2 cases; the permitted rerun passed 31/31.

```text
pnpm test:provider-core
```

Final permitted run exited 0; 35/35 files and 1023/1023 tests passed, with 372
loopback connections, 0 external connections, and 36 guard-ready processes.

```text
pnpm typecheck
git diff --check
```

Both final commands exited 0.

### Round-3 files and self-review

Production changes are confined to strict Utility contracts/runtime, the
Utility reservation barrier, Provider Utility client, Main supervisor, removal
lease helper, configuration coordinator, settings compensation, credential
compensation, and their desktop wiring. Tests cover strict schemas and payloads,
initial-renew failure, heartbeat scheduling failure, stale callbacks/tokens,
protected expiry, owner disposal, Utility generation crash, deferred bridge
registration, pre-commit abort, commit-in-flight compensation, activation-fence
rejection, atomic settings restore/reopen, credential delete/restore, concurrent
resolve, and absence of late background effects.

Lifecycle audit: no `Promise.race` or detached destructive promise remains.
Main waits for the operation and any in-flight heartbeat; compensation executes
under both the Utility gate and cross-generation Main fence. Success/error paths
release once; expired protected state is released only after compensation;
failed compensation stays fail-closed until owner disposal. Stale/expired IDs
cannot renew, protect, activate, or release another reservation. Supervisor
fencing covers direct, Agent, Batch, provider-test/workflow-refresh, and pending
credential bridge generation registration.

Boundary audit: the new commands carry only strict opaque `reservation_id` and,
for activation, strict opaque `prepared_id`; acknowledgments contain no task
IDs, paths, snapshots, reference inventories, credentials, or secrets. The
existing Boolean reference query boundary is unchanged. No legacy Renderer
upsert reachability, reference-project linkage, forbidden dependency/file, or
Python was introduced. Strict template authority, V1 compatibility, exact
profile/credential isolation, and default behavior remain unchanged.

Residual operational risk: a permanent persistence failure during
compensation intentionally leaves admission fenced and readiness unavailable;
it does not reopen the race or report success. Recovery then requires the owner
lifecycle/app restart and existing atomic-file recovery. No known correctness
concern remains for a completed compensation path.

## Fix round 4 — explicit recovery disposition and owner drain

Base: `233bb6b822dc4482fc992d81fa0d3e608b4185de`.

### Root cause and recovery protocol

The protected phase and activation correlation from round 3 were sound, but
the lease helper distinguished only heartbeat loss from an ordinary operation
failure. `releaseReservation` stayed true when fenced activation rejected
before the next heartbeat. Coordinator compensation then ran on the ordinary
failure path, and the helper's generic `finally` released both exclusion layers
even when settings restoration, Utility restoration, coherence validation, or
credential restoration failed. Recovery status was implicit and therefore
unsafe by default.

The second defect was earlier in the state machine: profile removal cleared
`readySnapshotId` before `prepareRemove`. A rejection with no candidate and no
side effect consequently returned with unchanged settings and Utility state but
false readiness.

The corrected helper requires every failure after destructive work starts to
settle to the explicit closed union `safe-to-release | unsafe-to-release`.
Missing, throwing, or unknown settlement remains fail-closed. Heartbeat and
operation failures share this seam; successful settlement releases exactly
once, and the helper cancels its timer and awaits its single in-flight renewal
before settling. Pre-operation renew/protect/scheduling failures remain safe to
release because destructive work never started.

Profile removal captures exact prior readiness and uses a sticky recovery state.
A pre-candidate failure releases only after settings ID, active Utility ID, and
the prior readiness value are all demonstrably unchanged. Once settings prepare
succeeds, every failure restores the old settings snapshot, prepares and
activates it in Utility, validates exact active coherence, and restores readiness
before reporting safe. Any failed compensation step permanently marks that
operation incoherent and keeps both fences. Readiness is now cleared only at the
prepared/fenced commit boundary immediately before persistence, never before
`prepareRemove`.

Credential removal captures the exact parsed original bundle. Once a deletion
save is attempted, any operation or heartbeat failure must durably save that
entire bundle before release, including the ambiguous case where the deletion
save rejects after starting. A restore failure stays incoherent and fenced; a
successful restore preserves unrelated records byte-for-byte through the same
serialized credential lane.

The owner lifecycle previously provided a separate reopening path:
`ProviderUtilityClient.dispose()` released the Main supervisor fence even though
an IPC provider write could still be running. Client disposal no longer releases
that fence. Desktop shutdown first deactivates/unregisters IPC admission, then
awaits the existing provider-write lane, then disposes the client and ultimately
shuts down the supervisor. Thus owner cleanup cannot reopen admission until the
old profile mutation and credential garbage-collection/compensation promise has
fully settled; a hung old write keeps shutdown fail-closed.

### Round-4 RED evidence

The first combined run, before production edits, was:

```text
pnpm exec vitest run apps/desktop/test/provider-removal-lease.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/ipc-handlers.test.ts
```

Exit 1; 4/5 files failed, with 11 failed and 147 passed tests. One failure was a
test-construction error in the real current-default fixture; that fixture was
corrected before any production edit. The valid failures caught these exact
mutations: ordinary operation failure bypassed settlement and released from
`finally`; an unsafe disposition still reopened the real Utility barrier;
client disposal released the Main fence; and IPC registration had no owner
drain.

After correcting only the fixture, the coordinator-specific RED was:

```text
pnpm exec vitest run apps/desktop/test/provider-configuration-coordinator.test.ts
```

Exit 1; 6 failed and 25 passed. Generic `prepareRemove` rejection and real
current-default rejection both lost prior readiness. Deterministic stale fenced
activation rejection followed by settings restore failure, Utility restore
prepare failure, Utility restore activation failure, or Utility restore
coherence mismatch released the reservation in all four cases.

Independent lifecycle review found that the first owner-drain implementation
placed synchronous `dispose()` and the awaited drain in one `try`. A disposal
cleanup exception could therefore skip the mandatory drain. The targeted RED
was:

```text
pnpm exec vitest run apps/desktop/test/ipc-handlers.test.ts -t "still drains the provider lane when synchronous IPC disposal cleanup throws"
```

Exit 1; 1 selected test failed and 90 were skipped because
`closeAndDrainProviderWrites` did not exist. The minimal wrapper closes
admission in `try` and awaits the normalized provider lane in `finally`, so a
cleanup error is propagated only after draining. The same command then exited
0 with 1 selected test passed and 90 skipped.

The credential regressions extend the round-3 save-in-flight case from one
record to a target plus an unrelated record. They use real encrypted bundle
saves, the real Utility reservation barrier, and the real credential bridge
client. The restoration-failure case makes write 3 the real deletion and write
4 the failed exact-bundle restoration, then proves reference tracking and bridge
resolution remain blocked with no request posted. These credential assertions
already passed the round-3 heartbeat-loss implementation; they are an explicit
coverage extension rather than a falsely claimed credential-specific RED. The
new shared operation-failure RED above is what required the round-4 settlement
seam.

### Round-4 GREEN evidence

The same five-file command passed after the minimal implementation:

```text
Test Files  5 passed (5)
Tests       159 passed (159)
```

The lease test proves an unsafe operation settlement invokes compensation once,
does not release, and leaves the real reservation barrier closed. The safe path
proves the in-flight renewal is awaited, settlement precedes one release, and no
timer callback produces a later effect. Profile tests exercise the real
settings-service default rejection and real Utility/Main admission fences;
failed compensation reports only the sanitized public error, keeps old and new
readiness false, and blocks both `task.start` and `task.resume`. Successful
credential compensation restores both exact records and releases; failed
restoration retains the fence. Owner tests close IPC admission, pause a real
serialized provider write, and prove both the direct drain and the
disposal-error wrapper cannot finish until that write settles.

Exact Task 5 Step 4 matrix:

```text
pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts packages/persistence/test/provider-snapshot-store.test.ts packages/persistence/test/task-index.test.ts
```

Exit 0; 9/9 files and 188/188 tests passed.

Round-3 focused concurrency matrix:

```text
pnpm exec vitest run apps/desktop/test/provider-removal-lease.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/utility-supervisor.test.ts packages/contracts/test/utility.test.ts
```

Exit 0; 8/8 files and 234/234 tests passed.

Contracts, IPC, credential bridge, Utility host, preload, Renderer, task
persistence, lease, and supervisor extended matrix:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts tests/contract/ipc.contract.test.ts apps/desktop/test/provider-credential-bridge.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx packages/persistence/test/task-store.test.ts apps/desktop/test/provider-removal-lease.test.ts apps/desktop/test/utility-supervisor.test.ts
```

Exit 0; 13/13 files and 471/471 tests passed.

Ordinary, Agent, and Batch:

```text
pnpm vitest run packages/application/test/task-coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility-batch-service.test.ts
```

Exit 0; 3/3 files and 23/23 tests passed.

Workflow host with loopback permission:

```text
pnpm vitest run apps/desktop/test/provider-workflow-host.test.ts
```

Exit 0; 1/1 file and 31/31 tests passed.

```text
pnpm test:provider-core
```

Exit 0 with loopback permission; 35/35 files and 1032/1032 tests passed, with
372 loopback connections, 0 external connections, and 36 guard-ready processes.

```text
pnpm typecheck
git diff --check
```

Both exited 0.

### Round-4 files, audits, and self-review

Production changes are confined to the removal lease helper, profile and
credential compensation coordinators, Provider Utility client ownership, IPC
provider-write draining, and desktop shutdown ordering. Tests are confined to
those exact behaviors. No schema, package export, Renderer API, persistence
format, provider template, or unrelated cleanup changed.

Recovery review: the disposition is explicit on every post-start failure and
unknown status cannot release. Recovery state is sticky, so a failed step cannot
be retried into a misleading coherent result. Old readiness is published only
after exact settings and Utility restoration. Both successful compensation and
the ordinary success path release exactly once. The helper awaits operation and
renewal completion; there is no detached promise that can write after owner
drain or fence reopening.

Lifecycle review: IPC disposal closes admission before its provider lane is
observed. The lane absorbs success and rejection only after each operation has
settled, so awaiting it covers profile writes and credential garbage collection.
Client disposal does not reopen the cross-generation fence; final supervisor
shutdown happens after the drain and clears only a quiescent owner. Utility child
crash/restart continues to retain the Main fence and defer credential bridge
transfer.

Boundary and scope audits found no added task IDs, paths, snapshots,
inventories, reference details, credentials, or secrets in the 38 added
cross-boundary lifecycle lines. The new outcome is process-local and no contract
payload changed. Repository searches found no legacy Renderer provider upsert,
reference-project name/path/dependency/file linkage, forbidden dependency, or
Python in the changed scope. Exact profile/credential isolation, trusted
template authority, strict schemas, narrow exports, and frozen default behavior
remain unchanged.

Residual operational behavior is intentional: if durable compensation cannot
prove coherence, provider task admission and credential resolution/registration
remain unavailable until the fully drained owner lifecycle is disposed and a
fresh process starts. No known round-4 correctness concern remains.

An independent read-only review, including a separate compensation subreview,
reported no Critical or Important findings after the close-and-drain correction
and assessed the round ready. Its only Minor finding was the obsolete focused
test count, corrected above.
