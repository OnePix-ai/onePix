# Task 5 report — dynamic Skill validation and activation

Status: **DONE / READY**

## Scope

Added a narrow replaceable Skill catalog, changed Agent context assembly to the
structural catalog port, and added the Utility-owned validation/activation
adapter. Utility now starts from reviewed packaged Skill definitions, hydrates
persisted local overlays, and keeps the same catalog object injected into the
long-lived `ContextAssembler`. No Renderer, IPC, Foundation, native, release,
or progress-ledger file was changed.

## Behavior and safety

- `DynamicSkillCatalog` exposes deterministic `list`/`resolve` and swaps one
  complete validated `SkillRegistry` synchronously. Invalid replacements leave
  the previous registry untouched.
- `ContextAssembler` resolves every selected Skill synchronously before its
  first digest `await`, so one context cannot mix two catalog generations.
- Utility returns only stable codes for invalid manifests, unknown Tools,
  unknown Pipelines, invalid retrieval scopes, and duplicate active identities.
  It validates packaged and local Skills with the same declarative
  schema/Tool/Pipeline/scope rules. The existing `episodic` Agent scope remains
  explicitly supported; artifact and arbitrary scopes remain rejected.
- Packaged definitions bind an explicit managed record ID to each manifest.
  `packaged_ref` therefore replaces the correct old manifest version without
  assuming managed IDs equal manifest IDs.
- Activation rebuilds a full candidate registry before replacing the live
  catalog. Persisted disabled overlays suppress the referenced packaged Skill;
  draft and invalid overlays remain inspectable without disabling the working
  packaged fallback; active overrides validate completely before replacement.
- The real management-service path retains invalid drafts, requires explicit
  human approval for Agent activation, restores packaged Skills without a stale
  disabled staging projection, and updates the long-lived planning catalog
  without reconstructing the assembler.
- Skill data remains declarative and receives no filesystem, Electron,
  Provider, process-execution, or Renderer authority.

## TDD evidence

- The required `pnpm vitest` command was attempted first after writing the
  initial tests. Workspace supply-chain verification tried to reach
  `registry.npmjs.org` and was blocked by offline DNS (`ENOTFOUND`).
- Initial absolute-Vitest RED: 3 files, 14 failed / 13 passed; every new path
  failed because `DynamicSkillCatalog` and the Utility adapter were absent.
- Focused GREEN after the minimal implementation: 27/27.
- Persisted disabled hydration and duplicate-active validation each received a
  separate 1/1 failing regression before their fixes.
- Independent-review findings received deterministic regressions before code:
  catalog-generation mixing, packaged semantic validation/`episodic`,
  cross-version `packaged_ref`, and real disable/restore produced 6/6 RED then
  6/6 GREEN.
- The explicit managed-ID/manifest-ID refinement produced 2/2 RED then GREEN.
  Real valid-draft and invalid-draft packaged edits produced 2/2 RED then GREEN
  before activation ordering was corrected.

## Verification

- Task 5 focused suite: 4 files, 74/74 passed.
- Task 4/5 adjacent Library Management, Memory, Retrieval, Renderer,
  persistence, and Skill suite: 15 files, 178/178 passed with one worker. An
  earlier parallel run hit the existing 5-second timeout in one persistence
  test; the same test passed 1/1 in isolation before the stable wide rerun.
- Full workspace TypeScript via the existing absolute compiler: exit 0.
- `git diff --check`: exit 0.
- A broader `packages/agent-planning/test` run passed 131 assertions and had one
  environment-only failure: the existing M9 offline evidence evaluator refuses
  any dirty git candidate (`M9 evidence requires a clean git candidate`).

## Review

Independent specification review: **READY**.

Independent quality/security review: **READY** after all proven Important
findings received RED/GREEN fixes: packaged restore staging, cross-version
replacement, single-generation context assembly, packaged semantic validation,
managed-ID mapping, and draft/invalid fallback preservation. No Critical or
Important finding remains in the Task 5 boundary.

This report is intentionally not part of the product implementation scope. The
controller-owned `progress.md` was not modified.
