# Tool, test and configuration timeout audit — 2026-11-09

This is the scripts/tests/configuration part of the repository-wide timeout audit. Production packages, desktop runtime and native runtime are covered by the companion audit. No timeout in this change decreases.

## Confirmed parent-budget corrections

All values below are milliseconds. Existing test scope, assertions, fixture operation deadlines and security fences remain unchanged.

| Parent | Before | After | Containment evidence |
| --- | ---: | ---: | --- |
| Speech providers selected E2E phase | 300,000 | 1,800,000 | Four serial Quick Create tests admit 360 + 240 + 360 + 120 seconds; two provider-settings tests admit 45 seconds each. Total test allowances are 1,170 seconds before process startup and cleanup. |
| ProviderVerification selected E2E phase | 600,000 | 1,800,000 | Executes the same two complete files with one worker. |
| Agent video preview case | 60,000 | 180,000 | Launch 20s, first window 60s, media metadata 10s and playback 5s already exceed the former parent before UI setup/cleanup. |
| Agent-created durable output case | 180,000 | 600,000 | Explicit serial allowances include launch 20s, window 60s, readiness 20s, planning route 75s, send response 60s, two review waits of 60s, publication 90s: 445s plus UI setup/cleanup. |
| Agent model-failure case | 120,000 | 360,000 | Launch/window/readiness/planning/fault/failure publication admit 20 + 60 + 20 + 75 + 30 + 20 = 225 seconds plus setup/cleanup. |
| Agent no-provider case | 120,000 | 180,000 | Launch 20s, first window 60s and readiness 20s leave insufficient UI/cleanup margin in the former parent. |
| Historical saved-review preview/recovery diagnostic | 300,000 | 1,800,000 | Three original IPC mutations each admit 300s, recovery admits 120s; launch, playback, export checks and cleanup also run serially. |
| Historical quick-export diagnostic | 300,000 | 1,800,000 | Three original IPC mutations each admit 300s, plus launch, playback, export checks and cleanup. |
| Historical navigation diagnostic | 300,000 | 1,080,000 | Two viewport sizes visit five libraries: ten serial heading/load pairs each admit 15 + 60 seconds, totaling 750s before other UI operations and cleanup. |
| Packaged-style readiness visual case | 270,000 | 480,000 | Original Electron child admits 240s; two frame decodes admit 60s each: 360s before bundling, build and assertions. |
| Mixed full-pipeline case parent | 360,000 | Existing shared 635,000 | Reuses `visualFixtureTimeouts.playwrightMs`, containing the actual shared 495s fixture watchdog and child cleanup. |
| Mixed full-pipeline case child | 340,000 | Existing shared 515,000 | Reuses `visualFixtureTimeouts.childProcessMs`; the old child killed the process before the actual 495s fixture watchdog. |

The shared visual values are derived from 31 templates × 15,000ms render allowance: watchdog 495,000ms, child 515,000ms and Playwright 635,000ms. The separate eight-execution full-pipeline case remains at watchdog/child/parent 920,000/940,000/960,000ms.

## Verification

The new executable phase tests call both real phase planners and the real bounded-process runner, substituting only the external Playwright child and network-audit environment. Fake time executes a valid 1,200-second serial process: both old phase budgets terminated it (two expected RED failures), and both new budgets permit its successful original close. Separate cases confirm an unresolved child still receives termination when the finite phase allowance expires.

- RED: `pnpm exec vitest run tests/contract/provider-e2e-phase-budget.test.ts` — 2 expected failures, 2 passes, no unhandled errors in the final RED run.
- GREEN: same command — 4/4 passed.
- Direct regressions: `pnpm exec vitest run tests/contract/provider-e2e-phase-budget.test.ts tests/contract/provider-verification-gate.test.ts tests/contract/speech-providers-evidence.test.ts` — 22/22 passed.
- Playwright import/discovery only: `pnpm exec playwright test --list tests/e2e/agent-planning.electron.spec.ts tests/visual/live-stage-preview-recovery.electron.spec.ts tests/visual/live-stage-quick-export.electron.spec.ts tests/visual/live-stage-navigation.electron.spec.ts tests/visual/packaged-readiness.electron.spec.ts tests/visual/full-pipeline.electron.spec.ts` — 10 tests discovered in six files.
- Diff whitespace check passed for all changed tool/test files.
- No Electron E2E, packaging, performance, stability or release evidence gates were executed for these parent-budget changes. Typecheck and desktop build are coordinated once by the parent implementation task. Development checks are not Candidate/trusted release evidence.

