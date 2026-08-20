# Task 2 report: Closed Tool-to-Agent command adapter

## Summary

Implemented `adaptToolDefinitionsForAgent(definitions, trace, monitor)` in
`@onepix/agent-execution`. The adapter closes each incoming Tool with
`validateToolDefinition`, rejects `unsafe` idempotency, and exposes only the
equivalent Agent command metadata. Tool invocations receive a frozen context
with no artifact references, no artifact writer, no media/render/speech
capabilities, a task-scoped frozen budget account, and a frozen cancellation
facade over the active Agent `AbortSignal`.

The Pipeline task ID is derived solely from the validated active Agent task as
`agent_<agent-task-id>`. The command request's task ID is never used for this
derivation. The account is shared by identity across all adapted Tools for the
same active Agent task and is named `agent-command-<agent-task-id>`.

Tool input and output pass through the private schemas returned by
`validateToolDefinition`; the Agent-facing Zod schemas are only bridges to
those registered parsers. The adapter never creates filesystem, artifact,
media, render, speech, provider, or arbitrary process authority.

The adapter now supplies a frozen budget consumption of one Tool call. It
derives the Pipeline TaskId once per execution and uses that same value in the
Tool context, trace event, and monitor event.

## Files

- Added `packages/agent-execution/src/tool-command-adapter.ts`.
- Exported the adapter from `packages/agent-execution/src/index.ts`.
- Added the direct `@onepix/tools` workspace dependency in
  `packages/agent-execution/package.json` and `pnpm-lock.yaml`.
- Added `packages/agent-execution/test/tool-command-adapter.test.ts`.
- Updated `packages/agent-execution/src/command-registry.ts` with an explicit
  terminal keyed-command marker and cache behavior.
- Updated `packages/agent-execution/test/workspace-commands.test.ts` with the
  ordinary keyed-failure retry regression.
- Added `packages/agent-execution/test/index.test.ts` to keep terminal
  idempotency classification outside the package-root export boundary.

## RED

The new adapter suite was written before production code. Its first executable
RED run was:

```text
CI=1 pnpm exec vitest run packages/agent-execution/test/tool-command-adapter.test.ts
7 failed: adaptToolDefinitionsForAgent is not a function
```

This established the missing public adapter as the cause. A later targeted RED
test established that independent adapted commands incorrectly received
distinct budget account objects for the same Agent task; it failed on identity
comparison before the account map was moved to adapter scope.

Review hardening RED tests then failed for the five reviewed conditions:
zero Tool-call consumption, an uncorrelated trace ID, a keyed mutation replay
after an invalid receipt, silent trace-sink failure, and missing automatic
`trace: "input"` emission for `library.read`.

The final P2 boundary RED test found all three terminal marker APIs exposed
from `@onepix/agent-execution`; removing those root exports made the boundary
test GREEN while preserving the internal registry-to-adapter import.

## GREEN

Fresh final verification used the installed workspace binaries after restoring
dependencies:

```text
CI=1 ./node_modules/.bin/vitest run \
  packages/agent-execution/test/index.test.ts \
  packages/agent-execution/test/tool-command-adapter.test.ts \
  packages/agent-execution/test/workspace-commands.test.ts \
  packages/agent-execution/test/orchestrator.test.ts
4 files passed, 24 tests passed

CI=1 ./node_modules/.bin/vitest run packages/agent-execution/test
7 files passed, 40 tests passed

CI=1 ./node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false
exit 0

git diff --check
exit 0
```

The requested `pnpm exec` command was attempted. Adding the required workspace
dependency first caused its frozen-lockfile check to fail, then the runner
tried to recreate dependencies and hit sandbox DNS failures. Dependencies were
restored with an approved `pnpm install --frozen-lockfile`; final verification
used the same local Vitest binary directly to avoid another package-manager
installation attempt.

