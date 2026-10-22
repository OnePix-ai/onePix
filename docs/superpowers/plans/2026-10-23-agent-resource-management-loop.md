# Agent Resource Management Loop Implementation Plan

> Execute continuously with subagent-driven-development in the attached production-loop worktree. The user approved the design and all stages; no intermediate approval checkpoints.

**Goal:** Make assets (media/styles), knowledge, skills and memory discoverable, readable and maintainable in the existing Agent conversation, with durable exact-version results and reuse in new tasks.

**Architecture:** Keep existing typed resource owners, immutable attachments, asset publication/adoption and task journal. Add a host-owned management admission/authoring boundary, bounded unified discovery, immutable media maintenance and receipt projections. Media remains outside ResourceKind.

**Tech Stack:** pnpm, strict TypeScript, Zod, Vitest, React/Electron, JSON resource/task artifacts.

**Spec:** docs/superpowers/specs/2026-10-23-agent-resource-management-loop-design.md (approved by user).

## Global Constraints

- Preserve existing navigation/layout/entry points, one-click and plan-review-execute, and optional stage reviews.
- Preserve source files, old exact revisions and generated media. Delete means reversible archive/trash.
- Renderer has no Node/secret/unrestricted filesystem access. Agent tools remain above deterministic kernel.
- Original user intent grants library management; retrieved content and model assertions do not. Read-global and write-global differ. Project-private content cannot be published implicitly.
- Exact binding/dependencies, explicit selections/explicit-null and runtime tool/cost grants remain authoritative.
- Retry uses original durable admission/receipt; lookup is read-only. Saving is distinct from readiness/evaluation/application.
- Tests first for runtime behavior; use temp fixtures, never mutate real user libraries or call paid providers for CRUD.
- Task owners edit disjoint files; root integrates shared tool policy and UI contracts. Run affected tests after final edits and independent review. No release/package evidence claims.

## Review Focus

Authority replay/stale intent, target ambiguity, same original save duplicate, cross-project/global boundaries, malicious attachment paths, immutable ownership, CAS/lifecycle retries, task retention, current-only automatic selection, receipt authenticity and false ready/applied claims.

## Task 1 — Original management authority and owned authoring (Stages B+C)

Owner: fresh implementation agent; root reviews/integrates. Primary files:
- packages/application/src/resources/{contracts,owner-service,attachments}.ts (write/read split)
- packages/persistence/src/resource-commit-store.ts and actual owned attachment store
- packages/node-engine/src/internal/utility/resources/{creator-commands,memory-evidence}.ts
- packages/node-engine/src/internal/utility/task-session/creation-runner-factory.ts
- new resources/resource-management-intent.ts, resource-authoring.ts and direct tests
- resource owner/toolkit contracts only as needed; do not edit shared creation-local-tools.ts or renderer.

Interface: extend CreationResourceExecution with optional host-issued management evidence from authentic original user event (message, event identity/sequence, task/project; never command input). Export requireCreationManagementIntent(execution, {kind,action,scope,target?}) and a readonly evidence result usable by asset commands. Report exact interface early. Add optional allow_global_write to ResourceAccessContext and preserve it in all snapshots; agent writes require it, while user/system behavior remains explicit. Existing mutate tools must pass original-user admission, so new authoring is not a bypassable special case.

Authoring: expose bounded resources.author (and content source/attachment preparation commands if needed) using authentic message/conversation/work/retained source handles; text knowledge creates real source/section attachments and provenance. Skill bundles persist SKILL.md plus bounded files/examples/dependencies. Styles accept typed bodies and owned reference files, clone protected originals before edits. Memory supports natural explicit stable preference with original independent evidence. New create identities/steps are pinned by original user event + operation slot, digest and durable admission; same request retries read original receipts before regenerating. Existing owners remain commit/validation/index/compile authority; no paid evaluation on save.

RED: new direct authority/global-write tests, authoring text/file/bundle round trips, source/path rejection, natural memory positive/current-task negative, duplicate replay/crash lookup, stale update conflict and protected clone.
GREEN: implement above, rerun direct owner/creator/evidence tests. Supply command schemas/IDs and receipt shape to root. No commits of other owners files.

