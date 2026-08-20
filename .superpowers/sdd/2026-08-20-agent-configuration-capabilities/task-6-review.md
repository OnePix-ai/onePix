# Task 6 Independent Code Review

## Final Re-review Verdict — `0f9b1071`

**APPROVED**

No Critical or Important findings remain in the final candidate (`853db3e` plus
`ff22777d`, `4c88bfe9`, and the implementation report at `0f9b1071`). The two
Important findings and the Minor finding from the first review are resolved.
The earlier `853db3e` verdict is retained below as review history.

### Resolution of Previous Findings

1. **Packaged media classification is now faithful.** Settlement classifies a
   learning context as media from the presence of its exact Pipeline reference,
   rather than requiring every admitted command to be `pipeline.execute`. The
   real-Library regression loads the repository-packaged
   `script-to-video@1.0.0` manifest and its exact execution grant:
   `pipeline.execute`, `workspace.list`, `workspace.read-text`, and
   `workspace.write-text`. At threshold two, the stored draft retains that full
   grant, the standard Pipeline reference, and `pipeline-task` completion; the
   real dynamic Skill catalog validates it while leaving it inactive.

2. **Configuration evidence is bound to one complete trusted snapshot.** The
   runner now obtains one strict catalog snapshot, recomputes its digest, and
   compares the verified claim with the plan digest before constructing the
   Orchestrator. An invalid claimed digest fails closed and a valid stale digest
   returns `replan_required`; neither path reaches a configuration effect or
   settlement evidence. The catalog port exposes only one captured own data
   method and rejects extra, accessor, inherited, and receiver authority.

   The retained fact union covers all 11 configuration commands and records the
   safe structural distinctions needed by their semantics: task-template
   project/ID/revision, render-style bundle or ID/revision, Library scope/kind,
   draft record ID/kind/revision, and change-request record ID/kind/revision/
   operation. Scope-bearing task-template and Library inputs must match the
   digest-bound query. Task-template update/remove, render-style update/remove,
   Library change requests, and non-null Library draft updates require one exact
   snapshot member; draft updates additionally prove catalog-kind compatibility.
   The negative matrices verify absent/stale IDs and revisions with zero command
   effect and zero settlement evidence.

3. **Fact retention and settlement state are deterministic.** Configuration
   facts are strict, bounded, duplicate-free, canonicalized before hashing and
   rendering, and contain no prompt, record body, arbitrary input, or other raw
   content. Reviewable recipes remain within the Knowledge/Skill field bounds
   and use an omitted-structure SHA-256 suffix when necessary. A settled state
   now accepts only the exact publication IDs implied by the fact digest and
   Memory-eligibility policy; reordered, forged, or merely shape-valid IDs fail
   both the codec and store transition.

### Final Verification

- Focused Task 6/contracts/Desktop/persistence command: **16 files, 107 tests
  passed**.
- Broad affected Utility/application/memory/resource/Skill command: **12 files,
  187 tests passed**.
- `CI=1 pnpm typecheck`: passed.
- `CI=1 pnpm agent-skills:check`: passed (`manifests=8`).
- `git diff --check 853db3e..0f9b1071`: passed.
- Product exports remain narrow: the prior catalog-digest port type is replaced
  by the single snapshot-port type; no new Renderer, IPC, Provider, filesystem,
  or Library mutation authority is exported.

The candidate satisfies the Task 6 evidence-driven settlement gate and is ready
for the next planned task.

## Verdict — `853db3e`

**NEEDS CHANGES**

The implementation establishes a strong two-phase settlement boundary: required
structural context, completed-run-only evidence, distinct-run thresholding,
evidence-before-publication ordering, exact publication read-back, draft-only
Knowledge/Skill output, post-completion isolation, one shared Utility service,
and a hardened atomic file store are all present and covered by focused tests.
Two Important integration/trust-boundary defects remain. The first produces a
semantically wrong learned media Skill for the real packaged policies. The second
lets materially different configuration operations share one fact digest and can
label project/global facts with the catalog target rather than their actual
structural scope.

