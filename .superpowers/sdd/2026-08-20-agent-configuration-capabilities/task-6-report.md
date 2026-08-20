# Task 6 implementation report — evidence-driven automatic sedimentation

Status: IMPLEMENTED — pending independent review

Implementation commits:

- `1aede5a` (`feat(agent): add evidence-driven sedimentation`)
- `ff22777` (`fix(agent): bind sedimentation to trusted facts`)
- `4c88bfe9` (`fix(agent): verify draft update membership`)

## Scope delivered

- Added required, strict, bounded, cloned, deeply frozen `AgentLearningContextV1` to every `AgentRunRequestV1`, including duplicate-free typed `configuration_facts` for all 11 configuration commands.
- Bound learning Skills and admitted commands exactly to task specifications. Project task-template facts must match the trusted library project exactly.
- Populated media context only from the parsed typed execution request. `batch` remains the selected batch Skill but records the real `standard@1.0.0` Pipeline rather than inventing a batch Pipeline.
- Populated configuration context only from the verified plan and one complete current catalog snapshot whose payload is re-digested and matched to `catalog_digest`. Global/project drift, stale snapshots, false digest claims, and non-member target identities/revisions fail before effects or evidence.
- Added canonical `AgentLearningEvidenceV1`, a default threshold of two distinct completed run IDs, and closed evidence/library/settlement ports.
- Added two-phase `AgentSedimentationService`: evidence is durable before publication; exact applied/read-back is verified before durable settlement marking.
- Added deterministic active Memory preference, disabled Knowledge candidate, and draft declarative Skill candidate policies. Learned Skills contain bounded `execution` policy but no code/script/entrypoint and are never activated automatically.
- Added orchestrator-owned post-completion settlement with an independent five-second signal. Settlement diagnostics are best effort and cannot downgrade or reject the already committed completed run.
- Added `FileAgentLearningEvidenceStore` under the trusted Agent root, reusing the repository atomic JSON boundary and a full-digest injective base32 filename.
- Added a Desktop adapter over the authoritative `LibraryManagementService`. Utility constructs one real file store and one real sedimentation service and injects that same instance into managed-media and configuration execution.
- Added no Renderer API, IPC channel, Provider authority, filesystem writer, or second library writer.

## Core policy and trust-boundary behavior

`learning_context` admits only structural identities: exact library scope, optional Pipeline, Skills, immutable template bundles, managed/compiled render-style identities, task-template identities/revisions, and command references. Unknown fields and arbitrary input/content-shaped data are rejected. Goals, prompts, summaries, observations, Provider selections/responses, credentials, paths, URLs, generated media, transcripts, and executable payloads are never copied into evidence.

The public run request cross-validates `learning_context.skills` against the distinct task Skill set and `learning_context.admitted_commands` against the distinct union of task command grants. Pipeline-backed contexts require an empty configuration-fact set. Non-pipeline contexts require the distinct configuration-fact command set to equal the admitted configuration command IDs exactly, while allowing multiple distinct facts for repeated commands. The configuration runner accepts only a one-method `currentSnapshot` port and verifies the snapshot payload digest before constructing receipts, workers, or mutations. The catalog and proposal contracts require:

- `global` scope with no `project_id`; or
- `project_<id>` scope with the exact same `project_id`.

Task-template list/create project fields and Library read/draft scopes must equal that query. Task-template update/remove, render-style update/remove, and Library change targets must match an exact ID and revision in the same digest-bound snapshot. Render-style creation must reference an exact builtin bundle member. The typed fact matrix retains only safe command, scope, kind, ID, revision, operation, and bundle fields. Raw task-template drafts, prompts, content, manifests, tokens, display copy, and arbitrary input remain excluded.

Canonical fact digests include every structural fact and scope but exclude `source_run_id`. Publication IDs retain the full 256-bit digest as `sediment-{memory|knowledge|skill}-<64 hex>`; all three kinds share the same complete suffix. Evidence filenames map every digest bit into 52 lowercase base32 characters and remain within the atomic boundary's safe filename limit.

Phase two accepts a conflict only after exact deterministic read-back. An unrelated record-ID collision leaves evidence durable and unsettled. A crash after publication but before settlement marking is recovered by exact read-back without a duplicate mutation. If the independent settlement signal aborts while awaiting a library read, the service checks cancellation again and starts no publication. A publication already admitted before abort may finish and is safely recoverable by the same deterministic retry protocol.

