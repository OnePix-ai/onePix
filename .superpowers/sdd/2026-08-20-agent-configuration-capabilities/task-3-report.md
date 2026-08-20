# Task 3 Report: Configuration Capability Composition

## Summary

Task 3 is implemented on base `ab36fec` in implementation commit `2321cdb`.

Writable task-template and render-style orchestration now has one owner in the Utility process. Manual Renderer/Main IPC uses a strict request-correlated Main-to-Utility client, while Agent Tools use the same Utility-owned application service objects. The pure orchestration services moved to `@onepix/application` behind structural domain-only ports. Utility composes the eight configuration Tools and three existing library Tools into one immutable capability, adapts all eleven through the Agent command boundary with a captured file trace sink and bounded monitor, and publishes the same closed command catalog to Skill validation.

A new packaged `configuration-management@1.0.0` Skill grants exactly those eleven Tools and commands, requires explicit approval before start, and requires a `configuration-receipt`. Existing media-generation Skills were not granted configuration, workspace, or pipeline mutation authority.

## Files

### Application orchestration

- `packages/application/src/configuration/task-template-service.ts`
- `packages/application/src/configuration/render-style-service.ts`
- `packages/application/src/configuration/index.ts`
- `packages/application/src/index.ts`
- `packages/application/test/configuration-services.test.ts`

The former Main service modules and their Main-local tests were removed. Their behavior was not discarded: all six task-template scenarios and all three render-style scenarios were migrated into the application suite, alongside structural-port and caller-owned builtin-type assertions.

### Utility contracts and runtime

- `packages/contracts/src/configuration-utility.ts`
- `packages/contracts/src/utility.ts`
- `packages/contracts/src/index.ts`
- `packages/contracts/test/configuration-utility.test.ts`
- `apps/desktop/src/utility/runtime.ts`
- `apps/desktop/src/utility/index.ts`

The configuration command/event contract is strict, request-correlated, operation-discriminated, and bounded. Utility runtime supports all eight operations, a maximum of 64 active operations, a maximum of 4,096 unique request IDs per generation, closed failures, duplicate-request cancellation, real `AbortSignal` propagation, and generation disposal.

### Main proxy

- `apps/desktop/src/main/configuration-utility-client.ts`
- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/main/ipc-handlers.ts`
- `apps/desktop/test/main/configuration-utility-client.test.ts`
- deleted `apps/desktop/src/main/task-template-service.ts`
- deleted `apps/desktop/src/main/render-style-service.ts`
- deleted `apps/desktop/test/task-template-service.test.ts`
- deleted `apps/desktop/test/main/render-style-service.test.ts`

The Main client follows the existing library/history lifecycle pattern: readiness gating, strict event correlation, 30-second reads, five-minute mutations, unique request IDs, maximum 64 pending requests, generation disposal, timeout/caller cancellation, duplicate-command cancellation signaling, and closed errors. Issued request-ID history is bounded within one Utility generation and is reset only after generation disposal closes pending requests. An ownership test asserts that Main constructs no writable configuration service and Utility constructs exactly one of each.

Manual IPC response shapes remain unchanged. Render-style proposal still obtains the catalog through the configuration client and delegates proposal to the existing Agent Utility client.

### Agent and Skill composition

- `apps/desktop/src/utility/agent/configuration-capabilities.ts`
- `apps/desktop/test/utility/agent-configuration-capabilities.test.ts`
- `packages/skills/src/registry.ts`
- `resources/skills/configuration-management.v1.json`
- `scripts/compile-agent-skills.mjs`

The Utility capability exposes frozen Tool and Agent-command catalogs. It uses the eight configuration Tools plus `library.read`, `library.draft-upsert`, and `library.change-request`. Read Tools check cancellation immediately before and after their service call. Mutation Tools check cancellation before admission to the non-cancellable commit boundary and return a validated committed receipt once persistence succeeds. No Tool path fabricates an `AbortSignal`. Manual RPC receives a real `AbortSignal` owned by Utility runtime, and the application mutation services likewise return successful repository receipts without replacing them with post-commit cancellation.

`FileAgentTraceSink` validates every event through the closed Agent trace schema and serializes complete JSONL record writes through a sink-owned queue. It requires a normalized absolute root, rejects parent/root symlinks through canonical `realpath` checks, pins and revalidates directory/file identity, rejects symlink/non-regular/multiply-linked targets, opens with `O_NOFOLLOW | O_APPEND`, and repairs/revalidates directory mode `0700` and regular-file mode `0600`. A failed validation or append does not poison subsequent queued writes. A successful full-record write is not reported as failed merely because closing the already-written handle fails. The adapter monitor writes only the schema-bounded code, command ID, pipeline task ID, Tool reference, and a fixed diagnostic event name to stderr; it does not serialize errors, inputs, record content, paths, credentials, or secrets.

`SkillRegistry` can now validate execution commands against a supplied closed catalog. Its existing constructor behavior remains compatible when no command catalog is supplied.

## RED

The initial focused command was:

```text
CI=1 pnpm exec vitest run \
  packages/application/test/configuration-services.test.ts \
  packages/contracts/test/configuration-utility.test.ts \
  apps/desktop/test/utility/agent-configuration-capabilities.test.ts \
  apps/desktop/test/main/configuration-utility-client.test.ts
