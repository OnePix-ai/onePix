# onePix existing-entry creation integration

> Execute after the reviewed creator runner interfaces are available. This plan is P1c and the shared desktop/CLI entry portion of the approved v0.7 upgrade; it does not replace the resource, file, browser or media phases.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, especially sections 5.1, 12.7, 14 and acceptance 4–5, 14–18.

**Goal:** Route the existing one-click form, approved-plan flow and optional interactive conversation through shared creation work/receipts while preserving navigation, page geometry and existing short paths.

## Global constraints

- Keep existing `NewTaskWorkspace` / `TaskWorkspace` surfaces and manual/Agent switch, settings disclosure, task list, plan review, result preview and file panel. Preserve the styles, knowledge, memory and skills page entries. No new mandatory setup page, workflow wizard or replacement navigation.
- One-click submits current form input directly and runs to a result without a plan or stage approval. Plan mode displays/edits/approves a stored plan once, then runs continuously within that exact approval. Interactive mode alone pauses for exact-version stage reviews unless the user authorizes an automatic interval.
- All three use the same CreationDocument and application session/operation services. Initial UI entry kind is metadata, not execution authority or a restriction preventing later conversation/mode changes.
- Model output cannot approve a plan, confirm a review or change policy. Trusted UI/user intent must resolve against stored current revisions. Renderer cannot submit fabricated approval grants, access Node/FFmpeg/provider secrets or execute arbitrary IPC.
- Current work, stage, policy and confirmation come only from the application service. Creator journal provides conversation/decision/action history; task list and page status are projections. Remove old planner-only runtime routing when replacing it; no competing old/new execution switch.
- Media starts are not media completion. Preserve pipeline task ID as the original operation receipt, observe its outcome and admit verified artifact refs before marking work complete or previewing a result.
- Preserve user source files and generated media. Archive incompatible task state without deleting it or resuming an old runtime. No real user directories are test fixtures.

## Inspected starting points

- `TaskWorkspace.tsx` already switches `creationSurface` between `agent` and `direct` and renders QuickCreateForm / existing Agent composer in the same region.
- `NewTaskWorkspace.tsx` keeps project/output/title inside existing settings disclosure. Its scoped API currently creates a manual session, calls `api.task.start`, then links the run in a separate renderer operation.
- `UtilityTaskSessionService.send/generate` currently route only kind=agent through the old conversation decision adapter. Manual versus Agent kind also affects cancellation and mutable fields; these restrictions cannot own the new three-policy runtime.
- `AgentTaskConversation.tsx` already renders messages, process disclosures, linked plan review and composer. Add stage artifact/review cards in that transcript and use existing preview surfaces.
- `packages/contracts/src/task-session.ts` and Main/preload/Utility task-session adapters expose typed explicit channels. Extend that boundary rather than adding unrestricted IPC.
- `scripts/onepix-agent.mjs` currently calls an Agent CLI supporting capabilities and validate only. Actual create/continue/edit/review/export execution remains to be implemented against the same engine.
- Existing direct/planning desktop evidence lives in `tests/e2e/quick-create.electron.spec.ts` and `agent-planning.electron.spec.ts`; the direct fixture already records actual task starts, provider selections, action visibility, clipped controls and output-region layout. Extend these behaviors instead of substituting a new disconnected demo.
- Existing renderer checks include `new-task-workspace.test.tsx`, `task-session-route.test.tsx`, `agent-planning-connected.integration.test.tsx`, `task-conversation-turns.test.ts`, four resource workbench tests, and the real `renderer-layout.electron.spec.ts`. These identify useful entry/region assertions, not an already executed baseline verification for this upgrade.

## Task 1: Current-work entry contract and projection

**Files:** `packages/contracts/src/task-session.ts`, narrow exports, domain task-session metadata only where necessary, focused contract/projection tests; a pure projection module in application/execution according to existing dependency direction.

Add typed user commands for policy selection, exact stage confirmation, work edit/undo/redo and continuation. Include task identity, operation ID, aggregate expected revision and exact document/review revision where required. A policy request expresses requested mode/interval; the trusted handler resolves real submitted input or plan approval evidence and never accepts an arbitrary grant object.

Expose current creation identity/revision, stage/phase, pending review, available artifact previews, mode and recoverable status in existing task details. Plan approval, stage review and operation uncertainty have distinct states and labels. Do not serialize provider receipts, credentials or raw internal paths into renderer views. Project journal entries into safe message/process/artifact cards with stable event IDs; no duplicate mutable chat transcript.

Tests reject stale review/policy edits and fake grant fields, preserve exact artifact revisions, and demonstrate that an originating manual task can later use interactive creation without changing task identity. Keep strict schema versioning; no silent parser fallback to an incompatible task format.

## Task 2: Trusted three-path controller and desktop composition

**Files:** shared pure controller in `packages/agent-execution`, actual factory/composition in existing runtime adapters, desktop `utility/task-session/service.ts`, host and runtime wiring; direct controller/Utility integration tests.