Memory becomes active only when a repeated template/style/task-template preference exists. Knowledge is always disabled and Skill is always draft. Media Agent commands such as `pipeline.execute` and the three workspace commands remain in `manifest.execution.allowed_commands` but not `manifest.allowed_tools`; configuration commands that are real Tools are placed in both. Pipeline presence, not a one-command shortcut, selects the `pipeline-task` completion contract. The media integration loads the exact packaged `script-to-video` policy, registers its real four-command execution grant and media Tools, reaches threshold two, and validates the learned draft through real `LibraryManagementService`, `UtilitySkillCatalogService`, `DynamicSkillCatalog`, `SkillRegistry`, and `ToolRegistry` services.

Settled evidence now carries exactly the deterministic publication ID list for its fact: Memory/Knowledge/Skill in that order when Memory is eligible, otherwise Knowledge/Skill. The state codec and both stores reject valid-shaped but non-deterministic IDs, so corrupted durable state cannot suppress future evidence growth.

## Durability and filesystem boundary

The Desktop evidence store delegates to repository-owned `ensureTasksRoot`, `readPrivateAtomicJson`, and `writeAtomicCanonicalJson` rather than copying filesystem algorithms. The only new public persistence read is `readPrivateAtomicJson`; `ensureTasksRoot` and `validateTasksRoot` are exposed because the Desktop package has only the persistence root export and must carry the directory identity token into every atomic operation. The existing canonical writer and byte constant remain reused. General `readAtomicJson` was intentionally not added to the root export.

The shared boundary supplies canonical atomic replacement, directory identity checks, no-follow/single-link enforcement, duplicate-key rejection, one-MiB reads, temporary cleanup, and directory sync. The private read additionally requires exact `0600` mode before open, on the opened handle, and after the bounded read. A module-level per-root queue serializes read-modify-write across store instances and recovers after rejected operations. Settled state stops accepting new source run IDs, so the record cannot grow indefinitely.

## TDD evidence

### Initial RED

The first Task 6 tests were written before implementation. The initial focused run produced five expected feature failures: the learning-context schema/export, sedimentation service/module, required orchestrator settlement dependency, Desktop file store, and Desktop composition were absent. Subsequent precise RED cycles established:

- two scope-binding failures: project A library evidence accepted project B task-template/catalog identity;
- one batch identity failure: evidence recorded nonexistent `batch@1.0.0` instead of `standard@1.0.0`;
- one cancellation failure: a publication began after the settlement signal aborted during `library.get`;
- one Desktop adapter module failure before the authoritative Library adapter existed;
- one full-digest failure when the learned Skill ID exceeded its independent 64-character schema bound;
- one JWT-safety failure when a dotted Knowledge record ID looked like a compact token;
- one receiver-authority failure because captured port methods were bound to the raw port as `this`.

Every case received the minimal implementation change and a focused GREEN rerun. Port capture now invokes captured own data callables with `this === undefined` through `Reflect.apply`.

### Accepted review findings — RED then GREEN

The independent review at `853db3e` identified two Important integration defects and one Minor durable-state defect. New tests first produced the following exact failures:

- the exact packaged media execution grant (`pipeline.execute` plus three workspace commands) produced `configuration-receipt` instead of `pipeline-task`;
- valid-shaped reordered/arbitrary settlement IDs were accepted;
- the full 11-command positive matrix completed with an empty `configuration_facts` array;
- task-template/render-style/Library targets with absent or stale catalog membership executed successfully;
- a non-null Library draft update with a stale or missing target ID/revision reached the command effect;
- a project catalog executed a global Library draft and recorded completed evidence;
- reversed but equivalent fact order produced two digests and never reached the distinct-run threshold;
- the new catalog port accepted legacy extra/accessor/receiver authority.

The GREEN implementation classifies any pipeline-backed context as media, validates exact deterministic settlement IDs, replaces separate digest/scope calls with one closed digest-bound current snapshot, extracts the complete typed fact matrix, performs scope/membership checks before Orchestrator construction, canonicalizes facts before hashing/rendering, and bounds reviewable recipe text with an explicit omitted-structure digest. Non-null Library draft updates also enforce catalog kind compatibility. Negative matrices cover task-template update/remove and render-style update/remove ID and revision mismatches, Library change and non-null Library draft update membership, task-template list/create scope drift, and Library read/draft scope drift. All assert zero configuration effects and zero settlement evidence.

### Final focused GREEN

```text
CI=1 pnpm exec vitest run \
  packages/agent-execution/test \
  packages/agent-contracts/test/configuration-plan.test.ts \
  apps/desktop/test/utility/configuration-agent.test.ts \
  apps/desktop/test/utility/agent-sedimentation.test.ts \
  apps/desktop/test/utility/agent-sedimentation-store.test.ts \
  apps/desktop/test/utility/agent-run-store-composition.test.ts \
  packages/persistence/test/atomic-json-private.test.ts

Test Files: 16 passed
Tests: 107 passed
```