```

It failed for the intended missing behavior:

- `TaskTemplateService is not a constructor` and `RenderStyleService is not a constructor` from `@onepix/application`.
- the configuration Utility contract was absent from the Utility command/event unions.
- the strict Main configuration client module did not exist.
- the Utility configuration capability module did not exist.

One test fixture initially used an invalid caller-owned builtin shape; that test-only setup error was corrected before implementation and was not counted as product RED evidence.

An initial cancellation mutation check supplied additional RED evidence for read operations. After temporarily removing the post-service `ToolCancellationToken.throwIfAborted()` call, the focused list test failed because the promise resolved to `[]` instead of rejecting. The later review-fix loop retained that before/after policy only for reads and added separate committed-mutation tests described below.

## GREEN

Fresh verification after the final test additions:

```text
CI=1 pnpm exec vitest run \
  packages/application/test/configuration-services.test.ts \
  packages/contracts/test/configuration-utility.test.ts \
  apps/desktop/test/utility/agent-configuration-capabilities.test.ts \
  apps/desktop/test/main/configuration-utility-client.test.ts
```

Result: 4 files passed, 23 tests passed.

The focused coverage includes:

- structural and persisted application service behavior;
- stale task-template revisions and stable closed error codes;
- forged render-style base rejection and immutable revision updates;
- strict bounded configuration contracts;
- Main client readiness, correlation, timeout class, cancellation, reuse rejection, disposal, and process ownership;
- exact frozen eleven-entry Tool/command catalogs;
- approval denial before mutation through `AgentCommandRegistry`;
- manual RPC and Agent commands reaching the same service object;
- before/after read cancellation with no invented signal;
- duplicate manual request cancellation reaching the real service signal;
- real `LibraryManagementService` draft integration;
- real configuration persistence with stale-revision rejection through `AgentCommandRegistry`;
- Skill rejection of an unregistered execution command.

Relevant existing regression selection:

```text
18 files: 396 passed, 1 failed
```

The 396 passing assertions cover Utility runtime, library client/service, IPC handlers, Agent IPC, Renderer task-template/render-style workbenches, configuration Tools, Tool-to-command adapter, contracts, domain, Agent render-style adapter, resources, and persistence. The one failure is the unchanged base inconsistency documented under Open Issues.

An additional Main/Utility/template regression selection passed:

```text
9 files passed, 143 tests passed
```

This covers Electron Main adapters, Utility child/readiness/supervisor, history/provider Utility clients, template entry/render service, and Utility Agent service.

Required checks:

```text
CI=1 pnpm agent-skills:check
AGENT_SKILLS_CHECK_PASS manifests=8

CI=1 pnpm typecheck
tsc -p tsconfig.json --noEmit --pretty false

git diff --check
passed
```

Static boundary checks also confirmed that the new application configuration sources do not import persistence, resources, contracts, or Electron; only `configuration-management.v1.json` contains task-template/render-style grants; and no plan or ledger file changed.

## Review-fix loop

The final Task 3 review identified three required defects: post-commit cancellation could discard valid mutation receipts, Main request-ID history was bounded for client lifetime rather than Utility generation, and the trace sink followed unsafe filesystem entries while lacking serialized/private append guarantees.

### Review RED

Tests were added before production fixes and run with:

```text
CI=1 pnpm exec vitest run \
  packages/application/test/configuration-services.test.ts \
  apps/desktop/test/utility/agent-configuration-capabilities.test.ts \
  apps/desktop/test/main/configuration-utility-client.test.ts
