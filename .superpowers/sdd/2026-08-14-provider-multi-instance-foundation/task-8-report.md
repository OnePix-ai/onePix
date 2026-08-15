# Task 8 Report: Exact provider selections for Standard and Batch tasks

## Summary

- Advanced the current Standard creation contract to strict `StandardInputV2`.
  Text, direct/workflow Speech, and provider-backed visual generation now carry
  exact `profile_id`, `provider_id`, and `model_id`; workflow selections also
  require their exact `workflow_id`.
- Advanced application and desktop Batch creation to strict V2. The Batch
  configuration owns the exact Text, Speech, and visual selections once, and
  each deeply frozen child receives caller-isolated byte-for-byte copies.
- Bound Standard Text, direct Speech, workflow Speech, image, and video runtime
  resolution to the task's retained lease and exact profile identity. Newly
  submitted V2 work does not consult retained defaults or legacy resolution.
- Pinned one retained Registry generation before a Batch starts. Every serial
  child retains that generation even if active provider settings change between
  child runs; deterministic local-fixture execution uses an explicit no-op pin.
- Added a strict package-local V1 artifact parser plus retained-snapshot
  recovery. Recovery returns a deeply frozen in-memory V2 view, rejects zero or
  ambiguous matches, and leaves the caller-owned V1 input unchanged. Runner
  checkpoint projection also prevents recovered V2 identities from being
  written back into the V1 source input on stage or external-reference saves.
- Text selection is an exact direct capability identity and strictly rejects
  `workflow_id` at both Application Standard/Batch and Desktop Batch boundaries.
- Kept the specialized V1 Speech application contracts owned by Task 9 isolated
  behind package-local legacy schemas. No permissive current `V1 | V2`
  Standard or Batch creation union is exported. The explicitly approved
  specialized runtime propagation debt is captured below for Task 9's first
  RED-to-GREEN checkpoint.

## TDD evidence

### V2 contracts and runtime RED

The focused Task 8 command was run after adding the V2 assertions and before
production changes:

```text
pnpm vitest run packages/application/test/standard-contracts.test.ts packages/application/test/batch-create.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-batch-service.test.ts
```

Result: exit 1; 5 intended Task 8 failures and 66 existing passing tests. The
current Standard and Batch schemas rejected V2, exact Text/Speech/visual values
did not propagate, and a throw-on-access retained-default fixture proved that
the old Standard runtime still read defaults.

After the current V2 schema and exact runtime propagation were implemented, the
five selected new V2 behaviors passed 5/5. A fresh full focused run passes 4/4
files and 72/72 tests.

### V1 retained-snapshot recovery RED

The application recovery tests were written before the compatibility seam.
They first failed because no recovery module existed. Once the strict parser and
resolver were present, the direct-video characterization exposed an image-only
legacy visual search:

```text
pnpm vitest run packages/application/test/standard-contracts.test.ts -t "recovers a frozen in-memory V2" --reporter=verbose
```

Result before the correction: exit 1; 1 intended failure with
`UNRESOLVED_LEGACY_SELECTION`. The resolver was corrected to evaluate retained
image and video capabilities without choosing by order; the selected recovery
test then passed with 19 non-selected tests skipped.

The pipeline recovery test was also added before its definition seam. It failed
because the trace-bound context parser rejected a frozen V1 checkpoint. The
minimum synchronous retained-snapshot callback was then introduced. The
recovered clone passes the V2 context schema while the supplied V1 checkpoint
object remains byte-for-byte unchanged.

### Review-driven compatibility and isolation RED/GREEN

- The complete Standard gate exposed three stale Task 8 boundary fixtures.
  `standard-pipeline-boundaries`, `standard-context`, and
  `standard-planning-stages` were migrated without weakening their negative
  cases. Their joint focused run passes 123/123 tests before the later added
  static/provider-consistency assertion; the current expanded affected run is
  captured below.
- Prompt-only legacy visual recovery initially failed one focused test with
  `UNRESOLVED_LEGACY_SELECTION`. Recovery now uses the checkpoint's resolved
  `template.media_workflow` plus retained `workflow_catalog` for one exact
  profile; it never substitutes an image/video default. Static V1 tasks recover
  explicit `{ mode: "none" }` and consume no provider. The expanded Task 8 and
  Standard run passed 9 files and 230 tests at that checkpoint.
- Batch snapshot stability first failed 2 focused tests in 2 files: the service
  never invoked a snapshot pin and `UtilityPipelineExecutionAdapter` had no
  pinning API. Batch now retains once before the first child and releases in a
  `finally`; child starts use `retainedLease.retain()` instead of
  `retainCurrent()`. The two tests pass, including an active-settings switch.
  A separate deterministic-fixture RED then proved the no-provider composition
  must use an idempotent no-op pin; it passes while duplicate/active IDs still
  fail closed.
- A real Runner resume RED showed each saved checkpoint input changing from V1
  local/no-profile form to V2 direct/exact identities. Definition-owned
  checkpoint projection now preserves the loaded V1 input JSON on every normal
  stage and external-reference publication while services execute the recovered
  V2 view. Repeated V1 resume, new V2 resume, source isolation, and projection
  failure are covered by 4 focused passing tests in 2 files.