The policy suite explicitly proves evidence-record-before-publish ordering, distinct-run threshold and replay, no evidence for malformed/failed/cancelled/running/awaiting-approval/incomplete runs, no growth or republish from a third distinct run after settlement, exact collision failure, exact phase-two recovery, cancellation before publish, and extra/inherited/accessor/receiver authority rejection.

### Broad affected GREEN

```text
CI=1 pnpm exec vitest run \
  apps/desktop/test/utility/agent-configuration-capabilities.test.ts \
  apps/desktop/test/utility/agent-execution-start-port.test.ts \
  apps/desktop/test/utility/agent-recovery.test.ts \
  apps/desktop/test/utility/agent-service.test.ts \
  apps/desktop/test/utility/agent-workspace.test.ts \
  apps/desktop/test/utility/configuration-agent.test.ts \
  apps/desktop/test/utility/library-service.test.ts \
  packages/application/test/configuration-services.test.ts \
  packages/memory/test/memory-store.test.ts \
  packages/resources/test/managed-render-style.test.ts \
  packages/resources/test/template-bundle.test.ts \
  packages/skills/test/dynamic-catalog.test.ts

Test Files: 12 passed
Tests: 187 passed
```

The same-real-service composition test executes one managed-media and one configuration completion through one `FileAgentRunStore`, one `FileAgentLearningEvidenceStore`, one `AgentSedimentationService`, and one real `LibraryManagementService`; it observes two durable evidence files.

### Required static checks

```text
CI=1 pnpm typecheck
exit 0

CI=1 pnpm agent-skills:check
AGENT_SKILLS_CHECK_PASS manifests=8

git diff --check 853db3e
exit 0
```

The new persistence regression separately passed 2/2 tests for exact `0600`, `0644` rejection, and mode drift through the opened file handle. The Desktop store suite passed restart, exact replay, two-instance concurrency, full-digest filename independence, failed-queue recovery, duplicate-key/symlink/multi-mode checks, and the inherited one-MiB bound.

## Aggregate-suite environment/baseline notes

`CI=1 pnpm test` was attempted. It did not provide a meaningful aggregate result in this sandbox: cross-process persistence workers exceeded their fixed 15-second startup watchdog; loopback networking was denied with `listen EPERM`; and Node 25 child processes failed on a pre-existing TypeScript parameter property in strip-only mode. The isolated `atomic-json-create-only` rerun confirmed nine ordinary tests passed and only its three child-worker watchdog cases failed.

An isolated Skill manifest run also reproduced the controller-recorded pre-existing inconsistency: 37/38 tests passed, while `requires a bounded executable worker policy` expects `execution` to be required even though the current public `SkillManifestV1` contract and schema make it optional. Task 6 does not change that package contract. Its learned candidate always includes a bounded declarative `execution`, and the real Library/Skill integration tests validate the resulting record successfully.

## Files changed

- Agent contracts/runtime: `contracts.ts`, `sedimentation.ts`, `orchestrator.ts`, `managed-start-port.ts`, `capability-runner.ts`, package exports, and all owned fixtures.
- Trusted configuration scope: Agent configuration-plan contract/tests and Desktop configuration catalog/agent/tests.
- Desktop authority/durability: `sedimentation.ts`, `sedimentation-store.ts`, Utility composition, real Library validation tests, and shared media/configuration composition test.
- Shared persistence: private atomic read mode enforcement, narrow exports, and package-level mode/race regression.

## Self-review

- Confirmed facts are produced only from required structural `learning_context`; no prompt/observation/raw-input scanner exists.
- Confirmed evidence is durable before the first library publish, and settlement is durable only after exact authoritative application/read-back.
- Confirmed only completed runs with every task completed can record evidence.
- Confirmed threshold counts distinct run IDs, replay is idempotent, and settled evidence does not grow.
- Confirmed complete digests are retained in facts, record IDs, and evidence filenames; no digest prefix is treated as identity.
- Confirmed returned catalog snapshots are re-digested: a false claimed digest rejects and a valid stale digest replans, both before effects/evidence.
- Confirmed all 11 safe configuration fact variants participate in the canonical fact digest, different kinds/scopes/operations cannot coalesce, fact order is canonical, and recipe text remains bounded without raw bodies.
- Confirmed settled durable state contains exactly the fact-deterministic two- or three-ID publication list in deterministic order.
- Confirmed Knowledge and Skill never auto-activate and the settlement library port has no activate/restore/disable/delete/arbitrary-mutate operation.
- Confirmed completed AgentRun persistence/event precedes settlement; settlement/store/library/diagnostic failure cannot rewrite the completed result.
- Confirmed Utility owns exactly one real file evidence store and settlement service shared by media and configuration paths.
- Confirmed Renderer and Main receive no new mutation or filesystem surface.

## Open issues

No known Task 6 implementation issue. The implementation is ready for independent review.
