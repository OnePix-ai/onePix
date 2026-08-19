# Task 3 report — revision-aware library management service

Status: **DONE / READY**

## Scope

Added the pure `LibraryManagementService` and narrow public exports in
`@onepix/library-management`. The service owns one serialization queue and
coordinates revision-aware local records, packaged projections, Agent approval,
Skill validation/activation, materialization, compensation, and immutable
sanitized audit events. No Renderer, Foundation, native, release, or progress
ledger file was changed.

## Policy and ordering

- Human commands create, update, delete, disable, restore, and activate at exact
  revisions. Agent create/draft updates apply directly; Agent delete, disable,
  restore, activate, active-record replacement, and all active-Skill upsert
  attempts cannot bypass the human approval boundary.
- Pending approval digests bind the full canonical command, generated approval
  identity, and observed revision. Approval reloads and verifies identity,
  digest, revision, and expiry. Denial consumes the pending candidate and emits
  a digest-preserving human audit event. Conflicts preserve the candidate.
- Packaged catalog entries remain immutable. List/get merge local projections;
  edit and disable write only local records with `packaged_ref`; restore removes
  only the local projection. Materialization receives the logical packaged
  previous record on a first override.
- Every mutation captures logical/local/packaged state once, binds repository
  CAS to that captured state, and never materializes after a failed CAS.
- Successful effects follow commit, then materialize, then audit. Delete and
  restore stage a monotonic disabled revision before the effect, so a failed
  effect leaves a safe revision and invalidates older approvals. Active records
  that fail materialization are compensated to disabled revisions before a
  generic `LibraryServiceError("storage_error")` is returned.
- Skill restore builds the prospective post-restore active set, preventing the
  temporary disabled local projection from hiding an active packaged Skill.
- Audit events are schema-snapshotted immutable projections containing only
  identifiers, actor/action/result, timestamps, and digests. History results are
  revalidated and frozen.

## TDD evidence

- Initial RED: absolute Vitest ran 17 tests; all failed with
  `LibraryManagementService is not a constructor` before production code was
  added.
- First GREEN: 17/17 focused tests passed.
- Independent review findings each received a failing regression before the
  fix: caller approval-ID injection; delete/restore revision reset; Agent active
  Skill upsert bypass; stale two-read CAS; wrong packaged materialization
  previous value; and packaged Skill restore activation shadowing.
- Final focused suite: 23/23 passed.

## Verification

- `node /Users/wangyl/Code/onePix/node_modules/vitest/vitest.mjs run packages/library-management/test packages/persistence/test/library-record-store.test.ts packages/persistence/test/library-audit-store.test.ts` — 45/45 passed.
- `node /Users/wangyl/Code/onePix/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` — exit 0.
- `git diff --check` — exit 0.
- Static Task 3 production scan found no Electron, React, Provider, filesystem,
  process-execution, credential, or secret imports/strings.
- Scope check found only the three Task 3 implementation paths before staging;
  this ignored report remains uncommitted by design.

The requested `pnpm vitest` entry was attempted first, but the workspace's pnpm
dependency reconstruction tried to reach `registry.npmjs.org` and was blocked by
offline DNS (`ENOTFOUND`). The existing absolute Vitest and TypeScript entries
were therefore used, matching the Task 2 environment workaround.

## Review

Independent specification review: **READY**.

Independent security/quality review: **READY** after the six Critical/Important
policy, revision, and projection findings listed above were fixed with focused
RED/GREEN regressions. No Critical or Important findings remain inside the
approved Task 3 boundary.

## Composition preconditions

The approved architecture has one Utility-owned `LibraryManagementService`
instance and one service-level serialization queue. Injected approval,
materialization, Skill, digest, clock, ID, record, and audit adapters are
non-reentrant: they must not call back into and await the same service mutation.
Task 7 Utility wiring tests must prove the singleton service composition. These
preconditions preserve the frozen Task 1/2 ports and are part of the reviewed
Task 3 operating boundary.
