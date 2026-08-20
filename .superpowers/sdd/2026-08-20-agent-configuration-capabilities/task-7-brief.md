# Task 7 brief — final capability catalog, executable Skills, documentation, and release verification

## Objective

Close the Agent configuration increment without widening runtime authority. The public CLI must report the exact reviewed command/Skill catalog, every accepted Skill must carry a bounded declarative execution policy, the documentation must describe the system that actually exists, and release-owned dependency metadata must be regenerated and checked.

## Authoritative baseline

- Design: `docs/superpowers/specs/2026-08-20-agent-configuration-capabilities-design.md`
- Plan: `docs/superpowers/plans/2026-08-20-agent-configuration-capabilities.md`
- Ledger: `.superpowers/sdd/2026-08-20-agent-configuration-capabilities/progress.md`
- Task 1–5 are independently approved.
- Task 6 implementation is complete and under independent re-review. Do not modify its product files unless a compile/test fixture must add the newly required Skill execution field; report any such overlap first.

## Required implementation

### 1. Exact CLI catalog

Update the `onepix-agent capabilities` catalog test first, then implementation. The exact sorted command set is:

- `pipeline.execute@1.0.0`
- `workspace.list@1.0.0`
- `workspace.read-text@1.0.0`
- `workspace.write-text@1.0.0`
- `task-template.list@1.0.0`
- `task-template.create@1.0.0`
- `task-template.update@1.0.0`
- `task-template.remove@1.0.0`
- `render-style.list@1.0.0`
- `render-style.create@1.0.0`
- `render-style.update@1.0.0`
- `render-style.remove@1.0.0`
- `library.read@1.0.0`
- `library.draft-upsert@1.0.0`
- `library.change-request@1.0.0`

The exact sorted Skill set is the six media Skills plus:

- `configuration-management@1.0.0`
- `library-management@1.0.0`

Keep the CLI catalog/validator-only. Do not add execution, shell, Provider, Pipeline, arbitrary filesystem, or mutation authority.

### 2. Every accepted Skill is executable

There is a known schema/test contradiction: `SkillManifestV1.execution` and the parsed schema currently make execution optional while the existing registry test requires it. Resolve toward the ideal Agent-native system:

- Make `execution` required in the TypeScript interface and Zod schema.
- TDD-update every test fixture that represents a valid Skill; manifests without execution must fail.
- Add a reviewed `execution` policy to `resources/skills/library-management.v1.json`:
  - allowed commands: `library.read`, `library.draft-upsert`, `library.change-request`, all `1.0.0`;
  - completion artifact: `configuration-receipt`;
  - worker role: `library-management-worker`;
  - bounded turns/retries consistent with configuration-management.
- Strengthen `scripts/compile-agent-skills.mjs` so every reviewed Skill's execution command set, completion artifact, worker role, max turns, and max retries are checked against the reviewed catalog. Media Skills must retain pipeline-task completion and workspace/pipeline execution commands; configuration/library Skills must retain configuration-receipt.
- Preserve data-only manifests: no code/script/entrypoint and no automatic activation.

Do not require `execution.allowed_commands` to equal `allowed_tools`: Tool metadata and Agent command authority are intentionally distinct for media Skills.

### 3. Honest architecture documentation

Update `docs/agent-planning.md` and the concise README section to document:

- Direct/manual and Agent as peer generation entrances converging on the deterministic Pipeline.
- Eight executable Skills and fifteen CLI-visible commands.
- Five configuration resource families: task templates, render styles, Memory, Knowledge, Skills.
- One Utility-owned configuration service shared by manual RPC and Agent commands.
- Proposal-before-effect: bounded snapshot -> exact typed DAG -> digest-bound approval -> deterministic manager/workers.
- Approval matrix: reads inside grant; creates/updates/removes/draft writes require exact root approval; library activate/disable/delete/restore remains a change request requiring explicit human handling.
- Durable AgentRun snapshots are stored before observable events; terminal/awaiting states persist even without events.
- Automatic settlement requires two distinct successful runs with the same trusted structural facts; only Memory may become active; Knowledge remains disabled and Skill remains draft/declarative; no prompt/content/secret/path/raw command input retention.
- File commands remain confined to the run workspace.
- Pipeline nodes remain internal unless they have a stable standalone schema and owned application port.
- The configuration Agent is composed in Utility but there is no new conversational settings IPC/UI in this increment; do not claim arbitrary workflow synthesis, mid-run approval resume, auto-activation, or independent mutation ownership.

Update the plan/ledger only after evidence is green.

### 4. Release metadata and verification

- Regenerate repository-owned `resources/third-party/release/third-party.cdx.json` with `pnpm supply-chain:update`, then run `pnpm supply-chain:check`.
- Run focused tests for agent-execution CLI/contracts/sedimentation, Skills, Tools, application/library/configuration Desktop suites affected by this increment.
- Run `CI=1 pnpm typecheck`, `CI=1 pnpm agent-skills:check`, `pnpm templates:check`, and `pnpm workflow:compile:check`.
- Run the full Vitest suite if the environment permits. If a failure is demonstrably environmental, isolate and record it; do not call the full suite green. The previously known missing-execution Skill test must be fixed, not waived.
- Run `git diff --check` against the Task 6 final head.

## TDD and review discipline

1. Read the applicable TDD, verification, and implementation-plan skills before work.
2. Commit tests that expose the CLI and required-execution gaps before production changes, or record exact RED commands/output in the report.
3. Make the smallest production changes that close those gaps.
4. Self-review the final diff, then write `.superpowers/sdd/2026-08-20-agent-configuration-capabilities/task-7-report.md` with RED/GREEN evidence, commands, changed files, and any environment limitation.
5. Commit implementation and report separately; leave the worktree clean for independent final review.

## Non-goals

- No new conversational settings IPC or UI.
- No arbitrary node execution or unreviewed workflow synthesis.
- No CLI execution/mutation surface.
- No Provider/session/filesystem authority in planning models.
- No auto-activation of Knowledge or Skills.
- No compatibility shim for execution-optional Skill manifests.
