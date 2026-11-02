# Agent file references implementation plan

> Execute inline using superpowers:executing-plans, with independent domains delegated under superpowers:dispatching-parallel-agents. The user's detailed request authorizes implementation, then merge and push.

**Goal:** Fill available file-pane height, unify skill icons, and make referenced files real Agent context in new/existing tasks.
**Architecture:** Native exact source capture/materialization; task-composition references; bounded CreationTurn content and verified media artifacts; shared renderer receiver and compact removable chips.
**Tech stack:** TypeScript, Zod, React, native filesystem owner, Vitest, scoped browser geometry checks.
**Spec:** docs/superpowers/specs/2026-11-02-agent-file-references-design.md

## Constraints and review focus

- Preserve task workflows, navigation, user files and generated media; no duplicate product runtimes.
- Initializing resource resolution precedes task initialization: materialize only in the actual later context.
- Captures are exact source evidence, not arbitrary renderer ref/content claims or new permissions.
- A stale import or setting edit cannot attach to another scope/task or erase other references.
- Verify actual model-visible bytes, authentic generation refs, cancellation/retry, and absent/changed/revoked evidence.

## Tasks

- [x] Layout/icon domain: reproduce capped height using actual browser geometry, make the files panel fill/scroll, preserve split/drawer/library behavior, and use Puzzle navigation icons.
- [x] Native domain: current composition reference schema, opaque source capture and materialization, scope/ownership verification, bounded real turn content, media artifact/analysis support, focused red-green tests.
- [x] Renderer/bridge domain: capture IPC/preload, utility materialization bridge, new/existing durable composer receivers, compact removable references, preserve references through settings and task creation.
- [x] Run affected direct regressions/typecheck and independent review.

**Integration requested by the user:** commit the verified tree, fast-forward `main`, rerun the native file-reference core and TypeScript check on that tree, push `main`, and compare the remote SHA. The resulting Git history records integration.

## Verification record

- Final renderer/IPC direct regression run: 13 files, 433 passing tests, using Vitest with one worker. Covers sidebar/layout state, new/existing composers, task-source selections, file tree/context panel, preload, native IPC contracts/handlers and utility bridge.
- Actual browser geometry: `pnpm exec vitest run --config vitest.renderer-layout.config.ts -t 'fills the available file pane'` — 2 passed, 50 unrelated cases skipped. Covers files-only pane, resized files/output split, and narrow right drawer.
- TypeScript: `pnpm typecheck` passed after final product changes. `git diff --check` passed. Independent final review found no blockers, including planner coverage, source custody and sender/route lifecycle checks.
- Updated the precise existing provider IPC fixture to include current safe verification fields. Its prior expectation was independently reproduced failing on unchanged `main`; credential/path non-disclosure assertions remain intact.
- An earlier combined test attempt encountered worker bootstrap syntax errors before collection; unchanged reruns, including the final 433-test run, passed. No toolchain/dependency changes were made.
- Native direct regressions: 9 files, 183 tests passed across the final runs. Includes 6 native file-reference cases, 72 creation-adapter cases, 39 planning-adapter cases, 18 phase-feedback cases, 7 artifact-verifier cases, 4 generated-analysis cases, 4 composition-completion cases, 1 original-admission case, and all 32 composition-service cases.
- The final native file-reference run exercises the actual media source consumer (`originalSourceSelection` → native `file_reference` provenance → `readOriginalSource` → verified composition bytes), and controlled real adapter requests for both new and existing tasks. It also verifies complete planner text through a 40 KiB tail, typed rejection above 128 KiB, immutable paged text including BOM/multibyte offsets, source changes, foreign claims and revoked access.
- Four cases in the earlier combined native run failed before media consumption on FFmpeg executable digest verification. Exact-case reruns and the final entire 32-case composition-service file passed unchanged; no executable, verifier or dependency changes were made to obtain the green rerun.
- Native guard: `pnpm native-fs-guard:build --host` passed for darwin-x64, and `cargo test --offline --manifest-path native/onepix-fs-guard/Cargo.toml --test record creation_file_namespaces_keep_exact_directory_authority -- --exact` passed (Rust 1.85.1). This exercises directory authority for the new custody record namespaces.
- Added direct execution/planning regression command: `pnpm exec vitest run --maxWorkers=1 packages/agent-execution/test/creation-runner.test.ts packages/agent-planning/test/context-assembler.test.ts` — 195 passed (174 runner, 21 context assembler). The runner's durable operation tests took 688 seconds; the process was active throughout.
- Distinct final development checks total 811 passing TypeScript tests, 2 actual-browser geometry cases and 1 Rust namespace authority test, plus TypeScript and the host native-guard build.
- Omitted full E2E, packaging, paid video generation, release hardening, performance and supply-chain gates: these are development checks for the affected file-context/layout paths, not candidate or trusted release evidence.
