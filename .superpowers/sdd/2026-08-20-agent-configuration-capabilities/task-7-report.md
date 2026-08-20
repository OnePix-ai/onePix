# Task 7 — capability catalog, executable Skills, release verification

## Status

Implementation is complete and awaiting independent review. The authoritative task
baseline is `22b125f9`; the immediate reviewed Task 6 base was `b325ed7c`.
The Task 7 implementation commits are `836bfdd3` and `c12844fd`.

## Delivered

- The Agent CLI exposes the exact sorted 15-command catalogue and the exact eight
  executable Skills: action, asset, batch, configuration, digital, image, library,
  and script.
- `SkillManifestV1.execution` and the ingress schema now require a strict policy.
  The reviewed library-management policy uses only its declared command set,
  completion artifact, worker role, turn bound, and retry bound.
- The Skill compiler validates every reviewed execution policy field independently;
  `allowed_commands` is never inferred from `allowed_tools`.
- SkillWorkbench preserves an existing execution policy, exposes an explicit JSON
  field for it on new drafts, validates it on save, and preserves it during conflict
  reload. It does not synthesize authority.
- README and planning documentation describe the real capability boundary, and the
  release CycloneDX SBOM was regenerated (265 components).
- All four workflow compiler/import package scripts now use Node 25's
  `--experimental-transform-types` flag. Check modes pass; write modes were not
  run. Their no-argument invocations reached the usage guard without writing.

## Test-first evidence

Initial focused RED:

```text
CI=1 pnpm exec vitest run packages/agent-execution/test/cli.test.ts packages/skills/test/skill-registry.test.ts tests/contract/agent-creation-skills.contract.test.ts
5 failed / 49 total
```

That captured the absent exact catalogue and missing required execution policy.
SkillWorkbench new-create RED was `1 failed / 11` because the explicit execution
policy field was absent. Required AgentRun context fixture RED was 14 schema
failures; renderer/library Skill fixture RED was 4 schema failures. The minimal
strict test fixtures are now green.

Fresh focused GREEN:

```text
CI=1 pnpm exec vitest run packages/agent-execution/test packages/agent-contracts/test/configuration-plan.test.ts packages/agent-runtime/test/configuration-planning-adapter.test.ts packages/skills/test packages/tools/test/configuration-tools.test.ts packages/tools/test/library-tools.test.ts packages/application/test/configuration-services.test.ts packages/library-management/test/service.test.ts packages/library-management/test/records.test.ts packages/contracts/test/library.test.ts apps/desktop/test/utility/agent-configuration-capabilities.test.ts apps/desktop/test/utility/configuration-agent.test.ts apps/desktop/test/utility/library-service.test.ts apps/desktop/test/utility/agent-sedimentation.test.ts apps/desktop/test/utility/agent-sedimentation-store.test.ts apps/desktop/test/utility/agent-run-store.test.ts apps/desktop/test/utility/agent-run-store-io.test.ts apps/desktop/test/main/configuration-utility-client.test.ts apps/desktop/test/renderer/skill-workbench.test.tsx tests/contract/agent-creation-skills.contract.test.ts
30 files passed; 322 tests passed
CI=1 pnpm typecheck
pass
CI=1 pnpm agent-skills:check
AGENT_SKILLS_CHECK_PASS manifests=8
CI=1 pnpm supply-chain:update -- --accept-reviewed-output
SUPPLY_CHAIN_UPDATE_PASS components=265
CI=1 pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=265
CI=1 pnpm templates:check
31 production template bundles verified (186 logical files, 47 unique blobs)
CI=1 pnpm workflow:compile:check
29 workflow catalog entries verified
CI=1 pnpm workflow:import:check
29 reviewed workflow sources verified
```

Both workflow checks emit Node's expected experimental-transform warning.
`git diff --check b325ed7c` passed.

## Implementation changed-file inventory

This is the complete `b325ed7c..c12844fd` implementation inventory (the later
report-only commit is intentionally excluded):

- `.superpowers/sdd/2026-08-20-agent-configuration-capabilities/progress.md`
- `README.md`
- `apps/desktop/src/renderer/src/features/libraries/SkillWorkbench.tsx`
- `apps/desktop/src/renderer/src/localization/catalogs.ts`
- `apps/desktop/test/renderer/skill-workbench.test.tsx`
- `apps/desktop/test/utility/agent-run-store-io.test.ts`
- `apps/desktop/test/utility/agent-run-store.test.ts`
- `apps/desktop/test/utility/library-service.test.ts`
- `docs/agent-planning.md`
- `docs/superpowers/plans/2026-08-20-agent-configuration-capabilities.md`
- `package.json`
- `packages/agent-execution/src/cli.ts`
- `packages/agent-execution/test/cli.test.ts`
- `packages/contracts/test/library.test.ts`
- `packages/library-management/test/records.test.ts`
- `packages/library-management/test/service.test.ts`
- `packages/skills/src/manifest.ts`
- `packages/skills/src/registry.ts`
- `packages/skills/test/dynamic-catalog.test.ts`
- `packages/skills/test/skill-registry.test.ts`
- `resources/skills/library-management.v1.json`
- `resources/third-party/release/third-party.cdx.json`
- `scripts/compile-agent-skills.mjs`
- `tests/contract/agent-creation-skills.contract.test.ts`
- `tests/e2e/configuration-libraries.electron.spec.ts`