Consume the actual reviewed runner/journal/session/operation interfaces. Centralize create, send/continue, plan approval, stage confirmation, policy switch, edit, undo/redo, cancel and recovery. The desktop task service becomes an adapter/projection around these commands instead of maintaining a second conversation state machine.

For direct generation, atomically establish the creation session and submitted-input evidence before media dispatch. Remove reliance on the renderer's start-then-link sequence as the only ownership record. Existing task.start/direct pipeline entry points must route through the shared work controller, including other existing direct creation forms; they may remain typed facades for their current callers. Returned task IDs and current preview contracts remain usable.

For plan execution, resolve the stored plan and exact input revision at approval time. Run the existing full pipeline within that grant, persist its receipt and verified final work. Do not regenerate an approved plan or introduce stage confirmation prompts. For interactive work, use the creator loop and its actual stage previews; feedback invalidates the pending version, and confirmation names exactly the displayed revision.

Switch only future progression in the same session, preserving artifacts, operation records, approved plan and real historical confirmations. An unapproved plan remains unapproved after a mode switch. Recovery must examine the journal and original operations before any new side effect. Generation provider adapters bind request payload/digest, original pipeline/provider receipt and document/resource versions; cancellation may leave a late candidate and cannot report success prematurely.

Tests execute the real shared services with durable stores and counting model/media ports: direct with zero plan/review gates; approved plan with exactly one real approval and no stage gates; three feedback rounds; stale confirmations; policy switches retaining digests; restart without duplicate submission; unknown outcomes with preserved costs. These establish controller behavior, not full media or UI completion.

## Task 3: Existing page and typed bridge integration

**Files:** task-session contracts, Main handlers/client, preload API, Utility host; existing NewTaskWorkspace/TaskWorkspace/composer/conversation/plan-review/preview components and localization; scoped renderer/IPC/E2E tests.

Preserve current structural classes, primary regions and the manual/Agent surface switch. Keep one-click and plan actions in their existing locations. Offer optional staged collaboration within the existing Agent controls/settings, with a compact policy control; do not replace the page with a three-step selector.

Render script/storyboard/research/asset/rough-cut cards at the corresponding assistant reply. Use existing media preview and file-panel bindings, with safe text rendering and application-resolved media references. The current review card owns feedback and confirm/continue actions; only show confirmation for the active exact revision. Historical cards remain inspectable but cannot accidentally confirm the current stage. Result preview and export select the same immutable revision.

Refresh through existing subscriptions after work/resource changes, cancellation and restart. Pending state survives navigation. Surface unsupported capability and unknown-result status with the affected step and retained artifacts. Do not advertise controls whose actual kernel/tool path is still unconnected; all interactive preview/export paths must be connected before this task is accepted.

Tests assert the same main regions and action locations, keyboard/accessibility behavior, no extra mandatory direct/plan steps, correct inline previews, and separate plan/stage confirmation requests. Add a focused end-to-end exercise for all three workflows using the real desktop controller and deterministic fixtures. Final layout checks compare the unchanged structural baseline and actual rendered UI, not merely a screenshot count.

## Task 4: Shared CLI execution and safe state retirement

**Files:** `packages/agent-execution/src/cli.ts`, `scripts/onepix-agent.mjs`, shared runtime composition, guarded persistence retirement adapter, focused CLI/restart/retirement tests.

Expose create, inspect, continue, edit, confirm-review, select-policy, cancel and export commands through the same pure controller. Capabilities are derived from the actual runtime registrations, not the current hardcoded catalog. Keep all input parsing bounded and strict; profile/workspace selection resolves the same authority and resource rules as desktop. Unsupported browser/model/media capabilities are explicit and retain current work; there is no alternate planner-only fallback engine.

On incompatible state, preserve an original backup and archive affected task records without touching user media/source files. Record the archive location and reason; do not auto-resume a pre-upgrade unfinished operation through old code. Existing media can be imported using normal scoped artifact import. Make retirement itself recoverable/idempotent and distinguish malformed/corrupt data from a missing state. Test in isolated temp roots only.

CLI tests must execute actual commands through real session/journal persistence and the same controller as desktop, including resumed stage review and a generated local fixture result. Validate Node entrypoint/build execution rather than only invoking a function under Vitest. No paid provider requests are required.

## Completion evidence

- [ ] Tasks 1–4 implemented and independently reviewed.
- [ ] Direct, approved-plan and interactive paths produce real inspectable artifacts in existing desktop entry points.
- [ ] Same task policy switching and restart preserve original artifacts/receipts and exact approvals.
- [ ] Desktop/CLI share execution engine and state; incompatible state retirement preserves source/media.
- [ ] Layout/navigation and required action count are directly compared to the current baseline.
- [ ] Full media composition, resource lifecycle and file/browser requirements remain linked to their owning master-plan phases; no substitution of UI fixtures for those outcomes.
- [ ] Run final applicable task verification after all integrated changes, including verifier-required escalation.