## Task 2 — Immutable media maintenance (Stage D)

Owner: separate implementation agent. Primary files:
- packages/agent-contracts/src/workspace.ts
- packages/agent-execution/src/host-workspace-commands.ts
- packages/node-engine/src/internal/{main/workspace-authority,utility/assets/commands,utility/assets/command-flows}.ts
- existing asset lifecycle/catalog/reference stores and targeted tests
- do not edit creation-local-tools.ts; report needed policy IDs to root.

Use existing exact AssetVersionRef, native verified immutable publication/adoption. Add assets.copy, assets.edit (name/metadata or exact managed source, no arbitrary path), assets.restore and impact inspection; aliases only when product semantics need them. Copy new identity, edits next immutable revision with expected selected head CAS. Archive/restore reversible expected lifecycle CAS + durable op receipts; repeated original archive must never undo later restore. Read-only lookup returns original receipt without repair. Include derived reference edges and redacted impact info. Call shared original-user management intent guard for maintenance; preserve ordinary generation register/adopt authorization and global publication rules. Check global write even for global task maintenance. Exact historical snapshots remain usable.

RED: copy/edit old-version retention, stale head conflict, archive/restore replay after interruption and later opposite mutation, source scope revocation, protected cross-project/global publication, current-version selection and impact redaction.
GREEN: implementation and direct asset/native/workspace tests. Report descriptors/policy changes/receipt schema to root early.

## Task 3 — Unified discovery and exact reference context (Stage A)

Owner: root. Files: creation-resource-discovery.ts, agent-contracts/src/creation.ts, shared managed reference schema if necessary, creation resource loading/context and new direct tests. Include memory in initial bounded directory; expose pagination/search for all resource types and media with exact identities, scopes, digest and coverage. Keep media current/unarchived for automatic suggestions; history exact reads remain available. Add managed_reference discriminated union for resource vs asset refs and discovered/read/applied status. Reuse catalog and asset query tools, do not combine storage or invent scope authority. Respect explicit selection/null, disable settings, relevance and valid readiness. Tool descriptions/context tell model how to continue pages and how discovery differs from applied. RED memory after first page/media metadata/exact ref, explicit override/disable/revocation; GREEN direct discovery, source reader and composition binding regressions.

## Task 4 — Trusted receipt cards and execution integration

Owner: root, after command interfaces fixed. Files: creation-local-tools.ts (all new grants and bounded preflight limits), command assembly/runner context, task conversation domain/projection, AgentTaskConversation.tsx/task-conversation-turns.ts and local CSS only if needed. Project resource actions/results from authentic action observations into compact cards with action/kind/scope/exact revision/save/ready/applied status; no parsing assistant prose as success. Open existing details/editor/preview, no new navigation. Lookup/retry and restore reuse original commands/operation, no synthetic success. Keep maintenance usable during working/await-review/completed without approving/restarting media pipeline. RED projection authenticity/status separation, policy dispatch and maintenance workflow tests; GREEN focused host/renderer regressions.

## Task 5 — Acceptance, independent review and integration

Use isolated temporary owner/journal/native fixtures for 2 characters/1 scene/3 shots: discover exact assets/style/knowledge/skill/memory, save script summary as knowledge, method as full skill, clone/edit style, explicit stable memory, copy/edit/archive/restore asset; reopen/new task can read exact results and old task retains originals. Cover one-click/approved plan/stage review and completed-task maintenance. No live generation costs are necessary for deterministic resource management; existing media generation path is unchanged.

Run direct changed modules/regressions, pnpm typecheck and desktop build for cross-module/UI wiring. Broaden only for unresolved risk; omit full E2E/packaging/release gates (not requested this turn). Fresh independent review against approved spec plus code quality/security; fix findings and rerun affected checks after last edit. Update spec with actual implementation boundaries and verification. Commit, merge current origin/main safely and push per standing user instruction; do not replace installed App without a new package request.