Logs are retained under `/private/tmp/onepix-timeout-tool-budget-{red,green,regressions}.log` and `/private/tmp/onepix-timeout-tool-playwright-list.log`.

## Retained settings and classifications

| Category | Reviewed values / scope | Ruling |
| --- | --- | --- |
| Unit-test and coverage defaults | Vitest default 30s; five coverage configurations and nine provider-runner CLI arguments use 20s | Retained. The real-media scenarios that require more already declare 60/120/600s case allowances. No evidence warrants inflating every unit test. A 30s failure in the retained safe-read log co-occurs with logic failures and is not evidence of slow valid work. |
| Provider phase maps | Four runner maps contain 40 finite phase budgets, with remaining time shared by serial subprocesses | Only the two demonstrated E2E parent deficits changed. Existing 60–1,800s scan/build/check/coverage/repeat/package budgets retain their current bounds. |
| Default bounded subprocess | Provider-core default work 900s; workflow helper fallback 300s; graceful/force termination 1.5/5s | Retained. Explicit phase budgets override work defaults. Cleanup grace is a cancellation guarantee, not a model-work timeout. |
| Packaging, signing and local startup | Package smoke 75s, CDP 3s, process-exit 5s; signing/target commands 60s; native self-verification 2s, native protocol 5s, native smoke 10s | Retained. These are local protocol/startup operations with existing correctness controls; no valid long-operation mismatch was demonstrated. Release startup acceptance limits (20s maximum / 15s p95) are evidence criteria, not generic work budgets. |
| Native Windows trial containment | Trial/work ceiling 600s; native cleanup 8s; outer original-process cleanup 10s | Retained, including terminal UNKNOWN semantics and original-child containment. C# work/cleanup validation and monotonic deadline checks were inspected separately. |
| Original-owner observation | Creation-quality short/long/readonly 900/2,400/600s; product-entry default 910s and exact original observation 1,330s; selected test scopes 570/870/1,290s | Retained. These define explicitly scoped original evidence. Native source-refresh failure was caused by a 579s macOS idle sleep, not exhaustion of its surrounding fixture budget. Power protection is handled separately; heartbeat/fencing stays unchanged. |
| Observer lock/poll/join mechanics | Counter lock 5s; polling 200ms; join uses the remaining original absolute deadline | Retained. Polling and lock timing are not work allowances; remaining deadlines must not be reset during joins. |
| Standard real-media owner/integration | Per-operation 120s; multi-publication integration 5 × 120s; native initialization 60s + 20s drain; fixture encoding/probe 15s | Retained. Their outer allowances already account for the work they own; source/media retention and drain behavior remain intact. |
| Other Electron fixtures and tests | Launch/window/health checks typically 20–60s, terminal-operation waits 75–180s, explicit scenario parents | Retained unless listed above. Original response observers use 150s; they observe outcomes without altering production request deadlines. |
| Negative controls, HTTP fixtures, cancellation | Deliberately tiny deadlines, profile timeout fixtures, fake clocks, abort tests | Retained. Increasing these would change the condition under test or weaken security/cancellation coverage. |
| Sleep/debounce/playback timers | `setInterval`, polling delays, retry sleeps, playback sampling, lifecycle test completion timers | Classified separately from operation deadlines; unchanged. |
| Evidence age, future-clock tolerance, performance measurements | 24-hour evidence freshness, 5-minute future skew, latency arrays and output fields | Not execution timeouts; unchanged. |
| CI job limits | Windows native workspace 25m; installer 60m; visual jobs 20m; desktop/release jobs 360/90/30m | Retained. No full CI/release execution was requested for this localized parent correction; fixed release-audit expectations are preserved. |

## Inventory method and location index

There is no `configs/` directory. Root `*config*.ts` files and `.github/workflows` were inspected with `scripts/` and `tests/`. Searches included timeout/deadline/watchdog names, timers, abort timeouts, subprocess calls, wait functions, numeric final test arguments and native Windows monotonic work/cleanup checks.

