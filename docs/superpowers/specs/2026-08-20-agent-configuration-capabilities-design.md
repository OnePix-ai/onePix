# Agent Configuration Capabilities Design

**Date:** 2026-08-20

**Status:** Approved by the user's standing instruction to implement the recommended design without an additional confirmation pause

## Goal

Extend the onePix Agent-native generation system so task templates, render styles, Memory, Knowledge, and Skills are first-class Agent capabilities. An Agent can discover, inspect, create, update, and request removal of these resources through the same typed services used by manual configuration. Successful runs can also produce durable learning candidates without allowing a single model turn to silently pollute long-term state.

Direct creation and Agent creation remain peer entry points. Both converge on immutable typed Pipeline inputs. Configuration operations sit above the Pipeline kernel and cannot change an executing task's frozen request.

## Chosen Architecture

The implementation uses three layers:

1. **Authoritative services.** `TaskTemplateService`, `RenderStyleService`, and `LibraryManagementService` remain the only mutation boundaries. Repositories, compilers, materializers, and audit stores stay hidden behind them.
2. **Typed capability Tools.** Task-template and render-style Tools join the existing library Tools. Read operations are safe and approval-free. Create/update/remove operations are keyed local writes, revision-aware, and subject to the root approval grant plus the service's own policy.
3. **Agent command adapter.** A closed adapter converts validated onePix Tool definitions into `AgentCommandDefinition` values. The manager delegates only commands named by the selected Skill execution policy and root approval; workers receive no registry, filesystem, repository, or Provider authority beyond the specific command invocation.

A single generic `Record<string, unknown>` CRUD Tool is explicitly rejected. It would erase domain invariants, make approval policy ambiguous, and allow a model to smuggle executable or filesystem-shaped data across the boundary.

## Capability Matrix

| Capability | Read | Create | Update | Delete/disable | Automatic settlement |
| --- | --- | --- | --- | --- | --- |
| Task template | list/get | typed create | revisioned update | revisioned remove, approval required | usage evidence only |
| Render style | list/get | compile from trusted built-in | revisioned update | revisioned remove, approval required | usage evidence only |
| Memory | bounded list | Agent-created upsert | CAS upsert | disable/delete through library approval policy | may auto-publish after repeated evidence |
| Knowledge | bounded cited retrieval/list | collection/document draft upsert | CAS draft upsert | disable/delete through library approval policy | draft candidate only |
| Skill | manifest list | declarative draft upsert | CAS draft upsert | activation/disable/delete requires approval | draft candidate only; never auto-activate |

Packaged resources are immutable. A local override or disabled projection never mutates packaged bytes.

## Tool and Command Semantics

Task-template Tools are:

- `task-template.list@1.0.0`
- `task-template.create@1.0.0`
- `task-template.update@1.0.0`
- `task-template.remove@1.0.0`

Render-style Tools are:

- `render-style.list@1.0.0`
- `render-style.create@1.0.0`
- `render-style.update@1.0.0`
- `render-style.remove@1.0.0`

The existing library Tools remain:

- `library.read@1.0.0`
- `library.draft-upsert@1.0.0`
- `library.change-request@1.0.0`

Every Tool uses an existing strict domain input schema or a narrower wrapper. Lists are bounded. Mutations require an idempotency key and optimistic concurrency where a target already exists. The adapter rejects unsafe-idempotency Tools, unknown definition fields, mismatched task ownership, commands outside the Skill allowlist, commands outside the approval grant, and non-JSON observations before any effect.

## Main and Worker Agents

The main Agent owns planning, dependency ordering, approval binding, budget enforcement, and final artifact selection. A worker receives one task record, the selected Skill reference, a role, an allowlist, allocated workspace paths, and its current-attempt observations. It can either request one allowed command, complete with verifiable artifacts, or fail with a bounded code.

For an approved deterministic media request, a worker directly invokes `pipeline.execute`; another model turn would add no decision value. Configuration planning is deliberately proposal-before-effect: the model receives trusted bounded catalog snapshots and portable command schemas, then returns an exact typed command DAG with no mutation authority. The plan digest, exact commands, inputs, dependencies, and budget are reviewed and approved before execution. The main Agent schedules that frozen DAG; child workers execute one admitted command each. A stale catalog revision invalidates the proposal and requires re-planning instead of allowing a model to improvise after approval. The deterministic command registry—not the model—owns effects.

## AgentRun as JSON Source of Truth

Every transition persists a strict `AgentRunV1` snapshot before its public event is emitted. A run store is injected into the orchestrator. Desktop uses an atomic confined JSON store beneath the Agent root; tests use an in-memory implementation. Payloads and observations must be bounded JSON, task specifications must match the original request exactly, artifact identities are unique, and completed runs must have completed all tasks.

The first release resumes root-approved runs by replaying idempotent commands and the existing Pipeline cleanup protocol. Mid-run interactive approvals remain represented by `awaiting_approval` but are not advertised as resumable until a dedicated approval continuation API exists.

## Automatic Settlement

Automatic settlement is evidence-driven and two-phase:

1. A completed run emits a bounded `AgentLearningEvidenceV1` containing only approved structural facts: Pipeline kind, Skill reference, immutable template/style references, outcome, and source run ID. Raw prompts, Provider responses, credentials, URLs, local paths, and generated media are excluded.
2. A durable evidence store deduplicates by canonical digest and counts distinct successful run IDs.
3. At the configured threshold, the settlement service proposes a typed library mutation.
4. Repeated template/style usage may produce an active Memory preference. Knowledge and Skill output is always a draft. Skill activation, destructive changes, and packaged overrides remain human-approved.

Settlement is best-effort after run completion: a settlement failure records a bounded event but never changes the already completed media result. Replaying the same run is idempotent and cannot increment evidence twice.

## Error and Security Behavior

- Unknown resources and stale revisions return closed conflict/not-found results with no path leakage.
- A failed keyed effect is retryable only when the underlying boundary proves it did not commit or supplies its own durable retry receipt.
- Cancellation is checked before effect admission. Once a keyed effect returns a validated receipt, cancellation cannot erase that receipt and cause duplicate replay.
- Workspace writes remain confined and allocated; configuration Tools never receive filesystem paths.
- Root approval carries the exact bundle digest, budget, and approved command list into every command execution.
- The Renderer still has no Node, Provider secret, arbitrary IPC, or unrestricted filesystem access.

## Delivery Boundary

This increment delivers the typed Tool catalog, exact configuration-plan adapter, Skill authorization, manager/worker execution, durable run snapshots, and automatic settlement infrastructure with Desktop composition. Existing configuration workbenches remain manual surfaces over the same Utility-owned authoritative services. A conversational all-settings workbench can call the same proposal/approval/execution API later; it is not allowed to introduce a second mutation path.

## Verification

Focused tests cover strict Tool schemas, CRUD delegation, approval and revision denial, Tool-to-command context translation, allowlist enforcement, idempotency, cancellation receipts, run-store ordering, evidence deduplication, settlement thresholds, and never-auto-activate Skill policy. Integration tests compose real task-template, render-style, and library services. Full typecheck, supply-chain checks, the complete Vitest suite, package configuration, and release build gates must pass before completion.
