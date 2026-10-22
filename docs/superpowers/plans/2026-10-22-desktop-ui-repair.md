# Desktop UI repair implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Track completion below.

**Goal:** Repair the four issues observed in the installed onePix UI, deliver merged code and a verified local replacement installation.

**Architecture:** Keep existing components, resource readiness contracts and media kernel. Fix sizing at the responsible containers, localize presentation of resource status, and ship the exact fonts the guarded runtime already expects.

**Tech Stack:** React, CSS, strict TypeScript, pnpm, Vitest, Electron, Playwright CDP, electron-builder.

**Spec:** User-authorized corrections from the 2026-10-22 installed application inspection, recorded at the primary workspace test-results/manual-installed-ui-2026-10-22/inspection-report.json.

## Global constraints

- Preserve existing navigation, layout and short interaction paths; retain one-click creation.
- Keep the just-removed duplicate heading style shortcut removed.
- Preserve source files and generated media; do not alter user credentials or user projects.
- JSON task artifacts remain source of truth; do not bypass resource readiness checks.
- Focus verification on affected UI, resources and explicitly requested packaging/installation. No paid model generation or full release evidence gate.

## Review focus

- Center column narrower than viewport: task controls must size to their container.
- Compact views: floating navigation must not cover service status or page headings.
- Both locales and failure states: users must see meaningful copy, with original error diagnostics retained.
- Installed filesystem differs from source checkout: exact required runtime fonts must load and verify.
- Installation must replace the requested app, preserve a backup and leave user data untouched.

## Task 1: Runtime font packaging

Files: electron-builder.yml; scripts/verify-package.runtime.mjs; existing package configuration and creation-resource tests.
- [x] Add a failing installer-resource test exercising actual StyleFontLoader and missing/tampered font verification.
- [x] Copy the two exact runtime woff2 files to fonts; retain licenses/fonts.
- [x] Run focused package regressions; do not relax security checks.

## Task 2: Resource presentation

Files: current resource detail components; localization/catalogs.ts; direct renderer tests.
- [x] Pin translated validation/projection/origin states and human-readable storage failure handling with focused failing tests.
- [x] Implement presentation-only translations with optional raw diagnostics; keep readiness semantics.
- [x] Run related renderer regressions in both locales.

## Task 3: Responsive geometry

Files: app.css; WorkspaceShell.tsx only if necessary; existing focused visual verification support.
- [x] Trace task grid minimum sizing and floating action geometry using the previous screenshots.
- [x] Fix task grid to respond to its actual container and reserve space for compact navigation.
- [x] Verify related workspace/task UI tests and actual Electron screenshots at 1280, 1024, 900 and 390 widths.

## Task 4: Integration and delivery

- [x] Inspect combined diff, run affected regressions and formal pnpm typecheck.
- [x] Request independent final review; address relevant findings.
- [x] Commit, merge to main without discarding changes, push to origin/main.
- [x] Build and package a local x64 DMG; run actual package/static/runtime checks and hdiutil verify.
- [x] Back up current /Applications/onePix.app, replace from verified package, verify exact copied inventory.
- [x] Launch installed executable, inspect corrected views and local style preview without paid model calls; record receipt and screenshots.

## Verification notes before integration

- Source baseline: f02780c9; origin/main was 0fd42a65 with no additional remote changes when fetched.
- UI inspection reproduction used an isolated installed-app profile. Via the actual separator keyboard controls, sidebar 184 / context maximum reproduced control right 797 versus panel right 795; compact health/action rectangles overlap.
- The attempted inline CSS probe was blocked by the existing CSP. No CSP or browser security policy was changed; corrected geometry will be checked on the final built app.
- Worktree direct layout/workspace regression: 50 passed. Resource presentation regression: 49 passed (including 14 new checks). Packaging/font targeted regressions: 18 passed. Formal root typecheck and desktop build passed. A final combined regression is run before merge.
- A source-only readiness test also failed at baseline f02780c9; its obsolete manual verification button assertion now checks current automatic readiness and read-only cache queries, without adding old runtime actions.
- Independent review found no remaining actionable code issues after retaining preview live status and correcting diagnostic wording. Output choice labels now wrap as needed, including long English labels.
- Final package, installed renderer, local style preview, hashes and receipts will be recorded under the primary checkout release/local-<commit> and test-results/ui-repair-installed-<commit>.

## Delivery

- Production changes through `e6fd9ef8` and the duplicate shortcut removal `f02780c9` are on `origin/main`.
- Final combined affected regression: 14 files, 122 tests passed. Main checkout rerun: 3 files, 64 tests passed. Formal root typecheck and main build passed.
- The verified x64 DMG replaced `/Applications/onePix.app` after full inventory comparison and preservation of the previous application. Installation and post-install receipts are under `release/local-e6fd9ef8/`.
- Actual installed UI passed all four layout widths and long English project-output labels. All 32 visible preset actions were enabled; a local 1080 × 1920, 6-second preview rendered and played. Temporary inspection instances exited with no renderer errors.
- Credential Settings interaction was not marked passed: isolated HOME triggered macOS keychain initialization authorization. Later language checks seeded the isolated settings before launch, without reading or changing real credentials.
- Detailed results and omitted checks: [desktop UI repair verification](../../quality/2026-10-22-desktop-ui-repair.md).
