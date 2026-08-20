# SDD ledger — plan: docs/superpowers/plans/2026-08-20-agent-configuration-capabilities.md

## Pre-flight interface scan

| Task(s) | Producer → consumer / internal check | Finding and ruling |
| --- | --- | --- |
| 1 | `createConfigurationToolDefinitions` → Task 2 adapter and Task 3 composition | `RenderStyleServiceCatalogV1` currently lives in Desktop Main and cannot be imported by `@onepix/tools`. Ruling: Task 1 defines an equivalent narrow `AgentRenderStyleCatalogV1` from domain/catalog summary types; the Utility adapter maps the authoritative service output. Cost if wrong: one explicit mapping must change if the manual service catalog evolves. |
| 2 | adapted `AgentCommandDefinition[]` → Task 3 catalog and Task 4 capability runner | Clean. The adapter rejects `unsafe` idempotency and does not synthesize media/use-case capabilities. |
| 3 | authoritative services and command catalog → manual and Agent callers | The original file list would have instantiated writable services in both Main and Utility, while repository locks are process-local. Ruling: move pure orchestration into `@onepix/application`, construct one writable instance in Utility, and make Main manual IPC a strict Utility RPC client. Cost if wrong: broader contracts/client churn; benefit is one actual mutation boundary without cross-process lost updates. |
| 4 | registered configuration commands → callable behavior | Registry wiring alone is inert, and allowing a model to choose mutation inputs after broad approval is unsafe. Ruling: use proposal-before-effect. A no-authority model turn produces an exact typed DAG from bounded snapshots; root approval binds its digest; deterministic manager/child workers execute the frozen commands. Cost if wrong: one extra plan contract, but no unavailable or over-authorized Agent CRUD claim. |
| 4 + 5 | capability runner construction → required run store | Sequential overlap is intentional: Task 4 initially composes the runner with an in-memory port; Task 5 makes persistence required and adds the Desktop atomic store. |
| 5 | durable `AgentRunStorePort` → Task 6 completed-run settlement | Clean. Store-first persistence is required even when no public event sink exists. |
| 6 | run learning context → evidence extraction | Current run observations do not persist command inputs, so template/style references are unavailable. Ruling: add strict structural `learning_context` to `AgentRunRequestV1`, populated from the already validated media request or approved configuration plan; never mine arbitrary observations. Cost if wrong: schema fixture churn, but avoids retaining prompts or raw command payloads. |
| 6 + 7 | settlement behavior → documentation/CLI | Clean. CLI remains catalog/validator only and does not execute mutations. |
| 1 | own tests against implementation | Clean after the catalog-type ruling; strict schemas and real in-memory port behavior match the code requested. |
| 1 + 2 | Tool execution cancellation → configuration management port | `ToolContext` exposes the repository-owned `ToolCancellationToken`, not a native `AbortSignal`. Ruling: the Task 1 port accepts that token, and the Task 2 command adapter derives it from the orchestrator signal. Desktop service adapters check it at mutation boundaries. Cost if wrong: a future richer cancellation bridge can be added without changing Tool schemas. |
| 2 | own tests against implementation | Clean. Tool context compatibility is explicitly bounded to configuration/library Tools. |
| 3 | own tests against implementation | The phrase “same service adapters” is ambiguous without extraction. Resolved by the Task 3 sharing ruling above. |
| 4 | own tests against implementation | Exact-plan digest/approval and actual child-worker command invocation are separately testable with an in-memory run store. |
| 5 | own tests against implementation | Clean. Atomic Desktop store and orchestrator ordering are separately testable. |
| 6 | own tests against implementation | Clean after the learning-context ruling. Knowledge/Skill remain draft-only. |
| 7 | own checks against docs and release artifacts | Clean. Full verification remains the final gate, not a substitute for focused task evidence. |

Task 1 Ruling: define `AgentRenderStyleCatalogV1` in `@onepix/tools` instead of importing a Desktop Main type — package layering forbids the latter — cost if wrong: a future service catalog change needs an explicit adapter update.
Task 1 Ruling: use `ToolCancellationToken` at the Tool/port boundary because that is the current application abstraction; Task 2 will adapt the orchestrator `AbortSignal` — cost if wrong: later service adapters may gain a richer bridge.
Task 3 Ruling: centralize the writable task-template/render-style services in Utility and proxy manual Main IPC to them; process-local repository locks make dual writers unsafe — cost if wrong: contracts/client churn.
Task 4 Ruling: use exact proposal-before-effect plans rather than post-approval model improvisation; prove the approved catalog is actually callable by child workers — cost if wrong: an additional plan contract and digest.
Task 6 Ruling: add strict structural `learning_context` to AgentRun requests rather than retaining arbitrary command inputs — cost if wrong: AgentRun fixture/schema migration work.

## Task status

- [x] Task 1 — typed task-template/render-style Tools. Implementer report: `task-1-report.md`; independent review: APPROVED; final head `03ca414`.
- [x] Task 2 — closed Tool-to-Agent command adapter. Implementer report: `task-2-report.md`; independent review: APPROVED; final head `38ec278`.
- [x] Task 3 — centralized authoritative services and command composition. Implementer report: `task-3-report.md`; independent review: APPROVED; final head `77a63f4`.
- [x] Task 4 — exact model proposal and manager/worker capability execution. Implementer report: `task-4-report.md`; independent review: APPROVED; final head `9f0992e`.
- [x] Task 5 — durable AgentRun snapshots. Implementer report: `task-5-report.md`; independent review: APPROVED after three review fixes; final head `d54c1a9`.
- [x] Task 6 — evidence-driven automatic settlement. Final implementation/report head `0f9b1071`; independent review approval `b325ed7`.
- [ ] Task 7 — CLI, executable Skill policies, documentation, SBOM, and verification implemented. Focused suites: 322/322; typecheck, Skill compiler, SBOM check, templates, workflow compiler, and diff check passed. All paired workflow compiler/import scripts now opt into Node's required TypeScript transform mode (with its experimental warning). Full Vitest was run and failed 252/8310 before the final two fixture-only repairs; a subsequent JSON rerun was interrupted at the four-minute watchdog before output. Isolated root causes are recorded in `task-7-report.md`, so it is not green. Implementation verification/report are pending independent review; no final Task 7 head is recorded.
