# onePix interactive creation implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Implement the approved v0.7 design through P0–P4, preserving the existing navigation and the direct and plan-review workflows while adding editable, recoverable interactive creation and autonomous scoped resource/file/research tools.

**Architecture:** A versioned JSON creation document is the current work authority. Application-owned commands, transactions, review policies and operation receipts sit above the existing deterministic media kernel. Renderer surfaces remain in their current locations; reusable typed ports connect the desktop and CLI to the same engine.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod, Vitest, Electron/React adapters, existing Provider and FFmpeg adapters.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md` (v0.7). The complete spec, including resource lifecycle section 12.10 and all acceptance scenarios in section 15, remains the completion boundary.

## Global Constraints

- Product name `onePix`, Chinese name `一素`, npm scope `@onepix/*`.
- Preserve existing page navigation, layout, default entries and short operation paths; styles, knowledge, memory, skills and settings retain their locations.
- Keep one-click direct generation and approved-plan continuous execution. Interactive stage review is an additional execution policy, not a replacement.
- Domain, application, pipeline, model-port and Agent contracts have no Electron, React, SDK or concrete-storage dependencies.
- Renderer has no Node.js, arbitrary IPC, secrets, FFmpeg or unrestricted filesystem access.
- Agent tools and skills cannot bypass the deterministic media kernel.
- JSON work, immutable artifact revisions and operation records are authoritative; caches and indexes are rebuildable.
- Built-in resource identities and content are immutable. Relevant custom project/global resources, including custom defaults, support autonomous AI CRUD, validation and activation without routine human approval.
- Internal schemas and obsolete implementation behavior may be replaced directly. Preserve user source files and generated media; outside-repository legacy sources remain read-only.
- Test-first runtime changes: focused failing test, implementation, direct regression. Run `pnpm verify:task` once after the final integrated code change for the authorized upgrade task; a later code change invalidates that result. Internal module increments retain direct test/review evidence but do not claim aggregate acceptance. No release/packaging/performance gates unless required by actual changes or verifier escalation.

## Execution and evidence

Current workspace is an existing externally managed linked worktree at `/Users/wangyl/.codex/worktrees/90d9/onePix`, detached at the design baseline. Keep work in it. Track per-task changes, tests, reviews, remaining work and decisions in this plan's SDD ledger. Do not mark the whole upgrade complete after a foundation increment.

Each phase receives a focused implementation plan with concrete interfaces, files and failing scenarios before editing that subsystem. The P0 plan is `2026-09-07-creation-foundation.md`. Subsequent plans build on the actual reviewed exported interfaces instead of inventing a second authority.

Current focused plans: `2026-09-07-creation-foundation.md`, `2026-09-07-creation-session-engine.md`, `2026-09-07-creation-agent-loop.md`, `2026-09-07-creation-audio-editing.md`, `2026-09-07-creation-entry-integration.md`, `2026-09-07-creation-resource-integration.md`, `2026-09-07-creation-asset-reference-resolution.md`, `2026-09-07-creation-media-timing.md`, and `2026-09-07-creation-timeline-composition.md`. Each has its own SDD ledger when execution starts. `2026-09-07-creation-media-integration-notes.md` contains inspected dependencies and proposed rules only; it is not an implemented media plan. `2026-09-07-agent-creation-acceptance.md` tracks remaining actual user evidence.

| Phase | Work and repository surfaces | Required evidence |
|---|---|---|
| P0 | `packages/domain/src/creation*.ts`; standard input/render/media compilation in `packages/application`, `packages/pipelines`, `packages/media`, desktop standard services | Strict work schemas, stable shot identity, frame-accurate output, title/size regression, edit locks and no-narration work; focused tests and task verification |
| P1a | `packages/application/src/creation/`, `packages/persistence/src/`, `packages/agent-contracts/src/creation*.ts` | JSON atomic commit/CAS, operation receipts, unknown-provider outcome reconciliation, immutable versions, stage confirmation, restart and undo |
| P1b | `packages/agent-runtime`, `packages/agent-execution`, desktop `utility/task-session` composition | Tool/result loop with common JSON/native semantics, budget/scope enforcement, revision-specific stage review, resource changes consumed on every safe decision |
| P1c | Existing `NewTaskWorkspace`, `QuickCreateForm`, `AgentPlanReview`, conversation/preview panels; `packages/contracts`, preload and CLI | Three creation policies using shared work and media engine, no added mandatory steps to existing flows, inline artifact previews, switch policy without regenerating completed media |
| P1d | `packages/library-management`, `packages/tools`, desktop library/render-style adapters | Four resource kinds discoverable/readable/writable at all stages, built-in protection, custom defaults editable, pagination, recoverable deletion, idempotent receipts and revision conflicts |
| P2a | Existing project-file service, workspace commands, resource imports, context service | Scoped list/stat/search/read/write/patch/mkdir/copy/move/trash/restore/import/export, stale-read conflict protection, no cross-project traversal, index and UI refresh |
| P2b | `packages/research`, browser host in Main, research tools and provenance | Search and dynamic browser observation/click/fill/scroll/screenshot/download; isolated scope and login handoff; imported media and cited research usable later in the same work |
| P3a | Timeline compiler and registered media pipelines, visual/speech/provider ports | Mixed image/video shots, motion strategy, trims/transitions, independent voice/music/source sound, optional narration, continuity inputs; no static-image success for unmet dynamic constraints |
| P3b | Work edit commands, current artifact/shot cards and preview | Reorder/trim/change subtitles/select candidates/lock voice/undo; local invalidation and bounded regeneration; preview/export use same timeline revision |
| P3c | Quality checks and repair commands | ffprobe output resolution/fps/duration, text bounds and actual titles, explicit unperformed model checks; targeted repair keeps unrelated artifacts |
| P4 | Existing style/knowledge/memory/skill pages and shared context/resource adapters | Visual rules instead of mandatory full-film templates, sourced/chunked knowledge, scoped evidence-based memory, progressive Skill Bundle V2 loading/validation and self-maintenance; changes reflected in same pages |
| Final | Integration fixtures, desktop/CLI tests, relevant UI and media checks | Every section 15 scenario plus section 12.10 resource acceptance has direct evidence; execute task verifier, review diff, document executed/omitted checks and remaining external evidence honestly |

## Requirement audit map

The final audit must inspect the current implementation and recorded results, not count completed checkboxes alone.

| Spec acceptance | Implementation phases |
|---|---|
| 1–2 project/global awareness and directory isolation | P1b, P2a |
| 3 research/browser/download previews | P2b, P1c |
| 4 revision-specific multi-round stage reviews | P1a–P1c |
| 5 restart without duplicate paid generation | P1a, P1b, P3a |
| 6 local shot replacement and bounded cost | P0, P1a, P3b |
| 7 file changes and trash restoration | P2a |
| 8 actual dynamic-shot fulfillment | P3a, P3c |
| 9 output size/fps/duration/title | P0, P3a, P3c |
| 10 unavailable capability and unknown outcomes | P1a, P1b, P2b, P3a |
| 11 stable identity, locks and undo | P0, P1a, P3b |
| 12 optional narration and protected sound | P0, P3a, P3b |
| 13 explicit broken refs and preview/export identity | P0, P3a, P3c |
| 14 non-destructive state retirement and shared desktop/CLI engine | P1a, P1c, Final |
| 15–18 preserved direct/plan flows, policy switching and layout | P1a–P1c, Final |
| 12.10 four-resource lifecycle and full-run awareness | P1d, P1b, P4 |

## Completion checklist

- [ ] P0 foundation and current pipeline correctness
- [ ] P1 shared recoverable creation engine, three workflows and core resource access
- [ ] P2 scoped file work, autonomous research and browser actions
- [ ] P3 expressive media composition, direct editing and measured quality repair
- [ ] P4 four-resource integration and existing-page usability
- [ ] Complete requirement-by-requirement evidence audit and relevant verification
