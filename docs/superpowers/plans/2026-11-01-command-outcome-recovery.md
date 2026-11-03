# Command Outcome Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans inline; the user explicitly requested continuing the approved reliability design across other tools. No additional approval gate or UI redesign.

**Goal:** Extend truthful results and safe original-operation recovery beyond asset adoption to resource, workspace and other creator tools.

**Architecture:** Reuse the existing registry, owner receipts, journal-derived recovery counter and budgets. Add an optional synchronous owner status classifier to definitions; only a validated successful outer envelope may be classified, and explicit unknown/running/failed reconciliations cannot be upgraded. A known uncertain fresh keyed result may inspect its original receipt once, never dispatch again. Do not infer failure from arbitrary output text or an absent/corrupt record.

**Tech Stack:** pnpm, strict TypeScript, Zod, Vitest, existing JSON owners.

**Spec:** `docs/superpowers/specs/2026-10-28-materials-workbench-and-agent-recovery-design.md`, section 7; user-approved November 1 extension.

## Global Constraints

- No UI/layout, workflow confirmation, provider execution or budget changes.
- No new runtime or storage tree; preserve sources/media and exact original IDs.
- Typed owner results may classify terminal failure; uncertainty remains unknown/running until original evidence proves otherwise.
- Read-only lookup cannot create, quarantine, repair, execute, or publish. Source diagnostic reads may only use existing owner authority.
- Only affected unit/native functional regressions, types and relevant build checks. No paid model calls or full gates.

## Review Focus

- Resource content containing error-like text is data; only the formal owner envelope controls status.
- Pending commits/projections and unreadable receipts must never become ordinary retryable failures.
- Returned scope/protection denials stop recovery; version conflicts may allow bounded correction within the original grant.
- Restart, cancellation and changed input must not execute an original keyed effect twice.
- Research and paid generation retain their existing original-operation protocols.

### Task 1: Registry status contract

**Files:** `packages/agent-execution/src/command-registry.ts`, `packages/agent-execution/test/command-registry.test.ts`.
**Interface:** Optional `outcomeStatus(output)` returns a validated reconciliation status after output-schema validation. Apply consistently to fresh results and succeeded lookup/reconciliation envelopes. Preserve explicit non-success envelopes. For a fresh unknown keyed result inspect original read-only lookup once, without execute/reconcile fallback.

- [x] Write and observe failing tests for opt-in classification, unclassified error-like data, explicit unknown preservation, invalid classifiers, and lost-result lookup without repeated effects.
- [x] Implement the smallest shared boundary and run the registry regressions.

### Task 2: Resource owners and bounded recovery

**Files:** resource Agent adapter, creator resource commands, recovery tracker, their direct tests.
**Interface:** Formal ResourceResult errors become failed except recovery_required (unknown); unsettled successful writes remain running. Resource author rejection becomes failed; saved pending settlement remains running; a superseded settlement retains the successful historical save without overwriting its successor. Skill trial/proof finite failures use failed and pending uses running. Read-only status/discovery remains informative.

- [x] Add real-owner tests across knowledge/skill/style/memory, denied and stale updates, lost acknowledgements and interrupted commits.
- [x] Add recovery tests for nested owner scope/protection errors, recoverable version conflict and no progress through unrelated successful reads.
- [x] Implement classification and preserve business error details; run affected resource and runner regressions.

### Task 3: Workspace and creator status coverage

**Files:** host workspace/asset definitions, creator quality commands, direct tests.
**Interface:** Workspace committed => succeeded, denied/conflict => failed, pending/unknown => unknown. Asset management explicit rejection => failed. Quality repair uses its original attempt status. Research already returns explicit host reconciliation status; generation remains kernel-owned.

- [x] Add fresh-versus-lookup result parity, scope/CAS denial, unresolved original and no replay tests.
- [x] Implement owner-specific classification; verify research and generation original-operation behavior without external calls.

### Task 4: Pure evidence reads and delivery

**Files:** actual source-adoption/trial evidence readers found by the audit, focused persistence tests, this ledger.