## Important Findings

### 1. Real media Skill policies produce a configuration-receipt learned Skill

Evidence:

- `packages/agent-execution/src/sedimentation.ts:347-365` classifies a candidate
  as media only when **every** admitted command is `pipeline.execute`; otherwise
  it writes `completion_artifact_kinds: ["configuration-receipt"]`.
- `packages/agent-execution/src/managed-start-port.ts:243-252` correctly copies
  the complete selected Skill command grant into `learning_context`, not merely
  the command that happened to be invoked.
- Every packaged media Skill grants `pipeline.execute`, `workspace.list`,
  `workspace.read-text`, and `workspace.write-text` (for example
  `resources/skills/script-to-video.v1.json:1`), and Utility registers/provides
  that exact policy with a real workspace at
  `apps/desktop/src/utility/index.ts:1068-1078` and
  `apps/desktop/src/utility/index.ts:1216-1229`.
- The real-Library publication test does not exercise this production shape:
  `apps/desktop/test/utility/agent-sedimentation.test.ts:121-131` constructs a
  media context containing only `pipeline.execute`, and the composition test
  likewise injects a one-command substitute policy at
  `apps/desktop/test/utility/agent-run-store-composition.test.ts:78-96`.

Consequently, two real standard/media completions publish a draft whose
`pipeline` is media but whose completion contract is configuration-only. Library
validation accepts it because it validates each field independently, so the
reported “real Skill compatibility” is a false positive. The candidate is not a
faithful executable recipe: a pipeline worker completes with `pipeline-task`, not
`configuration-receipt`.

Required invariant: a pipeline-backed learning context must produce the media
completion contract even when its bounded grant includes auxiliary workspace
commands. Add a real policy + real workspace + real Library settlement test that
reaches threshold two and validates the stored draft, rather than reducing the
policy to `pipeline.execute`.

### 2. Configuration extraction coalesces unrelated facts and can relabel scope

Evidence:

- `packages/agent-execution/src/capability-runner.ts:277-329` retains only the
  admitted command set plus selected render/template fields. It ignores all
  structural fields for `library.read`, `library.draft-upsert`,
  `library.change-request`, `task-template.list`, and `task-template.create`.
  Task-template update/remove facts are assigned `trusted.project_id` directly
  instead of resolving the template's project from the digest-bound catalog.
- `apps/desktop/src/utility/agent/configuration-agent.ts:191-220` retains only a
  digest-to-query mapping for learning. It does not retain digest-bound
  task-template or library-record membership needed to attest scope/identity.
- Runtime input validation at
  `packages/agent-execution/src/capability-runner.ts:395-408` proves only that an
  input matches its command schema. It does not require scope-bearing command
  fields to agree with the catalog query.

The affected command facts are concrete:

- `task-template.list.project_id` and `task-template.create.project_id` may name
  a different project (or broaden a project query to all projects), yet both are
  omitted from evidence.
- `task-template.update/remove.task_template_id` and `expected_revision` are
  retained, but their project is synthesized from the learning target. There is
  no proof that the ID was a member of that project snapshot.
- `library.read.scope`/`kind` and
  `library.draft-upsert.record.scope`/`kind`/`record_id`/revision are omitted.
  `library.change-request` has no scope field at all, so its record ID/revision
  must be proven to belong to the digest-bound catalog target if the run is used
  as evidence; today neither membership nor operation is retained.
- Render-style create retains the exact base bundle and update/remove retain the
  exact ID/revision, so they do not have the same project-relabelling defect.
  They are still model/plan-authored rather than catalog-membership-checked; if
  they are claimed as catalog facts, the same digest-bound membership invariant
  should be explicit. Render styles themselves are global resources.