The source snapshot scanned 534 executable script/test/configuration files without parse errors, producing 966 candidate nodes across 157 files (including timer uses and derived fields). The companion machine inventory at `/private/tmp/onepix-timeout-audit-inventory.json` records candidate file, line, category and expression; `/private/tmp/onepix-timeout-audit-filelines.txt` is its compact file index. The index below intentionally includes consumers, fake deadlines, report/schema fields and timer uses as well as actual settings, so candidate counts are not represented as a count of independent runtime deadlines. The generator is retained at `/private/tmp/onepix-tool-timeout-inventory.mjs`; TypeScript declaration-only files are excluded because they do not set runtime values. Raw `rg` matches are retained at `/private/tmp/onepix-timeout-audit-matches.txt`.

The native C# supplemental locations are `scripts/native-fs-guard/windows-job-executor.cs:55,74,80,81,82` (work/cleanup validation, nonblocking wait, monotonic expiry, polling). Workflow settings are `.github/workflows/windows-native-workspace-test.yml:15`, `.github/workflows/rc-test-installers.yml:33`, `.github/workflows/media-resources-visual-windows.yml:26,153`, and `.github/workflows/desktop-build.yml:41,93,205,237,281`.

| File | Candidate lines |
| --- | --- |
| `playwright.config.ts` | 12,22 |
| `scripts/adopt-ffmpeg-runtime.mjs` | 253 |
| `scripts/check-desktop-javascript.mjs` | 45 |
| `scripts/generate-media-fixtures.mjs` | 55,110,116,137 |
| `scripts/native-fs-guard/after-pack.mjs` | 17,177 |
| `scripts/native-fs-guard/smoke.mjs` | 112 |
| `scripts/native-fs-guard/verify.mjs` | 21,150,200,250,417 |
| `scripts/native-fs-guard/windows-workspace-job-causal.mjs` | 13 |
| `scripts/native-fs-guard/windows-workspace-observer.mjs` | 36,37 |
| `scripts/native-fs-guard/windows-workspace-process.mjs` | 5,17,18,22,27,30 |
| `scripts/native-fs-guard/windows-workspace-trial.mjs` | 10,13,14,25,27,61 |
| `scripts/onepix-agent.mjs` | 26 |
| `scripts/provision-ffmpeg.mjs` | 203 |
| `scripts/quality/creation-quality-chain.mjs` | 10 |
| `scripts/quality/creation-quality-ui-build.mjs` | 16 |
| `scripts/quality/provider-core/bounded-process.mjs` | 26,27,28,83,84,157,158,171 |
| `scripts/quality/provider-core/evidence-schema.mjs` | 103 |
| `scripts/quality/provider-core/process-tree.mjs` | 9,35,58,186,187,202 |
| `scripts/quality/provider-verification/media-evidence.mjs` | 41 |
| `scripts/quality/release-hardening/aggregate-audit.mjs` | 571,580,625,635,649 |
| `scripts/quality/release-hardening/check.mjs` | 266 |
| `scripts/quality/release-hardening/lifecycle.mjs` | 290,344,598 |
| `scripts/quality/release-hardening/long-run.mjs` | 382,388,430,490,506,701,704,728,744,746,757,802,820,1016,1022 |
| `scripts/quality/release-hardening/paired-performance.mjs` | 203,230,281,416,419,427,445,452,453,467,468,595 |
| `scripts/quality/release-hardening/performance-report.mjs` | 126 |
| `scripts/quality/release-hardening/process-metrics.mjs` | 20 |
| `scripts/quality/release-hardening/recovery-drills.mjs` | 146,249 |
| `scripts/quality/release-hardening/startup.mjs` | 318,342,347,377,378,408,409 |
| `scripts/quality/workflow-providers/runner.mjs` | 16,63 |
| `scripts/release/rc-test-artifacts.mjs` | 23 |
| `scripts/release/verify-macos-signature.mjs` | 16 |
| `scripts/release/verify-target.mjs` | 696,753 |
| `scripts/run-direct-media-providers-tests.runtime.mjs` | 101,102,103,104,105,106,107,108,109,110,111,112,129,290,292,296,310,317,321,331,348,366,374,385,392,409,639 |
| `scripts/run-provider-verification-check.runtime.mjs` | 15,93,107,110,113 |
| `scripts/run-provider-verification-tests.runtime.mjs` | 60,61,62,63,64,65,66,68,69,70,71,72,104,1077,1112,1144,1166,1201,1215,1230,1242,1262 |
| `scripts/run-speech-providers-check.runtime.mjs` | 11,81,92,94,95 |
| `scripts/run-speech-providers-tests.runtime.mjs` | 97,98,99,100,102,103,104,105,106,107,108,126,341,343,347,358,363,372,394,420,429,440,447,464,726 |
| `scripts/run-workflow-providers-tests.runtime.mjs` | 62,63,64,65,66,67,68,69,70,82,83,92,267,271,289,297,317,341,352,366,376,391 |
| `scripts/test/native-fs-guard-build.test.mjs` | 355 |
| `scripts/verify-package.runtime.mjs` | 135,136,139,6213,6218,6231,6487,6591,6592,6616,6623 |
| `tests/configuration-cleanup-native-evidence.test.ts` | 33,72,83,93,140,152,160,178 |
| `tests/contract/action-transfer-pipeline-characterization.test.ts` | 248 |
| `tests/contract/action-transfer-pipeline-production-scan.test.ts` | 17 |
| `tests/contract/capability-naming-policy.test.ts` | 102 |
| `tests/contract/digital-human-pipeline-characterization.test.ts` | 162 |
| `tests/contract/direct-media-providers-evidence.test.ts` | 183 |
| `tests/contract/document-runtime-package.test.ts` | 22 |
| `tests/contract/image-to-video-pipeline-characterization.test.ts` | 225 |
| `tests/contract/llm-provider-matrix.test.ts` | 134,271 |
| `tests/contract/package-config.test.ts` | 683,703,727,745,764,790,814,842,1140,1162,1203,1372,1663,1680,1738,2074,2206,2220,2326,2366,2367,2424,2425,2651,2952,2978,2993,3059,3083,3108,3137,4073,4210,4234,4299,4356,4403,4460,4495,4507,4529,4562,4580,4606,4715,4857,4866,4882 |
| `tests/contract/production-templates.test.ts` | 370,400 |
| `tests/contract/provider-core-audit.test.ts` | 788,810,834,965,1030 |
| `tests/contract/provider-core-bootstrap.test.ts` | 681,753,1162,1619,1691,2058,2311,2437,2438,2481,2482,2513,2514,2546,2581,2619,2610,2611,2612,2639,2642,2643,2649 |
| `tests/contract/provider-core-evidence-store.test.ts` | 1347 |
| `tests/contract/provider-core-gate-runner.test.ts` | 228,281,1586,1802,2171,3001,3087,3115,3220,3301,3438,3505,3555,3642 |
| `tests/contract/provider-e2e-phase-budget.test.ts` | 68 |
| `tests/contract/provider-http.contract.test.ts` | 51,52,78,79,80,84,281,283,328,329,331,358,360,385,386,389 |
| `tests/contract/provider-verification-gate.test.ts` | 193,280 |
| `tests/contract/provider-verification-media-rc.test.ts` | 409 |
| `tests/contract/release-hardening-trusted-evidence.test.ts` | 550,590,636,693,1101 |
| `tests/contract/release-hardening-workflow.test.ts` | 191 |
| `tests/contract/repository-self-contained.test.ts` | 48,65 |
| `tests/contract/source-only-resource-recovery.contract.test.ts` | 13 |
| `tests/contract/speech-providers-evidence.test.ts` | 270,305 |
| `tests/contract/speech-providers-production-boundaries.test.ts` | 400 |
| `tests/contract/standard-pipeline-network-denial.contract.test.ts` | 112 |
| `tests/contract/utility-websocket-build.contract.test.ts` | 104 |
| `tests/contract/workflow-assets.contract.test.ts` | 341 |
| `tests/contract/workflow-providers-audit.test.ts` | 502,547 |
| `tests/e2e-observer-executable-snapshot.test.ts` | 45 |
| `tests/e2e-observer-lifecycle.test.ts` | 10 |
| `tests/e2e/action-transfer.electron.spec.ts` | 165,168,194,268,285,395,416,421,467,482,485,488 |
| `tests/e2e/agent-planning.electron.spec.ts` | 60,85,89,109,115,128,152,156,170,191,330,362,365,366,368,407,430,434,457,459,490,505,508 |
| `tests/e2e/app-launch.electron.spec.ts` | 23,129,362,383,389,439,506,592,625 |
| `tests/e2e/asset-create.electron.spec.ts` | 149,152,164,181,243,264,268,315,328,331,334 |
| `tests/e2e/asset-understanding.electron.spec.ts` | 10,24,26,36 |
| `tests/e2e/batch-create.electron.spec.ts` | 151,179,210,232,235,250,256,294 |
| `tests/e2e/configuration-libraries.electron.spec.ts` | 22,27 |
| `tests/e2e/digital-human.electron.spec.ts` | 187,190,216,226,243,319,340,344,463,479,496,499,502 |
| `tests/e2e/fixtures/asset-understanding-electron-main.cjs` | 12 |
| `tests/e2e/fixtures/configuration-cleanup-process-observer.cjs` | 15,33,95,97,102 |
| `tests/e2e/fixtures/onepix-home-electron-main.cjs` | 120 |
| `tests/e2e/fixtures/product-entry-digital-human.ts` | 36,41,44 |
| `tests/e2e/fixtures/product-entry-observation-scope.cjs` | 2,3 |
| `tests/e2e/fixtures/product-entry-observer.cjs` | 15,22,29 |
| `tests/e2e/fixtures/product-entry-pipeline-model.ts` | 50 |
| `tests/e2e/fixtures/product-entry-process-observer.cjs` | 128,141,142 |
| `tests/e2e/fixtures/render-window-electron-main.ts` | 59,203,553,575,596 |
| `tests/e2e/fixtures/task-session-response-observer.cjs` | 2,8 |
| `tests/e2e/history-data.electron.spec.ts` | 207,243,246,249,388,430,435 |
| `tests/e2e/history-workbench.electron.spec.ts` | 107,142,144,147 |
| `tests/e2e/image-to-video.electron.spec.ts` | 145,148,174,226,243,331,352,356,400,415,418,421 |
| `tests/e2e/localization-template.electron.spec.ts` | 27,85,133,135 |
| `tests/e2e/product-entry-assembly.electron.spec.ts` | 12,16,18,39,43,45,53 |
| `tests/e2e/product-entry-quick.electron.spec.ts` | 16,24,30,32,41,55,57,59,62,66,69,71,72,79,83,85,88,91,104,108,109,115,120,134,147,153 |
| `tests/e2e/product-entry-resource.electron.spec.ts` | 20,23,25,28,31,42,76,78,81,90,96,105,128,135,137,147,155,159,162,165 |
| `tests/e2e/project-workspace.electron.spec.ts` | 132,232,260,278,327,335,361,366,395,417,438,481,486,492,496,497,499,517,546,572,580,582,583,585,589,590,591,607,640,645,713,730,745,750,752,755,757 |
| `tests/e2e/provider-settings.electron.spec.ts` | 62,64 |
| `tests/e2e/quick-create.electron.spec.ts` | 187,189,233,251,354,359,419,444,453,526,539,561,581,585,590,771,790,793,883,1006,1055 |
| `tests/e2e/render-window-security.electron.spec.ts` | 109,207 |
| `tests/e2e/support/configuration-cleanup-electron-evidence.ts` | 22,40,41 |
| `tests/e2e/support/onepix-electron-launch.ts` | 52 |
| `tests/e2e/support/whole-upgrade-entry.ts` | 13,16,26 |
| `tests/e2e/theme-settings.electron.spec.ts` | 61,78,98,114,133,143,196,200,206,212 |
| `tests/e2e/token-plan-provider-create.electron.spec.ts` | 31,36,78 |
| `tests/e2e/update-settings.electron.spec.ts` | 101,103 |
| `tests/e2e/user-data-isolation.electron.spec.ts` | 52,54,74 |
| `tests/e2e/whole-upgrade-host-admission.electron.spec.ts` | 23,36,47 |
| `tests/e2e/whole-upgrade-mixed.electron.spec.ts` | 20,24,25,28,34,57,62,64,65,67 |
| `tests/e2e/whole-upgrade-resources.electron.spec.ts` | 13,53 |
| `tests/fixtures/creator-research/browser-main.ts` | 26,35,45,61,80,86 |
| `tests/fixtures/creator-research/vertical-main.ts` | 82 |
| `tests/integration/speech-providers-runtime.test.ts` | 72,216,217,218,222,260,261,262,266,505,589 |
| `tests/integration/standard-media.test.ts` | 66,67,101,157,167,200,203,551,807 |
| `tests/integration/standard-provider.test.ts` | 146,231,232,233,237,835 |
| `tests/integration/standard-real-media-task-allocation.test.ts` | 77,86 |
| `tests/product-entry-copied-review-diagnostic.test.ts` | 31 |
| `tests/smoke/provider-verification-dashscope-runtime.ts` | 404,405,406,410,469 |
| `tests/smoke/provider-verification-media-rc.smoke.spec.ts` | 88,76 |
| `tests/smoke/providers.smoke.spec.ts` | 82,83,84,88,115,117,134 |
| `tests/support/configuration-cleanup-native-evidence.ts` | 136,287,292,294 |
| `tests/support/creation-quality-process-observer.cjs` | 50,56,57 |
| `tests/support/e2e-observer-lifecycle-control.cjs` | 28,30 |
| `tests/support/electron-fixture-launch.ts` | 61 |
| `tests/support/full-pipeline-visual-timeouts.ts` | 4,6,7,8,9 |
| `tests/support/standard-real-media-owner-fixture.ts` | 53,212,568,582,668 |
| `tests/support/update-fixture-server.ts` | 374 |
| `tests/support/visual-fixture-timeouts.ts` | 4,7,8,9,10,11 |
| `tests/task-session-response-observer.test.ts` | 10,21 |
| `tests/unit/creation-quality-process-observer.test.mjs` | 10 |
| `tests/unit/electron-fixture-launch.test.ts` | 54,71 |
| `tests/unit/entry-provider-discovery.test.ts` | 127 |
| `tests/unit/product-entry-observation-clock.test.ts` | 29,49,50,51 |
| `tests/unit/toolchain-config.test.ts` | 99 |
| `tests/unit/visual-fixture-timeouts.test.ts` | 10 |
| `tests/visual/fixtures/full-pipeline-runtime.ts` | 109 |
| `tests/visual/fixtures/live-stage-media-main.ts` | 57,276 |
| `tests/visual/fixtures/live-stage-media-runtime.ts` | 103 |
| `tests/visual/fixtures/template-visual-electron-main.ts` | 58,278 |
| `tests/visual/full-pipeline.electron.spec.ts` | 17,22,87,96 |
| `tests/visual/live-stage-app.electron.spec.ts` | 23,32,35,40,55,63,102,114,135,144,146,147,165,166,168,198,204,237,241,243,281,284,293,295,305,309,310,313,318 |
| `tests/visual/live-stage-media.electron.spec.ts` | 11,16 |
| `tests/visual/live-stage-navigation.electron.spec.ts` | 12,26,41,42 |
| `tests/visual/live-stage-preview-recovery.electron.spec.ts` | 20,38,44,46,58,111,112,114,124,149,164,166,171 |
| `tests/visual/live-stage-quick-export.electron.spec.ts` | 19,35,42,44,56,71,72,74,83,87,112,115,120 |
| `tests/visual/live-stage-ui.electron.spec.ts` | 10,13,16 |
| `tests/visual/packaged-readiness.electron.spec.ts` | 14,21,23,43 |
| `tests/visual/settings-resource-workbench.electron.spec.ts` | 11,18,24,32,36,44,48,65,68,73,101,106,107,114,133,135,136,140,173,177 |
| `tests/visual/style-text.electron.spec.ts` | 25,36,63,78,111,129,150,159,186,194 |
| `tests/visual/templates.electron.spec.ts` | 76,105,168 |
| `tests/whole-upgrade-mixed-observer.test.ts` | 29 |
| `vitest.config.ts` | 124 |
| `vitest.desktop-workflows.coverage.config.ts` | 68 |
| `vitest.direct-media-providers.coverage.config.ts` | 40 |
| `vitest.provider-core.coverage.config.ts` | 56 |
| `vitest.provider-verification.coverage.config.ts` | 34 |
| `vitest.speech-providers.coverage.config.ts` | 42 |
