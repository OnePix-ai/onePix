### Task 6: Evidence-driven automatic settlement

**Starting point:** `d54c1a9` (Task 5 independently approved after review fixes)

**Primary files:**
- Modify: `packages/agent-execution/src/contracts.ts`
- Create: `packages/agent-execution/src/sedimentation.ts`
- Modify: `packages/agent-execution/src/orchestrator.ts`
- Modify: `packages/agent-execution/src/managed-start-port.ts`
- Modify: `packages/agent-execution/src/capability-runner.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Modify the trusted configuration-plan contract only if needed to bind its library scope into the plan digest; do not accept an unbound caller-selected learning scope.
- Create: `apps/desktop/src/utility/agent/sedimentation-store.ts`
- Modify: `apps/desktop/src/utility/agent/configuration-agent.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify all direct AgentRun request/orchestrator/managed-start/capability-runner fixtures for required structural learning context and settlement dependencies.
- Test: `packages/agent-execution/test/sedimentation.test.ts`
- Test: `apps/desktop/test/utility/agent-sedimentation-store.test.ts`
- Add or modify real managed-media/configuration composition tests.

**Produces:** strict `AgentLearningContextV1`, strict `AgentLearningEvidenceV1`, a closed durable evidence-store port, `AgentSedimentationService.recordCompletedRun(run, signal)`, and actual Desktop composition after both managed media and configuration Agent runs.

#### Step 1: Write failing contract, policy, durability, and integration tests

Add a required `learning_context` to `AgentRunRequestV1`. It is a small strict structural snapshot only:

- a library target scope (`global` or an exact project ID);
- optional exact Pipeline kind/reference;
- selected Skill references;
- immutable template bundle references;
- managed render-style identities/revisions or immutable compiled bundle references;
- admitted command references.

All collections are bounded, duplicate-free, cloned, and deeply frozen. The schema rejects extra fields and authority/content-shaped keys. It must be impossible to store goals/prompts, Provider responses or selections, credentials, tokens, URLs, absolute/relative paths, arbitrary command input, generated media, transcript/text content, or executable manifests in `learning_context`. The existing `goal` remains part of the run request for execution but is never copied into evidence.

Populate media learning context from the already parsed `AgentExecutionRequestV1`: exact media kind/Pipeline, selected Skill, `pipeline.execute`, and the normalized immutable template reference where the typed request has one. Batch may have no template reference at this boundary. Populate configuration context only from the already verified frozen plan and its trusted catalog scope: selected configuration Skill, exact step command references, and command-specific structural template/style identities. Never scan arbitrary step input or observations. A project-scoped catalog must not produce global evidence. If the configuration scope is not already cryptographically bound, bind it into the plan/digest rather than accepting it in execution options.

Define `AgentLearningEvidenceV1` with a canonical fact digest that excludes `source_run_id` but includes every structural fact and its scope. Evidence requires `run.status === "completed"`, exact completed task state, and outcome `completed`. Failed, cancelled, running, awaiting-approval, malformed, or scope-drifted runs produce no evidence and no library mutation.

Prove:

- replaying the same run ID is idempotent and cannot increase the count;
- two different successful run IDs with the same structural fact reach the default threshold of `2`;
- same references in different project/global scopes never share a digest;
- different structural facts never share a digest;
- threshold is based on distinct successfully completed run IDs, not event count;
- the evidence store is written before any library mutation;
- a crash/failure after library mutation but before settlement marking can be retried without duplicate or ambiguous publication;
- conflicts are accepted only when a read-back proves the exact deterministic record already exists; unrelated record-ID collisions fail closed;
- settled evidence never republishes;
- Memory preference publication may become active only after threshold;
- Knowledge publication remains a disabled/reviewable draft and Skill publication remains `draft`; neither is activated automatically;
- no `activate`, `restore`, `disable`, `delete`, packaged override, executable payload, or arbitrary library mutation can be issued by settlement;
- settlement/storage/library failure is bounded and never changes an already persisted `completed` AgentRun result.

