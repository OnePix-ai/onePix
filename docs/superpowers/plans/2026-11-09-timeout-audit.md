# Timeout Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement task-by-task, using focused RED→GREEN checks.

**Goal:** Pass the complete native source-refresh chain and align insufficient timeout budgets without reducing any timeout.

**Architecture:** Preserve native leases and original deadlines. Protect long native test owners from idle sleep; align outer runtime/tool deadlines with the work they actually admit.

**Tech Stack:** strict TypeScript, Vitest, native Rust helper, Node child processes, Electron.

**Spec:** `docs/superpowers/specs/2026-11-09-timeout-audit-design.md`

## Global Constraints

- Do not decrease any timeout; do not weaken heartbeat or revocation fences.
- Preserve all source/media, existing dirty changes and original evidence. Legacy runtime stays read-only.
- Reuse current checkout for this continuation; no commit, deployment or paid generation requested.
- Focused checks and direct regressions; no full E2E/packaging/release gates by default.

## Review Focus

- Power assertion must last through shutdown and original-child drain, including errors and owner deadline.
- Power helper failure must not be silently presented as a protected check; release only the owned child.
- Provider request timeout must contain configured provider work plus transport overhead while preserving caller cancellation.
- Full-media decoding may exceed metadata probing; cancellation must remain immediate.
- Outer tool/test deadlines must contain serial child allowances and cleanup; no timeout value decreases.

## Task 1: Protect native test owners from idle sleep

**Files:** `tests/support/configuration-cleanup-native-evidence.ts`, new test-only power helper, `tests/configuration-cleanup-native-evidence.test.ts`.

**Interfaces:** test-only acquire/release OS idle-sleep assertion; native owner retains it through cleanup.

- [x] Add real macOS assertion coverage for body, shutdown and drain; observe failure before implementation.
- [x] Add scoped `caffeinate` lifecycle without changing native timeouts or heartbeat fences.
- [x] Run native evidence owner regressions and complete `creation-source-native-refresh.test.ts` (45 checks plus focused history).

## Task 2: Align insufficient runtime deadlines

**Files:** `apps/desktop/src/main/provider-utility-client.ts`, provider client tests; media full-decode probe/inspection files and direct tests.

**Interfaces:** existing provider IPC and ProcessRunner contracts remain unchanged.

- [x] Test a valid delayed connection/catalog result beyond the old host allowance and caller cancellation.
- [x] Use selected profile total timeout plus transport grace; leave CRUD defaults unchanged.
- [x] Test full decoded frame counting/inspection with a process budget above metadata-only reads, then increase insufficient budgets.
- [x] Run affected provider and media regressions after final changes.
- [x] Extend complete workflow refresh from its actual source count and bounded concurrency, anchored to original dispatch; cover duplicate/mismatch/cancellation.
- [x] Raise only new-host model dispatch default and journal event capacity from 300s to 630s; prove 600s response success and retained 300s authority.

## Task 3: Align parent tool/test deadlines and finish audit

**Files:** affected provider verification runners and specific E2E/visual test declarations, existing runner tests, audit report in `docs/quality/`.

**Interfaces:** current runner phase plans; existing tests remain unchanged in scope.

- [x] Check actual serial child budgets, setup and cleanup; reproduce budget mismatch with executable phase-plan assertions.
- [x] Increase insufficient parent budgets; preserve test assertions and test count.
- [x] Record every timeout-setting category/file and justification for increased or retained values.
- [x] Run direct regressions, typecheck, desktop build, diff checks and independent review.

## Progress

- Root cause confirmed from retained native boundary events and matching OS sleep log.
- Runtime and test/tool audits complete: grouped reports and file indexes in `docs/quality/2026-11-09-*-timeout-audit.md`.
- Execution authorized by the user's request; routine implementation choices proceed without an additional approval round.
- Focused results: power16, media23, contracts31, selected model/time18, transport256, tool runners22, source/history8 passed. Typecheck/build passed. Full45 plus focused7 passed (2/2 tests,1,315.41s); final-code smoke3 plus history7 passed (2/2 tests,133.42s). All tasks complete.
- Independent review found one P2 delayed-close race in power-helper release. A real SIGKILL test reproduced it; final release validates the original close outcome and preserves body errors. Regression and owner lifecycle16 passed after correction. No remaining review findings.
- Retain style rebuild transport240s: its concrete children total210s (60+120+30), leaving30s grace. It does not consume the separate system-preparation240s lifetime.
