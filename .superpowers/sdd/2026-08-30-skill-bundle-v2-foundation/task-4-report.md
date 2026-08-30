# Task 4 report — Persist and validate V2 bundles in Library Management

## Implementation

- Replaced the canonical managed Skill payload with `definition`, discriminating
  between legacy V1 manifests and compiled V2 bundles.
- Projected persisted legacy `{ manifest }` Skill records only at persistence
  ingress; repository writes continue to serialize the canonical `definition`
  shape.
- Bound approval digests for V2 current Skills to the full compiled bundle and
  kept existing V1/non-Skill CAS approvals conflict-based when their revision
  becomes stale. Audit digests continue to hash full records, including bundles.
- Updated Skill validation/activation to verify a persisted V2 bundle's file and
  bundle digests before registering its exact runtime bytes.
- Updated desktop/renderer, contracts, sedimentation, and test call sites for
  the canonical shape. Renderer and Agent-created draft boundaries still accept
  V1 manifest input, but project it immediately to `definition.manifest-v1`.

## RED / GREEN

- Takeover baseline: the inherited focused library/persistence run had three
  service failures. Its approval digest included every current record, causing
  stale V1/non-Skill approvals to fail with `approval_error` instead of the
  established `conflict`; the V2 tamper fixture also invalidated file-size
  validation before the approval check.
- RED: after migrating desktop library fixtures to the versioned record shape,
  `apps/desktop/test/utility/library-service.test.ts` failed 14 assertions.
  V1 records were read as `record.manifest`, producing `invalid_manifest` and
  preventing activation. This demonstrated every direct legacy access that the
  V2 boundary needed to replace.
- GREEN: the desktop library suite passes after V1 projection and verified V2
  activation were implemented. The added V2 regression proves the runtime
  resolves the persisted bundle digest and files as `v2-bundle`.

## Verification

- `./node_modules/.bin/vitest run packages/library-management/test/records.test.ts packages/library-management/test/service.test.ts packages/persistence/test/library-record-store.test.ts` — 48 passed.
- `./node_modules/.bin/vitest run packages/contracts/test/library.test.ts packages/library-management/test packages/persistence/test/library-record-store.test.ts apps/desktop/test/utility/library-service.test.ts apps/desktop/test/utility/agent-sedimentation.test.ts apps/desktop/test/renderer/skill-workbench.test.tsx` — 101 passed.
- `./node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false` — passed.
- `pnpm verify:task` omitted as explicitly required for this ordinary task.
- The requested `pnpm vitest ...` command could not run because pnpm attempted a
  non-interactive modules-directory purge; the workspace-local Vitest binary
  ran the same specified suites without mutating dependencies.

## Files

- Library/persistence: `packages/library-management/src/{records,ports,service,index}.ts`, their tests, and `packages/persistence/src/library-record-store.ts` with its test.
- Direct canonical-shape consumers: desktop library service/runtime/UI,
  Agent publication paths, renderer contracts, and their relevant tests.

## Self-review and takeover notes

- Preserved approval, origin, and V1 behavior: only a current `bundle-v2` is
  added to the approval fingerprint. V1 and non-Skill approvals still use their
  existing revision conflict path.
- Confirmed the V2 runtime path recomputes file and bundle digests using the
  same SHA-256 implementation before calling `SkillRegistry`; an unverified or
  tampered persisted bundle is rejected.
- Confirmed legacy persistence projection removes the legacy top-level
  `manifest`, so storage reads do not emit two canonical record shapes.
- The prior implementer's uncommitted work supplied the initial record and
  persistence changes. It was retained where correct, repaired where it broke
  stale-approval semantics, and extended through all type-checked direct
  consumers.