- Text `workflow_id` was accepted and ignored. The Application Standard/Batch
  and Desktop Batch RED produced 4 failures in 3 files; strict direct Text
  schemas made all 4 pass without changing workflow Speech or visual selection.

### Systematic debugging evidence

- The migrated Standard Utility suite initially passed 21/22 tests. Exact
  missing-Speech registration produced the Registry's safe `CONFIG_MISSING`
  record, but the asset boundary wrapped it as a generic provider failure. The
  boundary now preserves only that stable safe code; the suite passed 22/22.
- The first affected run had 7 failures among 82 tests, all from V1 current
  Standard fixtures in pipeline tests. Migrating only current fixtures to V2
  made the affected set pass 82/82 without widening the production parser.
- Provider-core initially reported 168 failures among 812 tests: 116 were the
  sandbox's loopback-listen denial and the remainder were current Standard/Batch
  fixtures. After migrating the Task 8 fixtures, two narrowed groups still had
  37 failures: post-production retained a `local` Speech mode and one IPC
  fixture retained a V1 Standard request. Correcting those exact fixtures made
  the narrowed post-production/IPC run pass 145/145.

## Compatibility behavior

- `legacyStandardInputSchema` is a package-local, strict schema-version-1
  artifact parser and is not re-exported from the Standard or application entry
  points.
- `recoverStandardInputV1` accepts the frozen artifact plus the task's retained
  snapshot. Missing Text and local-Speech identities are recovered by stripping
  the retained exact default to its legacy tuple and resolving that tuple back
  through `resolveLegacyCapabilitySelection`; this preserves the unique exact
  retained profile and rejects zero or multiple matches.
- Legacy workflow Speech resolves its stored provider/model/workflow tuple
  uniquely. Explicit legacy visuals resolve workflow directly or fail closed
  across retained image/video capability matches. Prompt-only dynamic visuals
  resolve the checkpoint's exact template workflow through the retained
  workflow catalog; zero or multiple profile matches fail closed. Static visual
  tasks recover an explicit no-provider mode and never read a visual default.
- The returned V2 view is deeply frozen. The artifact supplied by the caller is
  neither mutated nor frozen. New V2 inputs already satisfy the context schema,
  so the recovery callback is never invoked for them.
- On resume, the Runner keeps the loaded context as a checkpoint projection
  source. Standard projects the original V1 `context.input` into every derived
  checkpoint save, including mid-stage external task references. Runtime state
  remains V2; new V2 checkpoints remain V2; invalid projection fails closed.
- Recovery is available only on a trace-bound Standard definition created with
  a retained provider snapshot. The pipeline context contract remains strict
  and synchronous; no asynchronous value, permissive union, lease object, or
  current-default fallback was added to its schema.

## Files and propagation

- Application contracts and recovery: `packages/application/src/speech.ts`,
  Standard/Batch contracts, defaults, creation, exports, and the two private
  Standard compatibility modules.
- Task 9 compatibility isolation: package-local legacy Speech use in
  asset-based/digital-human application contracts and their existing pipeline
  request type. These changes keep the existing V1 artifact types compile-time
  isolated and do not add exact specialized-task provider wiring.
- Pipeline propagation: exact Standard descriptors, context definition seam,
  content requests, asset resolution, and current Standard fixtures.
- Desktop runtime: exact retained-lease Text/Speech/visual registrations and
  resolution, strict Batch V2 execution, one-generation Batch child pinning,
  and affected current contract/runtime fixtures.
- Tests cover strict V2 schemas, same-provider/model profile isolation,
  throw-on-default-access behavior, exact Batch copies, V1 unique/zero/ambiguous
  recovery, direct-video recovery, caller isolation, and checkpoint retention.

## Verification

Focused Task 8 command:

```text
pnpm vitest run packages/application/test/standard-contracts.test.ts packages/application/test/batch-create.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-batch-service.test.ts --reporter=dot
```

Result at the original focused checkpoint: exit 0; 4/4 files and 72/72 tests
passed. Those files are also included in the fresh expanded affected run below.

Affected Task 8 command:

```text
pnpm vitest run packages/application/test/standard-contracts.test.ts packages/application/test/batch-create.test.ts packages/pipelines/test/standard-definition.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-batch-service.test.ts tests/contract/standard-pipeline-golden.contract.test.ts --reporter=dot
```

Result at the original affected checkpoint: exit 0; 6/6 files and 106/106 tests
passed.

Fresh expanded affected verification after all scoped review fixes:

```text
pnpm vitest run packages/application/test/standard-contracts.test.ts packages/application/test/batch-create.test.ts packages/pipelines/test/standard-definition.test.ts packages/pipelines/test/pipeline-recovery.test.ts packages/pipelines/test/standard-context.test.ts packages/pipelines/test/standard-planning-stages.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-batch-service.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/provider-profile-references.test.ts tests/contract/standard-pipeline-golden.contract.test.ts tests/contract/standard-pipeline-boundaries.contract.test.ts tests/contract/batch-creation-contracts.contract.test.ts --reporter=dot
```