- [x] Reproduce any missing/corrupt lookup mutation and replace it with the existing pure reader, keeping identity/integrity checks.
- [x] Run the selected unit/native functional matrix, typecheck and relevant production build; review the complete diff once and fix important findings with direct regressions.
Delivery: commit and merge after these checks, confirm the validated tree, then push and verify remote main. Git and the final response record the delivery result.

Ruling: extend the approved mechanism through owner-specific typed outcomes rather than broad error-string matching or automatic resubmission. A new thrown exception still requires original evidence; the risk of an owner classifier mislabeling a partial effect is addressed by explicit unknown cases and fault regressions.


## Implementation and review record

- The synchronous owner classifier is opt-in and runs only after successful-envelope schema validation. Explicit failed/running/unknown original outcomes cannot be upgraded. Fresh keyed uncertainty may query the exact original receipt once; it cannot dispatch again.
- Resource CRUD errors are terminal failures except `recovery_required`; pending settlements are running. Workspace mutation receipts, explicit asset rejections, skill trials/proofs, author saves and quality repairs follow their actual owner contracts. Scope, protected-resource and original-input conflicts stop automatic correction; normal version conflicts keep the existing bounded recovery rules and budgets.
- Resource/author/proof reconciliation is read-only. A missing original receipt never admits a new effect. Saved management failures retain their original result across restart even if dependencies later change.
- Source, skill model-attempt/trial discovery and semantic-reference lookups preserve missing/corrupt evidence without initializing, quarantining or repairing files. A source-refresh writer can repair its own stranded publication link only after renewed authority; an orphan never becomes a committed receipt until the owner head is published.
- Review P1 addressed: a real deleted knowledge attachment after the pending-state commit now yields `recovery_required`, not a reusable no-effect `not_found` failure. No completion result is frozen; lookup performs no validation. The management adapter retains the typed uncertain diagnostic.
- Review P2 addressed: an exact management admission lacking only its final wrapper receipt may consult the original owner's pure lookup using the original operation and timestamp, current authority and exact input. It cannot execute, resolve mutable names or publish a replacement result.
- Review P2 addressed: an unavailable trial recorded as failed is recovered from its exact action/operation/ref journal observation; unknown/running, foreign refs and arbitrary issue text are not accepted as this terminal result.
- The affected contract regression also exposed an existing cold-import cycle in settings resource preparation (reproduced on unchanged main `6240fee9`). Deferring the production-phase schema reference with Zod lazy removes the initialization-order dependency; its unchanged schema and production/continuity regressions pass.

## Verification ledger

Development verification only; no Candidate/trusted release claim. No external model/provider call, full suite, full E2E, packaging, Release Hardening, performance or supply-chain gate was run. The changes concern shared tool results and persistence boundaries, so the selected matrix includes owner/fault regressions and native conversation tests in addition to isolated unit tests.

- Initial command/owner/recovery/workspace/asset/quality/author/evidence regressions: 86 passed. Real conversation CRUD for all four resource kinds: 4 passed; save/restart/reference in interactive/direct/plan-review modes: 3 passed. Those original runs exposed obsolete success-envelope assertions, which were replaced with truthful failure expectations, without weakening owner effects assertions.
- Existing runner recovery, original-lookup, workflow/budget/paid-operation controls: 22 selected tests passed, with no external calls. Research/tool-adapter/authority/source protocols: 30 passed, 2 diagnostic cases intentionally skipped. One local native download timed out under concurrent load; its isolated rerun passed unchanged (14.65 s), without raising a timeout or changing authorization.
- Final review-fix owner/admission set: 35 passed. Source refresh history plus stranded-link/authority regression: 2 passed. Skill outcome tests plus actual oversized native workspace trial: 8 passed.
- Expanded directly affected owner/unit set: 138 passed; one pre-existing cold-import failure was reproduced on main and fixed. Its contract/production-phase/continuity follow-up: 27 passed.
- After the final implementation edits: registry/owner/admission/pure-evidence/skill-outcome set: 63 passed; the actual interactive conversation save→receipt→restart→new-task knowledge reference loop: 1 passed. Production build passed with `desktop_javascript_check_passed 18`; TypeScript check passed. The cold contract/production-phase/continuity set passed all 27 tests. Merged-tree equality and a focused merge regression are required before push.
