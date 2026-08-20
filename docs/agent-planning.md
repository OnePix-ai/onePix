# Agent-native Generation

onePix provides **Direct** and **Agent** as peer creation entrances.
Direct accepts explicit parameters. Agent accepts an outcome, reviewed local
context, constraints, and a bounded budget. Both entrances converge on the
same typed deterministic Pipeline; Agent execution is an orchestration layer,
not a second media runtime.

## Execution model

```text
Agent goal -> reviewed plan -> root approval
           -> manager Agent -> bounded worker task
           -> admitted command -> deterministic Pipeline
           -> verified artifact/evidence -> completion
```

The Utility process owns the canonical Agent run ledger, scheduling, retries,
cancellation, command observations, and completion checks. Model adapters may
return structured decisions but never receive direct Pipeline, filesystem,
Provider-secret, Electron, or FFmpeg authority.

The manager selects only ready tasks and decides whether to delegate, request
approval, finish, or fail. Each worker receives one task, one versioned Skill,
an explicit command allowlist, allocated write paths, and bounded turns and
retries. A worker can request one command per turn; it cannot create workers,
change permissions, approve itself, or bypass the command registry.

The desktop's approved execution boundary currently compiles each reviewed
creation request into one manager delegation to one workflow worker. The same
orchestrator accepts dependency graphs with multiple workers, so additional
decomposition does not require a second execution architecture.

## Skills and commands

The six built-in workflow Skills are executable policies:

- `script-to-video@1.0.0`
- `asset-based@1.0.0`
- `digital-human@1.0.0`
- `image-to-video@1.0.0`
- `action-transfer@1.0.0`
- `batch@1.0.0`

Every Skill declares its allowed commands, required completion artifact kinds,
worker role, turn ceiling, and retry ceiling. Skills remain immutable JSON and
cannot contain executable code. The initial command surface is deliberately
small:

| Command | Effect | Boundary |
|---|---|---|
| `pipeline.execute@1.0.0` | External cost and artifact writes | Starts one typed request through the existing Pipeline start port |
| `workspace.list@1.0.0` | Read only | Lists bounded entries in one run workspace |
| `workspace.read-text@1.0.0` | Read only | Reads bounded UTF-8 text with digest and truncation evidence |
| `workspace.write-text@1.0.0` | Local write | Atomically writes bounded UTF-8 text to a preallocated path |

Pipeline nodes remain deterministic internals. A node becomes an Agent command
only when it has a stable schema, a useful standalone result, and an owned
application port.

## File authority

AI decides whether a file operation is useful; deterministic code decides
whether it is permitted. The manager schedules work and a worker requests the
file command. No model receives a raw filesystem object.

- Paths are normalized relative to one trusted run root.
- Absolute paths, traversal, backslashes, symlinks, devices, and unallocated
  writes are rejected.
- Reads and writes are UTF-8 and limited to 256 KiB.
- Writes use a sibling temporary file, `fsync`, and atomic rename.
- Command cancellation and keyed idempotency are enforced at the registry.
- Media outputs stay in the artifact store; workspace files are for JSON task
  artifacts, scripts, subtitles, manifests, reports, and explicit exports.

## Approval and completion

The plan review is the root authorization for the declared workflow and budget.
Safe local reads and already-allocated local writes may proceed inside that
envelope. External cost, destructive action, target expansion, or budget
expansion requires an explicit approval decision.

The model saying “done” is not sufficient. The orchestrator finishes only when
all tasks succeeded, required artifact kinds exist, worker artifacts pass the
deterministic verifier, and the manager's completion set matches persisted
results. Invalid decisions, denied commands, budget exhaustion, failed quality
checks, and cancellation fail closed.

## Local enablement

Agent creation requires an enabled text Provider profile. If none is available,
the Agent entrance reports unavailable and Direct remains usable.

The deterministic fixture runtime is enabled only when all three conditions
hold:

1. execution mode is `development`;
2. `ONEPIX_E2E_TEST_MODE=1`;
3. `ONEPIX_AGENT_CREATION_FIXTURE=1`.

Packaged builds ignore the fixture flags.

## Context and recovery

Local documents are ingested, chunked, and retrieved deterministically. Context
is scoped and user-controlled; deleting a document removes its retrieval index.
The planning model sees bounded retrieved content as untrusted reference data.

Agent planning sessions are persisted under the user-data root. An
`awaiting_approval` plan is replayed and revalidated after restart; stale plans
must be revised. Agent execution uses strict `AgentRunV1` JSON for its run and
task ledger, stable IDs, immutable command observations, and deterministic event
ordering.

## CLI boundary

The repository CLI exposes the reviewed catalog and validates an
`AgentRunRequestV1` JSON request.
It never runs a Provider, Pipeline, shell command, or filesystem effect:

```bash
pnpm agent:cli capabilities
pnpm agent:cli validate path/to/run-request.json
```

## Verification

Focused checks:

```bash
CI=1 pnpm exec vitest run packages/agent-execution/test
CI=1 pnpm agent-skills:check
CI=1 pnpm typecheck
```

Production scans continue to reject Agent SDK imports outside the runtime
adapter, executable Skill manifests, and execution authority outside Utility.
The complete clean-candidate gate remains `pnpm agent-creation:gate`.