The tests cover immutable metadata, zero authority, cancellation, stable
derived Pipeline identity, stable shared budget account, registered schema
parsing, bounded/sanitized trace forwarding, unsafe and hidden-authority
rejection, real `library.draft-upsert` and `library.read` invocations, terminal
keyed receipt failures, trace-monitor failures, and legacy workspace retries.

## Commit

Initial implementation: `feat(agent-execution): adapt closed tools for agents`.
Review follow-up: `fix(agent-execution): retain terminal tool outcomes`.
Boundary follow-up: `fix(agent-execution): keep terminal marker internal`.

## Self-review

- `validateToolDefinition` is called before any Tool metadata, schemas, or
  execute function are retained. Its closed own-property capture rejects symbol
  keys, accessors, and unknown fields.
- The Tool-to-Agent policy mapping is exact: Tool policies already restrict
  `none` to `never`, `local-write` to `conditional`, and `external-cost` to
  `always`; the adapter copies those values without a broader mapping.
- `unsafe` Tools fail before Agent command registration. The real
  `library.draft-upsert` regression verifies its `conditional`, `keyed`,
  `local-write` metadata and idempotent execution through `AgentCommandRegistry`.
- Agent task identity is the only source of the Tool Pipeline task ID and
  budget account. The model command request cannot select either value.
- The Tool context has frozen empty `artifactReferences` and `useCases`; no
  capability is fabricated.
- Trace arguments are passed through `agentTraceSchema`, which bounds and
  redacts them before delivery. The trace event uses the same derived Pipeline
  TaskId as the Tool context, plus the active Skill context.
- Trace sinks and monitors are closed/captured once: each must be an object
  with exactly one own data-method (`emit` or `report`). The adapter retains
  only the captured callable, not a live dependency object.
- The `AgentTerminalCommandError` marker changes keyed cache eviction only for
  explicit terminal errors. Existing workspace and Pipeline commands continue
  to retry ordinary failures; the workspace regression proves that behavior.
- Terminal marker construction and detection stay internal to
  `command-registry.ts` and `tool-command-adapter.ts`; they are intentionally
  absent from the package-root API so downstream command definitions cannot
  poison a keyed cache with an arbitrary terminal classification.

## Rulings

For adapted keyed Tools, every failure after Agent-registry input admission is
converted to an `AgentTerminalCommandError`. The registry retains that rejected
promise for the idempotency key, so a mutation that committed before an invalid
receipt, output validation failure, automatic input trace failure, or manual
trace failure cannot re-enter the Tool. Invalid Agent command input still fails
before cache admission.

Trace schema/sink failures are observable through the required, bounded
monitor event `{ code, pipeline_task_id, command_id, tool }`. The adapter then
returns the terminal error; it does not silently report success. If the monitor
also fails, the terminal keyed result remains cached and the monitor owner's
process logger is the last-resort audit boundary. The keyed
`library.draft-upsert` test observes one mutation and one monitor report even
when the monitor itself throws.

Tools with `trace: "input"` automatically emit their validated input exactly
once after output validation, matching ToolExecutor ordering. The real
`library.read` regression covers this path without manual Tool trace calls.

## Review response

- P1 replay after an invalid receipt: resolved with the terminal marker,
  retained keyed rejection, and commit-then-invalid-receipt regression.
- P1 silent audit loss: resolved with a required captured monitor, bounded
  event, terminal result, and one-mutation trace-failure regression.
- P1 missing input trace: resolved with post-output automatic input emission
  and real `library.read` coverage.
- P2 trace correlation: resolved by deriving the Pipeline TaskId once and
  using it in Tool context, trace, and monitor events.
- Controller budget ruling: resolved with frozen `{ tool_calls: 1 }`
  consumption in context and trace events.
- P2 package-boundary finding: resolved by removing terminal marker APIs from
  `src/index.ts`; the dedicated root-export regression protects that boundary.

## Open issues

- Monitor process-logger durability is owned outside this adapter. A monitor
  outage is terminal and non-replayable, but its final fallback logging is the
  monitor owner's responsibility.
