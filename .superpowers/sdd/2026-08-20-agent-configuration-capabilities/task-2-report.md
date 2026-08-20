# Task 2 report: Closed Tool-to-Agent command adapter

## Summary

Implemented `adaptToolDefinitionsForAgent(definitions, trace)` in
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

## Files

- Added `packages/agent-execution/src/tool-command-adapter.ts`.
- Exported the adapter from `packages/agent-execution/src/index.ts`.
- Added the direct `@onepix/tools` workspace dependency in
  `packages/agent-execution/package.json` and `pnpm-lock.yaml`.
- Added `packages/agent-execution/test/tool-command-adapter.test.ts`.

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

## GREEN

Fresh final verification used the installed workspace binaries after restoring
dependencies:

```text
CI=1 ./node_modules/.bin/vitest run \
  packages/agent-execution/test/tool-command-adapter.test.ts \
  packages/agent-execution/test/workspace-commands.test.ts
2 files passed, 13 tests passed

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
rejection, and a real keyed `library.draft-upsert` invocation.

## Commit

Included in the Task 2 commit: `feat(agent-execution): adapt closed tools for agents`.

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
  redacts them before delivery. The trace event uses the active Agent task and
  Skill context, not model-supplied tool/task identity.

## Rulings

Trace delivery after a Tool mutation is observational and best-effort. The
adapter swallows trace schema/sink failures in the Tool trace emitter. This is
intentional: a keyed Tool such as `library.draft-upsert` can mutate, emit its
summary trace, and then encounter a trace-sink outage. Rejecting after that
mutation would make `AgentCommandRegistry` evict the keyed result and allow the
same idempotency key to replay the mutation. Resolving the command preserves
the cached keyed result and therefore preserves idempotency. The regression
test executes the same keyed draft upsert twice with a failing trace sink and
observes one mutation.

## Open issues

- Trace-sink outages are not surfaced to the Agent command result. They require
  monitoring at the trace-sink boundary; this adapter intentionally does not
  trade keyed mutation safety for trace persistence.