## Full-suite result and isolation

`CI=1 pnpm test` completed with exit 1: **252 failed, 8036 passed, 22 skipped,
8310 total**. It is not green. This was after the first 16 required-schema fixture
repairs; the final two renderer-library fixture repairs passed in isolation. A
subsequent JSON full-suite attempt was terminated by the four-minute watchdog before
the reporter emitted output (exit 130), so it is not represented as a pass.

The earlier 269-failure run is fully reconciled: 250 persistent failures below,
plus 14 AgentRun `learning_context` fixtures, two library-management Skill fixtures,
two renderer-library Skill fixtures, and one loopback update-fixture timing
variation. All 18 required-schema fixture failures are fixed. The variation belongs
to the same denied-loopback environment group (the later complete run skipped the
fixture after its server could not bind).

| Root cause | Count | Representative files | Isolated evidence |
| --- | ---: | --- | --- |
| Sandbox denies loopback server binding (`listen EPERM`) | 149 | `packages/provider-adapters/test/http-transport.test.ts` (69), `packages/testing/test/provider-fixture.test.ts` (34), `tests/contract/provider-http.contract.test.ts` (25), `packages/provider-adapters/test/comfyui-workflow.test.ts` (12), `tests/contract/provider-core-gate-runner.test.ts` (4), plus five small provider/media suites (5) | Combined provider-fixture/HTTP rerun reproduced `listen EPERM: operation not permitted 127.0.0.1`; complete run records the same signature. |
| Missing native package prerequisite | 69 | `tests/contract/package-config.test.ts` | Isolated `CI=1 pnpm exec vitest run tests/contract/package-config.test.ts`: 69 failures, all `ENOENT .cache/native-fs-guard/darwin-x64`. |
| Frozen legacy pipeline inputs no longer match current schemas | 8 | action-transfer, asset, digital-human, image-to-video characterization contracts | Five-contract rerun: 9 failures total; its eight characterization failures are invalid frozen inputs. Action Transfer independently fails the same way on baseline `b325ed7c` (2/6). |
| Cross-process watchdog/contention | 7 | `packages/persistence/test/atomic-json-create-only.test.ts` (3), `project-output-intent-store.test.ts` (3), `task-workspace-store.test.ts` (1) | Complete full run: child `worker message timeout` / no prepared messages after 10–15s watchdogs. |
| Node 25 strip-only TypeScript child invocation | 5 | `packages/agent-planning/test/fixture-runtime.test.ts` (1), four release trusted-evidence CLI cases | Complete run: `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` at the Task 3 parameter property. Task 7 repairs the governed workflow entrypoints only; these unrelated child commands remain out of scope. |
| Release lifecycle fixture mismatch | 5 | `tests/contract/release-hardening-trusted-evidence.test.ts` | Complete run: `TypeError: Lifecycle report phases are invalid`. |
| Repository process-artifact policy | 1 | `tests/contract/repository-self-contained.test.ts` | Complete run finds pre-existing `.superpowers` process artifacts. |
| Static policy/repository-layout drift | 6 | `tests/contract/standard-pipeline-audit.test.ts`, `provider-core-toolchain-policy.test.ts`, `electron-color-profile.contract.test.ts` (2), `agent-runtime/test/boundary.test.ts`, action-transfer production scan | Isolated five-contract rerun confirms the scan failure is missing repository `release/`; complete run records the remaining static expectation drift. |
| **Persistent total** | **250** |  |  |

No valid Skill fixture remains without `execution`; no product Task 6 runtime code
was changed. The specialized Action Transfer failure was proven on `b325ed7c` with:

```text
CI=1 pnpm exec vitest run tests/contract/action-transfer-pipeline-characterization.test.ts
2 failed / 6 on detached b325ed7c
```

## Ledger

Task 6 is marked complete with implementation/report head `0f9b1071` and review
approval `b325ed7`. Task 7 remains unchecked pending independent review and no final
Task 7 head is recorded there.

## Review-fix evidence

Review findings corrected the report's reproducibility and the plan's verification
state. The focused command above is now literal, the SBOM update was rerun without
changing its canonical output, and the complete implementation inventory is listed
above. The plan leaves the full-verification and green-only-commit steps unchecked;
Task 7 remains pending in the ledger because the full suite is not green.

Post-fix verification:

```text
CI=1 pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=265
git diff --check b325ed7c..HEAD
pass
```
