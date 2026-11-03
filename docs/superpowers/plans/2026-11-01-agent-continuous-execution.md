# Agent Continuous Execution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Continue recoverable Agent steps without weakening validation, original-operation ownership or task budgets.

**Architecture:** Normalize model presentation at the adapter boundary, compile bounded document-section proposals into the canonical document, expose precise finite validation feedback, and preserve correction episodes in the existing journal. Independent provider/diagnostic investigations may run in parallel; core runner changes are integrated sequentially.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod, existing Agent SDK and local Vitest fixtures.

**Spec:** `docs/superpowers/specs/2026-11-01-agent-continuous-execution-design.md`

## Global Constraints

- JSON task artifacts remain the source of truth; preserve source files and generated media.
- Keep permission, cumulative model/tool/time/cost limits, cancellation and unknown-operation fences.
- No parallel product runtimes, unsolicited page changes, paid requests, or full verification gates.

## Review Focus

- A persisted correction cannot be starved by an earlier diagnostic turn, or revived against a changed user/work context.
- Partial model documents must retain omitted resources, media and locked content; conflicting identities and malformed sections still fail.
- Feedback must identify nested fields through schema references without echoing untrusted keys or rejected content.
- Presentation normalization must not accept multiple values, prose, duplicate keys, prototype keys, refusals or truncated output.
- Restart/cancellation cannot repeat an unknown write or reset total budgets; unavailable copied media must never be claimed usable.

### Task 1: Precise validation feedback

**Files:** domain creation validation and focused tests; new runtime diagnostic-path helper and tests. Root integrates the helper into `packages/agent-runtime/src/creation-adapter.ts`.

**Interface:** `creationOutputDiagnosticIssues(schema: unknown, issues: readonly z.ZodIssue[]): CreationOutputDiagnostic["issues"]` returns bounded schema-owned paths and finite constraint codes only.

- [x] Reproduce generic `document` diagnostics for nested constraints and referenced schemas.
- [x] Add finite codes/paths without changing acceptance rules; test literal failures and data-redaction boundaries.
- [x] Run the directly affected domain/runtime regressions.

### Task 2: Provider JSON presentation

**Files:** provider JSON text decoder and its existing Token Plan/general LLM consumers and focused tests.

- [x] Reproduce rejection of a sole complete JSON fence/BOM in completed assistant JSON text.
- [x] Normalize that presentation before the same bounded strict parser; preserve all wire termination and authority checks.
- [x] Verify positive variants and ambiguous/malicious/truncated negative cases at public adapter boundaries.

### Task 3: Incremental document proposals and context

**Files:** `creation-adapter.ts`, a focused model-proposal module if needed, and adapter tests. Audit context metrics and typed adopted-media paths before making changes there.

- [x] Reproduce an omitted unchanged document section failing despite a valid requested edit.
- [x] Advertise typed section changes, compile against the exact current host document, derive revision/identity, and validate the full canonical result.
- [x] Test preserved refs/resources, wrong identities, invalid cross-field combinations, all work kinds, and context-size/authority boundaries.
- [x] Address only demonstrated context duplication or typed-media gaps found by the audit and add their direct regressions.

### Task 4: Continuous recovery scheduling

**Files:** `creation-runner.ts`, `creation-recovery.ts`, and direct tests.

- [x] Reproduce tool rejection → schema read → queued format correction pausing before the correction runs.
- [x] Allow only the exact persisted bounded correction within its logical attempt; preserve failure, budget, repeated-success and uncertain-outcome stops.
- [x] Cover restart, stale user/context/lane, zero recovery allowance, total-call/time limits and a corrected decision advancing work.

### Task 5: Integration and delivery

- [x] Run focused cross-layer regressions after the final edit; run relevant type/build validation if the integrated contracts warrant it.
- [x] Review the final diff and targeted verification evidence; report omitted checks and limits.
- [x] Commit, merge latest main, verify the merged tree, push and confirm the remote commit under the user's standing authorization.

## Development verification

Focused domain/provider regressions passed (418 tests); adapter, finite diagnostics, recovery projection and journal contracts passed. The final runner boundary selection passed 16 tests, covering exact queued correction, restart, stale context, original budgets and cancellation. The final media/authority selection passed 41 tests. Public task-entry cases passed for original image/package crash recovery, malformed-image continuation, and both protected asset variants; adoption executed once in each recovery case. The actual caption-only styled composition regression passed.

Final `pnpm typecheck`, `pnpm run build` (including 18 generated JavaScript checks), and `git diff --check` passed. A fresh review found two derivation recovery/error-classification defects; both were corrected and re-reviewed. Obsolete direct assertions were first reproduced on clean main and replaced with current product behavior checks.

Full suites, E2E, release/evidence gates and paid/live provider calls were omitted: this is scoped development verification, not Candidate or trusted release evidence. Delivery follows the user's standing instruction to commit, merge main, and push; final remote identity is recorded in the task result.
