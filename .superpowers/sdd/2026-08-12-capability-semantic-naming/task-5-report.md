# Task 5 report: workflow-provider gates

## Status

DONE

## Commit

- `665b111f`: `refactor: name workflow provider gates semantically`

## Delivered

- Renamed the workflow-provider coverage config, quality directory, audit
  entrypoints, gate runners, and contract suites to `workflow-providers`.
- Replaced exported `M5B_*` values with `WORKFLOW_PROVIDERS_*` without changing
  their protocol values.
- Renamed callable APIs with semantic camelCase/PascalCase names such as
  `runWorkflowProvidersGate`, `parseWorkflowProvidersGateRecord`, and
  `assertNoWorkflowProviderPackageMaterial`; no compatibility aliases or
  wrappers remain.
- Updated package commands, downstream M5C-M5E aggregate imports, package
  verification, affected contracts, and the current README.
- Preserved historical plans, specifications, and migration audits unchanged.
- Added the peer-standard 20-second coverage-only test timeout after the real
  V8 coverage gate showed the esbuild package contract consistently taking
  about 5.45 seconds against Vitest's 5-second default. M5C, M5D, M5E, and
  provider-core coverage configs already use the same 20-second budget.

## TDD and verification evidence

- RED: `pnpm vitest run tests/contract/m5b-package.contract.test.ts tests/contract/m5b-audit.test.ts tests/contract/package-config.test.ts`
  failed in all three suites because the new semantic modules did not yet
  exist.
- GREEN: `pnpm vitest run tests/contract/workflow-providers-*.test.ts` passed
  3 files and 171 tests.
- Affected downstream contracts passed, including package configuration,
  M5C/M5D production boundaries, M5E repeat composition, provider-core audit,
  and provider-core bootstrap.
- `pnpm test:workflow-providers` passed on the clean commit:
  - focused gate: 21 files, 726 tests;
  - coverage gate: 47 files, 1,386 tests;
  - coverage: 90.1% lines and 81.67% branches;
  - repeat: 20 exact attempts;
  - Electron settings flow: 1 test passed.
- `pnpm test:workflow-providers:coverage` passed 47 files and 1,386 tests with
  90.1% line and 81.67% branch coverage.
- Final semantic scan passed: expected new paths exist, old active paths are
  absent, active code/docs contain no `M5B`/`m5b` references, no
  `WORKFLOW_PROVIDERS_*` callable exports exist, `git diff --check` passed, and
  the implementation worktree was clean.

## Concerns

- Repository-wide `pnpm typecheck` remains red on three errors that are outside
  this task's diff: missing declarations/implicit typing in
  `tests/contract/capability-naming-policy.test.ts`, and an existing optional
  regex-group warning in `tests/contract/provider-core-bootstrap.test.ts`.
  Task 5's focused and affected runtime/contract gates pass.
