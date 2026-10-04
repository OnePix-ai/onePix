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

## Skills, commands, and configuration

Built-in Skills are bounded executable policies. Core creation and
configuration Skills include:

- `script-to-video@1.0.0`
- `asset-based@1.0.0`
- `digital-human@1.0.0`
- `image-to-video@1.0.0`
- `action-transfer@1.0.0`
- `batch@1.0.0`
- `configuration-management@1.0.0`
- `library-management@1.0.0`

Every Skill declares its allowed commands, required completion artifact kinds,
worker role, turn ceiling, and retry ceiling. Skills remain immutable JSON and
cannot contain executable code, scripts, entrypoints, or automatic activation.
The eleven-command catalog is deliberately bounded:

| Command | Effect | Boundary |
|---|---|---|
| `pipeline.execute@1.0.0` | External cost and artifact writes | Starts one typed request through the existing Pipeline start port |
| `workspace.list@1.0.0` | Read only | Lists bounded entries in one run workspace |
| `workspace.read-text@1.0.0` | Read only | Reads bounded UTF-8 text with digest and truncation evidence |
| `workspace.write-text@1.0.0` | Local write | Atomically writes bounded UTF-8 text to a preallocated path |
| `render-style.list/create/update/remove@1.0.0` | V2 semantic style read/write (`spec` + `intent`) | Utility-owned render-style service |
| `library.read/draft-upsert/change-request@1.0.0` | Bounded library read/draft/proposal | Utility-owned Library service |

## External web research

Research-dependent goals can select the reviewed `web-research`,
`browser-research`, `research-synthesis`, `exa-search-connector`, and
`tavily-search-connector` Skill Bundle V2 policies. The model requests only the
provider-neutral `web.search@1.0.0` command; the enabled Exa/Tavily order is
captured for that planning run and executed through a onePix-owned bridge. This
works even when the planning model Provider has no managed web-search tool.

Users configure their own connector keys under **Settings → Search services**.
Keys are encrypted with Electron `safeStorage`, are never readable back by the
Renderer, and never enter Skill text, Agent context, bridge messages, activities,
or logs. Search results are normalized to bounded source IDs, canonical HTTPS
URLs, snippets, dates, and content digests before the research worker can use
them. Only enabled, configured connectors are admitted; changing settings does
not broaden an in-flight planning run.

When a selected source requires authentication, onePix shows the same isolated,
task-scoped research page in a visible window with a login prompt. The user alone
interacts with credential fields. After the login affordance disappears, the
window hides, onePix captures a sanitized snapshot, and the same live planning
task continues automatically. Downloads, permissions, popups, Node access, and
non-public network targets remain denied; the ephemeral browser storage is
cleared when the page closes or the task is cancelled. Authenticated state is
not restored across an app or Utility restart.

The configuration resource families are render styles, Memory, Knowledge, and
Skills. Task templates are intentionally absent: history can derive a typed,
revalidated creation preset from a similar task without creating another
mutable configuration authority. One Utility-owned configuration service is the mutation
boundary shared by manual RPC and Agent commands; neither owns an independent
write path. The configuration Agent is composed in Utility, but this increment
adds no conversational settings IPC or UI.

Configuration planning is proposal-before-effect: bounded catalog snapshots are
translated into an exact typed DAG, its digest and budget receive root approval,
and deterministic manager/workers execute only that frozen plan. There is no
arbitrary workflow synthesis and no mid-run approval-resume claim.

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
Safe local reads may proceed inside the grant. Creates, updates, removes, and
draft writes require exact root approval. Library activate, disable, delete,
and restore actions stay change requests requiring explicit human handling.

| Operation | Approval boundary |
|---|---|
| Read | Within the approved grant |
| Create/update/remove/draft write | Exact root approval for the typed command bundle |
| Library activate/disable/delete/restore | Change request and explicit human handling |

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
must be revised. Agent execution uses strict `AgentRunV1` JSON snapshots, stored
before observable events. Terminal and `awaiting_approval` states persist even
when no event is emitted; IDs, observations, and event ordering remain
deterministic.

Successful runs may settle durable learning only after two distinct successful
runs have the same trusted structural facts. Only Memory may become active;
Knowledge remains disabled and Skills remain draft/declarative. Stored evidence
excludes prompts, content, secrets, paths, and raw command inputs.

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