```

Result: 3 files failed, 15 tests failed, 22 passed. The failures were the intended behaviors:

- all six task-template/render-style create/update/remove application service cases rejected with `AbortError` after the fake repository had committed;
- all three representative Agent task-template mutation cases returned `AgentTerminalCommandError` rather than the committed receipt, with no trace available for the caller;
- a new Utility generation was denied after the prior generation consumed the 4,096-ID capacity;
- relative/non-normalized roots were accepted;
- a preplaced trace symlink was followed;
- a symlinked root was accepted;
- existing `0755`/`0644` permissions were not repaired; and
- 64 concurrent emits produced valid lines in nondeterministic order rather than a sink-serialized audit sequence.

After separating the root-symlink and hard-link cases, a mutation check temporarily removed the `nlink === 1` guard. The targeted multiply-linked test then failed because the sink appended through the hard link; restoring the guard returned the targeted test to GREEN.

### Review GREEN

Fresh focused verification after the fixes:

```text
4 files passed, 40 tests passed
```

The new coverage proves:

- create/update/remove return their validated application receipts after persistence succeeds even if the real signal flips during the repository call;
- Agent create/update/remove return and trace their committed receipts, and replaying the same keyed command returns the cached receipt without a second mutation or trace;
- read cancellation still checks after the service call;
- 4,095 completed requests plus one pending request are closed by generation disposal, after which the ready next generation accepts fresh capacity;
- trace roots are absolute and canonical, parent/root symlinks are rejected, symlink/non-regular/multiply-linked targets are rejected without target modification, existing modes are repaired, and concurrent emits produce 64 complete ordered JSONL lines;
- schema-invalid and queued filesystem failures do not poison the trace queue.

Self-review also confirmed that the sink marks a record complete only after the serialized full-record write resolves. A later handle-close failure is ignored for that completed record, so an already-written trace is not misreported as a write failure.

Fresh review regression verification:

```text
8 files passed, 152 tests passed
CI=1 pnpm typecheck
CI=1 pnpm agent-skills:check
AGENT_SKILLS_CHECK_PASS manifests=8
git diff --check
```

The 152 tests cover Utility runtime, configuration/library/history Utility clients, the Utility configuration capability, application configuration services, configuration Tools, and the Tool-to-Agent-command adapter.

## Controller Rulings Applied

- Utility constructs the sole writable `TaskTemplateService` and `RenderStyleService` instances. Main retains only the allowed read-only render-style repository needed by non-mutating template infrastructure.
- Both manual RPC and Agent Tools route to those same Utility service instances.
- Application orchestration depends only on domain schemas/types and structural ports. The generic render-style catalog retains the caller's complete builtin entry type.
- Configuration Utility contracts live in a dedicated file and participate in the central Utility unions and runtime.
- The Main client mirrors library/history request ID, timeout, generation, disposal, cancellation, and closed-error behavior.
- One Utility capability composes exactly eight configuration and three library Tools, with frozen Tool and command catalogs.
- Agent configuration reads check `ToolCancellationToken` before and after calls. Mutations check before admission and preserve successful committed receipts. No Tool fabricates `AbortSignal` authority; manual RPC uses the runtime-owned real signal and application mutations preserve successful repository receipts.
- Approval denial is enforced by `AgentCommandRegistry` before mutation. Skills are checked against the registered Agent command catalog.
- The configuration Skill is packaged and canonical, grants exactly eleven Tools/commands, requires `configuration-receipt`, uses `explicit-before-start`, has no retrieval/media/workspace/pipeline authority, and was not added to media Skill grants.
- Old Main service coverage was moved rather than silently reduced.

## Self-review

- Ownership: searched Main and Utility construction sites; Main has zero writable configuration service constructors, Utility has exactly one of each.
- Dependency direction: application configuration production sources import only `@onepix/domain`.
- Renderer safety: no Renderer source or preload API gained Node, filesystem, arbitrary IPC, or unrestricted channel access.
- Cancellation: Tool and manual RPC paths intentionally differ by authority. Reads retain post-call cancellation, while both Tool and application mutation boundaries preserve validated receipts after commit. Agent keyed replay returns the same receipt without repeating the mutation or trace, and manual cancellation still observes the real Utility signal before commit.
- Correlation and bounds: configuration request IDs are strict and unique, pending/active/request-history collections are bounded, mismatched terminal event types close the request, and duplicate IDs cannot start a second mutation.
- Failure closure: service, runtime, and client errors expose fixed codes and fixed messages rather than storage/provider error text.
- Trace/diagnostics: trace events are schema-validated; stderr diagnostics are bounded and omit arbitrary failure/input data.
- Skill authority: exact catalog checks and command registration validation prevent silent addition of unregistered commands; configuration grants appear only in the new configuration Skill.
- Compatibility: manual IPC handler response projection and render-style proposal flow are preserved; persistence behavior has direct migrated coverage.
- Diff hygiene: `git diff --check` passed; no task plan or ledger was edited.

## Commits

- `2321cdb` — `feat: centralize configuration capabilities in Utility`
- `10232bb` — `fix: close configuration capability review findings`
- `a744501` — `test: isolate trace target hardening coverage`
- report commit — the commit containing this report

## Open Issues

One pre-existing test inconsistency remains outside Task 3. At base `ab36fec`, `packages/skills/src/manifest.ts` declares and parses `execution` as optional, while `packages/skills/test/skill-registry.test.ts` contains one assertion expecting a manifest without `execution` to throw. The same schema and test are unchanged in this worktree. The broader selection therefore reports 396/397 for that group, with all other Skill registry tests passing. Task 3's new configuration manifest includes a bounded execution policy, and `CI=1 pnpm agent-skills:check` passes all eight packaged manifests.
