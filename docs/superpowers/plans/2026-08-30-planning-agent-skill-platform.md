# Planning Agent Skill Platform Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the approved two-layer planning Skill platform: typed onePix capabilities underneath composable text-first Skill Bundles, including workspace CRUD, network research, browser research, creative artifacts, restricted scripts, and user authoring.

**Architecture:** The implementation is split into five independently testable plans. Bundle V2 establishes the format and compatibility layer; workspace authoring establishes safe local capability; research orchestration establishes the onePix-owned model/command loop; web and browser plans add external evidence; script runtime and Workbench complete user-created text-plus-script-plus-CLI Skills. Each plan lands through TDD and preserves working V1 creation paths.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod 4.4.3, Vitest, React 19, Electron, OpenAI Agents SDK 0.13.5, QuickJS Emscripten 0.32.0.

**Spec:** `docs/superpowers/specs/2026-08-30-planning-agent-skill-bundle-research-design.md`

## Global Constraints

- Implement plans in dependency order; do not start a dependent plan while its prerequisite tests are failing.
- Use test-first development for every runtime behavior change.
- Keep V1 Skills and existing Direct/Agent video creation operational throughout migration.
- Models and Skill scripts receive no raw Electron, filesystem, Provider, credential, shell, or Pipeline authority.
- JSON task artifacts remain the first-release source of truth.
- After the final code change across all five plans, run `pnpm verify:task` exactly once.
- Do not run full release, packaging, performance, stability, or supply-chain evidence gates unless the task verifier escalates; run only the targeted package-resource and browser checks named by the plans.

---

## Dependency Order

```text
1. Skill Bundle V2 Foundation
       ├──> 2. Workspace Authoring Skill
       ├──> 3. Planning Research Orchestration
       └──> 5. Script Runtime And Workbench

2 + 3 ──> 4. Web And Browser Research Skills

1 + 2 + 3 + 4 ──> 5. Script Runtime And Workbench lifecycle integration
```

## Sub-plans

- [ ] **Plan 1: Skill Bundle V2 foundation**

  Execute `docs/superpowers/plans/2026-08-30-skill-bundle-v2-foundation.md`.

  Exit gate: V1 and V2 resolve together; reviewed compiled inventories pass `pnpm agent-skills:check`; Library persists immutable V2 bundles.

- [ ] **Plan 2: Confined workspace CRUD and supporting Skill**

  Execute `docs/superpowers/plans/2026-08-30-workspace-authoring-skill.md`.

  Exit gate: text files and directories support bounded create/read/update/move/delete below allocated prefixes; `workspace-authoring` is packaged and active.

- [ ] **Plan 3: Planning research orchestration and artifact chain**

  Execute `docs/superpowers/plans/2026-08-30-planning-research-orchestration.md`.

  Exit gate: onePix owns bounded multi-turn command execution; verified research, screenplay, shot, and generation artifacts feed the existing Plan Validator.

- [ ] **Plan 4: Default web and browser research Skills**

  Execute `docs/superpowers/plans/2026-08-30-web-and-browser-research-skills.md`.

  Exit gate: `web-research` returns normalized sources; `browser-research` navigates public HTTPS sources in an ephemeral isolated session; both integrate with planning activities and budgets.

- [ ] **Plan 5: Restricted scripts and Skill Workbench**

  Execute `docs/superpowers/plans/2026-08-30-skill-script-runtime-and-workbench.md`.

  Exit gate: users can create, validate, dry-run, version, activate, import, and export text-plus-script-plus-CLI Skills; scripts cannot access host authority.

## Specification Coverage Audit

| Specification requirement | Owning plan |
|---|---|
| V2 directory layout, strict machine authority, compilation, digests, V1 compatibility, packaging | Plan 1 |
| File and folder create/read/update/move/delete, allocations, approval, race and link safety | Plan 2 |
| Skill routing/composition, onePix-owned multi-turn loop, budgets, recovery, activity records | Plan 3 |
| Research dossier, creative brief, screenplay, shot plan, generation plan, provenance validation | Plan 3 |
| Provider-neutral search, normalized sources, default `web-research` | Plan 4 |
| Isolated HTTPS browser, SSRF/DNS checks, fixed extraction, default `browser-research` | Plan 4 |
| Restricted scripts, typed CLI broker, trust classes, immutable versions | Plan 5 |
| Skill Workbench authoring, permission review, validation, dry run, import/export, rollback | Plan 5 |
| Existing Pipeline authority, Renderer isolation, credentials, legacy boundary | Global constraints and focused tests in all plans |

## Final Verification

- [ ] Confirm every focused command in all five sub-plans passed after its final change.
- [ ] Run `git diff --check` and confirm no output.
- [ ] Run `pnpm verify:task` once and preserve its exact summary.
- [ ] If `verify:task` escalates, run only the requested additional checks and record their results.
- [ ] Review the complete diff for product naming, architecture dependency direction, Renderer isolation, credential secrecy, workspace confinement, browser SSRF controls, Skill trust, V1 compatibility, and packaged inventory exactness.
- [ ] Use `superpowers:requesting-code-review` before merge.
- [ ] Use `superpowers:finishing-a-development-branch` after review and passing verification; merge to `main`, update from remote without rewriting unrelated work, and push the requested branch state.