This violates two core Task 6 properties. First, different structural facts can
share a digest: two successful draft upserts with different record scopes/kinds
or two task-template creates/lists with different project IDs produce identical
learning contexts whenever the catalog target and command reference are the
same. They can therefore satisfy the threshold without repeating one fact.
Second, a project-A catalog can execute an approved project-B/global operation
and then publish candidates scoped to project A; for update/remove, the context
can state that the project-B template belongs to A. The current tests at
`packages/agent-execution/test/capability-runner.test.ts:316-329` reject only an
internally malformed `{library_scope, project_id}` pair returned by the port;
they do not exercise any command/input-to-catalog drift.

Required invariant: before effects and evidence, every safe structural
difference that settlement relies on must be either (a) represented exactly and
included in the fact digest, or (b) deemed insufficient and excluded from
settlement. Scope-bearing fields must agree with the digest-bound catalog target,
and project/record identities that lack an input scope must be resolved from
digest-bound catalog membership rather than relabelled. Raw bodies, prompts, and
arbitrary inputs must remain excluded. Add command-matrix tests proving different
projects/scopes/kinds/operations do not coalesce and that a scope-drifted plan
performs no configuration effect and records no evidence.

## Minor Finding

### Persisted settlement IDs are structurally valid but not fact-deterministic

`packages/agent-execution/src/sedimentation.ts:103-123` accepts any one-to-three
record IDs whenever `settled` is true, and both store implementations accept
those IDs in `markSettled`. The file-store test explicitly marks a state settled
with `sediment.memory.fixture` at
`apps/desktop/test/utility/agent-sedimentation-store.test.ts:83-98`. A
valid-shaped corrupted state can therefore suppress all later evidence growth at
`apps/desktop/src/utility/agent/sedimentation-store.ts:68-69` without proving the
deterministic publication set for its fact. Normal service execution supplies
the right IDs, so this is not a normal-path publication bug, but the durable JSON
codec should ideally reject semantically impossible settled state.

## Confirmed Strengths

- `AgentLearningContextV1` is required, strict, bounded, duplicate-free, cloned,
  deeply frozen, and cross-checked against exact task Skill/command grants. The
  context contains no generic input/content field.
- Evidence digest canonicalization includes the structural context and scope but
  excludes source run ID. The in-memory and file stores count distinct run IDs,
  serialize read-modify-write, stop growth once settled, and preserve exact
  idempotent replay.
- `AgentSedimentationService` records evidence before publication, publishes
  through a two-method Library port, verifies exact applied/read-back projections,
  and marks settlement only afterward. Collision and crash-after-publication
  recovery are fail-closed.
- Memory is the only automatically active resource and requires a retained
  template/style/task-template preference. Knowledge remains disabled and Skill
  remains draft; the settlement ports expose no activate/restore/disable/delete
  authority and no executable payload is generated.
- Completion settlement occurs only after the completed snapshot/event boundary.
  Its independent timeout and best-effort diagnostic cannot downgrade the
  already completed run. The same real sedimentation instance is injected into
  managed media and configuration execution.
- `FileAgentLearningEvidenceStore` reuses the repository atomic JSON boundary,
  uses a full 256-bit injective filename, private reads, duplicate-key/size/schema
  rejection, fixed errors, and a shared per-root queue. The new private reader
  rechecks exact `0600` mode before/opened/after read.
- Public additions are reasonably narrow and respect package layering; no
  Renderer, IPC, Provider, arbitrary filesystem, or second Library writer was
  introduced.

## Fresh Verification

- Focused Task 6/contracts/Desktop/persistence suites: **16 files, 95 tests
  passed**.
- Broad affected Utility/application/memory/resource/Skill suites: **12 files,
  186 tests passed** on a sequential rerun.
- `CI=1 pnpm typecheck`: passed.
- `CI=1 pnpm agent-skills:check`: passed (`manifests=8`).
- `git diff --check d54c1a9..853db3e`: passed.
- Worktree was clean before this review report was added.

The first broad run was intentionally concurrent with typecheck/Skill checks and
one managed-render-style test exceeded its fixed five-second timeout. That file
passed 2/2 in isolation, and the complete 12-file broad command then passed
186/186 without concurrent load; this is treated as resource contention, not a
Task 6 product failure.
