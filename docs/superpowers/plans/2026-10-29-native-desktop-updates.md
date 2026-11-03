# Native desktop updates implementation plan

> **For agentic workers:** Use superpowers:executing-plans to implement task-by-task in the existing isolated checkout.

**Goal:** Complete the GitHub update interaction and localized native application menu.
**Architecture:** A Main-only presentation controller subscribes to the existing UpdateCoordinator. A pure menu template builder uses native roles with explicit localized labels. Optional bounded release metadata travels through the existing Zod-validated update status and Settings view.
**Tech Stack:** Electron 43, electron-updater 6.8.9, strict TypeScript, React, Zod, pnpm, Vitest.
**Spec:** docs/superpowers/specs/2026-10-29-native-desktop-updates-design.md

## Global constraints
- Keep the fixed GitHub feed, same-channel checks, explicit download/install consent and active-task protection.
- No privileged renderer APIs or major layout changes. Preserve source files and media.
- Development verification is not trusted release evidence.

## Review focus
- Repeated statuses and simultaneous menu checks must not stack dialogs.
- Download completion during another dialog must still produce the install offer.
- Late responses after disposal or candidate changes must not perform actions.
- Failed settings saves must not change menu language.
- Release metadata must stay bounded plain text and survive progress transitions.

### Task 1: Release metadata
Files: packages/contracts/src/update.ts; apps/desktop/src/main/{electron-update-adapter,update-coordinator}.ts; matching tests.
- [x] Add failing contract/adapter/coordinator tests for optional date and notes, malformed metadata, preservation across download.
- [x] Run focused tests, implement bounded normalization and propagation, rerun direct update regressions.

### Task 2: Native presentation and menu
Files: apps/desktop/src/main/{desktop-update-presentation,application-menu}.ts; apps/desktop/test/{desktop-update-presentation,application-menu}.test.ts.
- [x] Add failing tests for consent, cancellation, readiness, errors, deference, concurrency/disposal and localized menu actions/roles.
- [x] Implement presentation controller with get/check/download/restartAndInstall/subscribe port; implement locale resolution and menu template builder.
- [x] Run focused tests and correct failures.

### Task 3: Composition, settings and renderer
Files: apps/desktop/src/main/{index,settings-service}.ts; apps/desktop/src/renderer/src/features/settings/UpdateStatus.tsx; localization/catalogs.ts; relevant tests; docs/release/update-channels.md.
- [x] Test settings change notifications only after persistence, and release metadata rendering as plain text.
- [x] Wire menu and dialogs before initial check, sync persisted language changes and dispose listeners on shutdown.
- [x] Display optional release metadata in existing Settings panel and update channel documentation.
- [x] Rerun affected tests and TypeScript checks, inspect diff and report release-testing limitations.

## Development verification

- 11 affected test files: 103 tests passed, including real coordinator/presentation integration, consent, immediate completion, deferred retry, async installation failure, locale persistence and bounded plain-text release metadata.
- `pnpm typecheck` passed. Update IPC entries were extracted into a separate typed map, preserving channels/parsers while avoiding TypeScript's inferred declaration size limit.
- `pnpm --filter @onepix/desktop build` passed, including the desktop JavaScript check.
- `git diff --check` passed; independent code review found no remaining critical or important issues.
- An additional `renderer-localization.test.tsx` run failed at line 246 because the Assets page does not default to the Styles tab. Reproduced the same failure using HEAD's unmodified renderer and test in an isolated temporary snapshot. This pre-existing navigation assertion was left unchanged; its other two tests passed.
- Full suites, full E2E, packaging, actual GitHub download/overwrite installation, and trusted release evidence gates were not run: development tests use controlled native/updater ports, and this change does not publish a signed release. These results are not Candidate or trusted release evidence.

## Second review before the informal package

The second review found and fixed current task-session/Agent activity omissions, the early-acceptance background-work interval, stale planning activity after errors, direct/batch request admission before the first event, and macOS's delayed-quit admission interval. NativeExecutionOwnership now reports actual lifetime activity through a closed Utility event. Main gates installation against that source and pending requests, and pauses new Utility work during installation. Settings-origin asynchronous installation failures now prompt globally. GitHub Atom HTML is converted into bounded inert text through the already pinned parse5 version.

Verification after the changes: 18 focused test files, 334 tests passed; TypeScript checking passed. The source-level independent review rechecked lifecycle and admission boundaries. Native filesystem guard was built for darwin-x64, and copied FFmpeg bytes were verified against the current manifest and capabilities. The user explicitly selected a macOS Intel x64 unsigned manual test prerelease; package integrity and isolated-profile startup checks will be recorded with the resulting artifact. No protected/signing/paid-media/Windows/performance/stability evidence is claimed.