Result: exit 0; 13/13 files and 396/396 tests passed.

The complete Standard quality entrypoint now reports only approved atomic or
machine-inventory debt: the unchanged Task 10 Renderer caller suite has 16
failures and the local FFmpeg inventory is unavailable. The other 25 files and
860 tests pass, with 22 media tests skipped, 0 external connections, and 32
network-denial guard-ready processes. There are no unapproved Task 8 failures.

Additional narrowed regression evidence:

- Standard adversarial services: 45/45 passed.
- Standard asset production: 46/46 passed.
- Standard post-production plus desktop IPC: 145/145 passed.
- Standard golden compatibility contract: included in the affected 106/106
  result; repository-owned frozen legacy inputs remain read-only.

The controller-approved adjacent specialized compatibility characterization is
intentionally RED for the Tasks 8-10 atomic checkpoint:

```text
pnpm vitest run apps/desktop/test/asset-based-services.test.ts apps/desktop/test/digital-human-services.test.ts apps/desktop/test/digital-human-fixture-services.test.ts packages/pipelines/test/asset-based-production.test.ts packages/pipelines/test/digital-human-definition.test.ts --reporter=dot
```

Result: exit 1; 2 failed files with 4 failed tests, while the other 3 files and
13 tests passed. Two Digital Human workflow cases discard the exact
`profile_id` already returned by retained-snapshot legacy resolution before
calling the strict Standard descriptor parser. Two repository fixture cases
still construct a pre-exact Text default and provider snapshot. These are
enumerated Task 9 production/fixture propagation REDs, not a permissive Task 8
compatibility path; Task 8 intentionally does not modify those files.

Provider core, with test-only loopback permission:

```text
pnpm test:provider-core
```

Result: exit 0; 35/35 files and 1058/1058 tests passed, with 372 loopback
connections, 0 external connections, and 36 guard-ready processes.

## Atomic Tasks 8-10 typecheck debt

A fresh root `pnpm typecheck` reports exactly 8 diagnostics in 6 files. Task 8
local production and tests have zero diagnostics (`TASK8_LOCAL=0`). The bounded
debt is restricted to the five new-submission production callers owned by Tasks
9-10 and their direct Agent fixture:

| Diagnostics | File | Atomic owner |
| ---: | --- | --- |
| 1 | `apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx` | Task 10 |
| 1 | `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx` | Task 10 |
| 1 | `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx` | Task 10 |
| 1 | `apps/desktop/src/renderer/src/features/tasks/batch-create-request.ts` | Task 10 |
| 1 | `apps/desktop/src/utility/agent/execution-start-port.ts` | Task 9 |
| 3 | `apps/desktop/test/utility/agent-service.test.ts` | Task 9 direct fixture |

The five production files and direct fixture are intentionally unchanged by
Task 8. No V1 current-contract re-export, default/first-match selection,
disabled submission, or permissive cast was introduced to hide this debt.
Tasks 9-10 must close all eight diagnostics before the atomic checkpoint is
complete.

The same atomic checkpoint has one bounded Task 9 runtime group: 4 failures in
2 test files from the specialized compatibility command above. Its affected,
unchanged ownership is:

- `apps/desktop/src/utility/digital-human/services.ts`: workflow descriptor
  reconstruction drops the exact profile already recovered from the retained
  snapshot.
- `apps/desktop/src/utility/digital-human/fixture-services.ts` and its direct
  `apps/desktop/test/digital-human-fixture-services.test.ts` fixture: the
  synthetic retained lease still has a pre-exact Text default and no profile
  inventory for legacy visual recovery.
- `apps/desktop/test/digital-human-services.test.ts`: the two production-path
  characterizations expose the descriptor propagation gap.

Task 9 must take this exact command as an initial RED and make all 5 files and
17 tests green. The group is approved atomic debt; it does not authorize a
legacy selection union in current Standard descriptors, default fallback, or
Task 8 edits to the specialized production/fixture files.

## Static and boundary audits

- `git diff --check` exits 0.
- `pnpm quality:self-contained` exits 0. It reports only the three established
  Task 5-7 process artifacts already present before this task.
- The changed-file scan contains no Python source and no dependency or workspace
  manifest change. No prohibited external project name, path, dependency, file,
  description, or runtime link was introduced.
- The current Standard/Batch/application/desktop Batch exports contain no V1
  creation schema/type. The only public V1-named Standard symbol is the explicit
  retained-artifact recovery function; its strict parser remains package-local.
- Static search over Task 8 Standard/Batch production paths finds no
  `lease.defaults` or capability-default Text/Speech/visual read.
- No changed Python file, workspace/dependency manifest, prohibited external
  project name/path/description, or runtime linkage is present.

## Review and remaining concerns

Independent read-only review examined the complete Task 8 diff from `5735f6b`
after every review-driven fix and reported **0 Critical / 0 Important**. The
reviewer separately reconfirmed the approved eight Tasks 9-10 type diagnostics,
four Task 9 runtime failures, Task 10 Renderer failures, and machine-local
FFmpeg inventory failure did not expand into Task 8 production or test debt.