The default deterministic policy should emit useful candidates only when the structural evidence is sufficient. Repeated template/style preference may create an active Memory record. A Knowledge or Skill learning candidate may be created from the same bounded structural recipe, but Knowledge must remain disabled/draft and Skill must remain draft. Do not invent model-generated prose, copy prompts, or synthesize executable code. Deterministic record IDs and content must derive from the canonical fact digest and typed references.

#### Step 2: Verify RED

Run the new settlement/contracts/orchestrator suites plus the affected managed-start and capability-runner tests before production changes. Record exact expected missing-schema/module/dependency/behavior failures.

#### Step 3: Implement the minimal safe settlement boundary

Create a closed evidence-store port with only the exact operations required to atomically record a distinct source run, read its accumulated state, and mark a deterministic publication settled. Capture own data methods only; reject accessors, inherited methods, and extra authority. Provide an explicit in-memory implementation for tests, never as the Desktop default. Bound retained source run IDs and evidence bytes; once settled, later unique runs cannot grow the record without bound.

`AgentSedimentationService.recordCompletedRun(run, signal)` must:

1. strictly parse and extract only structural learning evidence;
2. durably record/deduplicate the source run before any publish attempt;
3. stop below threshold;
4. derive a closed typed publication set;
5. publish only through a narrow adapter over the existing authoritative Utility `LibraryManagementService`;
6. verify exact applied/read-back receipts;
7. durably mark settlement complete.

Library mutation is phase two. Use deterministic record IDs. If phase-two application succeeds but final evidence marking fails, a later same-evidence retry must read back and verify the exact record before marking; it must not issue an unbounded duplicate mutation. Surface fixed errors without paths, content, prompts, record bodies, or lower-level messages.

Make completed-run settlement part of the real execution path, not a caller convention. The orchestrator (or one equally central required completion boundary) invokes a required captured settlement port only after the `completed` snapshot and `run.completed` event have committed. Tests may inject an explicit no-op implementation. Desktop must inject the real service into both managed media and configuration Agent execution. Settlement receives its own bounded signal/lifetime; caller cancellation after completed media cannot rewrite the run. A settlement failure may emit one bounded `run.settlement-failed` observation, but event/store/settlement failure is observational and cannot change or reject the already completed run result.

Create `FileAgentLearningEvidenceStore` beneath the trusted Agent root. Reuse the repository-owned atomic JSON boundary where practical; do not fork weaker filesystem semantics. Require normalized absolute confinement, strict/duplicate-key/size validation, private modes, no-follow/single-link rules, serialized read-modify-write, atomic old-or-new reads, deterministic failed-temp recovery/cleanup, monotonic evidence state, and fixed non-leaking errors. Prove restart persistence and two store instances do not lose distinct run IDs in the one-Utility-writer model.

The Utility composition root constructs exactly one file evidence store and one sedimentation service over the same authoritative library service already used by manual and Agent configuration. No Renderer/IPC/filesystem/Provider authority is added.

#### Step 4: Verify GREEN and broad regressions

Run:

- settlement contracts/service/store focused tests;
- full `packages/agent-execution/test`;
- managed media, configuration capability, configuration Agent, library Tool/service/materialization, Memory, Skill registry/manifest, template, style, Agent runtime/service/recovery/workspace tests;
- at least one real managed media completion and one real configuration completion through the same Desktop sedimentation service;
- restart/replay and settlement-failure isolation integration tests;
- `CI=1 pnpm typecheck`;
- `CI=1 pnpm agent-skills:check`;
- `git diff --check` from `d54c1a9`.

**Controller rulings:**

- Learning context is required and structural; arbitrary observation/input mining is forbidden.
- Default evidence threshold is two distinct completed run IDs.
- Evidence durability precedes library mutation; publication marking follows verified application/read-back.
- Memory may auto-publish only for repeated structural preferences. Knowledge/Skill are reviewable drafts only; Skill activation is never automatic.
- Settlement is best effort after the authoritative completed run and cannot downgrade, reject, cancel, or mutate that completed result.
- Configuration learning scope must be bound by the trusted catalog/plan digest, not supplied as an unapproved execution option.
- No forward-compatibility shim is needed; update all owned fixtures and strict schemas to the ideal v1 shape.

