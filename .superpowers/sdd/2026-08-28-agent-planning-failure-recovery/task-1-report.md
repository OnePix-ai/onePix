# Task 1 Report: Safe Agent Planning Diagnostics

## Implementation details

- Added `planning-failure.ts` with enum-only planning stages, reasons, public error codes, and strict version-1 diagnostic schema.
- Added typed `AgentPlanningFailure`, which validates its public fields, uses a fixed safe message derived only from the enum reason, and freezes the instance.
- Replaced the inline session public error code enum with the shared schema and added an optional strict diagnostic field for legacy compatibility.
- Re-exported all schemas, class, and inferred types from the agent-contracts public index.
- Added contract coverage for valid diagnostics, legacy errors without diagnostics, strict rejection of extra secret-bearing fields and unknown reasons, and failed-session diagnostic round trips.

## Files changed

- `packages/agent-contracts/src/planning-failure.ts`
- `packages/agent-contracts/src/session.ts`
- `packages/agent-contracts/src/index.ts`
- `packages/agent-contracts/test/agent-session.test.ts`

## Self-review

- Diagnostic payloads are limited to fixed enum values plus literal schema version and are strict, so raw provider payloads, credentials, endpoints, local paths, stack traces, and arbitrary messages cannot cross the public contract.
- Existing capability-only refinement remains unchanged for `execution_model_unavailable`.
- Diagnostic remains optional, preserving legacy session/error data.
- No Electron, React, provider SDK, storage, or legacy-runtime dependencies were introduced.
- `git diff --check` passed.

## TDD evidence

### RED

Ran:

```text
pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts
```

The test failed as expected (15 passed, 1 failed): the existing strict public error schema rejected the new `diagnostic` key.

### GREEN

After implementing the minimum schemas, exports, and session integration, the focused test passed (16 tests).

## Exact verification results

```text
pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts
PASS — 1 file, 16 tests

pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts packages/contracts/test/agent.test.ts packages/agent-planning/test/session-machine.test.ts
PASS — 3 files, 30 tests

pnpm typecheck
PASS — tsc -p tsconfig.json --noEmit --pretty false
```

`pnpm verify:task` was intentionally omitted per task instructions; the controller runs it once after all source changes.

## Concerns

None identified.
