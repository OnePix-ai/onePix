# Runtime timeout audit — 2026-11-09

## Scope and method

Reviewed production TypeScript/TSX/Rust under `packages/`, `apps/`, and `native/`, together with `resources/` configuration and compiled skills. Tests, scripts and verification runners are covered by the separate overall audit. Source tracing used `rg` and bounded reads; no external provider requests or paid generation were used.

The scan covered **1,861 production text files**, including **142 resource configuration files** and **19 compiled-skill JSON files**. **210 files reference timeout/deadline/heartbeat concepts**; **142 contain candidate settings or timer calls**. The index below distinguishes reference coverage from actual work deadlines: a timer call can be debounce, polling, renewal, cancellation cleanup, or a caller-owned authorization limit.

The original complete native source-refresh failure coincides with a confirmed macOS idle-sleep gap, as documented in the overall task. Native idle fences and heartbeat cadence are retained; the parent task protects the long-running test owner from idle sleep.

## Increased insufficient allowances

The original audit increased insufficient allowances. The final 2026-11-10 user instruction supersedes the earlier one-hour proposal: every provider now shares a 600-second default and an 1800-second configurable maximum. Existing task grants and submitted request snapshots are not rewritten, and no user source or generated media is removed.

| Boundary | Before | After | Evidence |
| --- | --- | --- | --- |
| Provider connection/model/voice IPC | Connection 5s; model/voice catalogs at least 60s | max(previous operation allowance, selected profile total+30s) | Profiles legitimately allow 60/180/600s; retries and queue use the same provider total. |
| RunningHub complete metadata refresh | At least 60s regardless of work | max(previous allowance, ceil(source count/min(concurrency,4))*profile total+30s) | The real source set contains 21 workflows; four workers require 6 waves. A strict startup event reports 1–256 sources and 1–4 workers before network dispatch. |
| Search bridge |25s |60s default; explicit overrides retained | Two sequential connector attempts may each consume 20s;20s remains for credentials/IPC/settlement. |
| Protected system/style preparation IPC |240s |270s | The original persisted preparation lifetime remains 240s; the waiter needs 30s for terminal settlement. |
| Full decoded media scans (parent implementation) | Frame count 15s; clock/scene scans 30s |120s | Counting/clock/scene inspection decodes admitted 120-second sources; ordinary metadata probes retain 15s. |
| New host model dispatch |300s default/schema ceiling |1830s default/schema ceiling | Contains the shared 1800s provider maximum plus30s settlement. Existing explicit smaller dispatch/active budgets are retained. |
| Newly created task-session planning goals |300s |1830s | Contains the shared maximum and settlement; the Agent Utility waiter also derives its lifetime from the original submitted goal. Existing submitted goals and original grants are unchanged. |
| Every provider template and new profile | Defaults varied from60s to600s; ceilings varied up to3600s |600s default;1800s configurable maximum | One shared model-port policy supplies generic, Token Plan, Ark and WaveSpeed templates, including editable response-phase timers. A catalog-wide test validates every shipped provider. |

RunningHub's adjustment is **anchored to the original request dispatch time**, not to receipt of each notification. Only the first matching strict startup event may adjust the timer; request/profile/snapshot mismatch, wrong concurrency, duplicates and old-generation events cannot extend it. The minimum remains the prior `max(default * 12, 60s)`, so caller-configured larger allowances are preserved. Zero sources fail before the host announces work. Caller cancellation and Utility shutdown remain immediate.

The 1830-second model-turn allowance contains the shared maximum for new LLM dispatches. Independent background media retains the original provider deadline, with no per-poll renewal or resubmission allowance.

Live follow-up on 2026-11-10 found a saved Ark profile at300 seconds. A series planning call failed after300 seconds with `provider_timeout`; new defaults do not overwrite saved choices. The initial planning correction passed62 affected tests. The final user instruction is now a supplier-independent ten-minute default and thirty-minute maximum. All three configured provider profiles have been explicitly synchronized through onePix settings and read back at600000ms for first-byte, idle and total timeouts. Submitted requests retain their original snapshots.

`packages/model-ports/src/provider/request-timeouts.ts` is the shared policy for all templates and outer request lifetimes. The ASR transport guard consumes that same maximum. A real video-adapter regression accepts a result at1799 seconds and times out past1800 seconds with exactly one submission. The model-runner regression accepts a thirty-minute response only under the new host allowance and still stops an original finite300-second policy. Snapshot expectations changed only for reviewed timeout fields; supplier models, origins, credentials and other metadata are unchanged. Local media-processing and ownership/heartbeat fences remain independent.

## Retained families and classifications

| Family | Values and classification | Decision |
| --- | --- | --- |
| Native source/workspace/record/publication operations | Operation total 600000ms; input idle 2000ms; keepalive 500ms; source/record join 1000ms; workspace join 5000ms; binary probe 2000ms; record contention 30000ms | Retain. Long-chain failure is independently confirmed OS sleep; do not weaken lost-owner fencing. Execution lease has idle fence but no unrelated 600s total cap. |
| Provider profiles/HTTP/connect/poll/retry | All providers default to600000ms and expose a maximum1800000ms generation timeout; connect5000ms. Single visible total canonicalizes hidden first-byte/idle to total. Token Plan explicit response-phase controls use the same defaults and maximum. Retry, queue, submission, polling and materialization share one original deadline. Probe/model-catalog specialized cap30000ms. | Shared configuration policy; caller cancellation and original finite budgets remain authoritative. Retry count does not multiply the total. |
| Media/process/download/render | Encoding/audio normalization 120000ms; image transform/dialogue/image-normalizer 30000ms; local output decode 15000ms; download ceiling/default 120000ms; runtime verify 20000ms; Chromium render 15000ms; graceful termination 1500ms+forced 5000ms+failed settle 1000ms; Windows job assembly compilation 120000ms | Retain except parent full-decode corrections. Max composition authorization 600000ms is an allowance, not promise each low-level process uses it. No measured download/encode regression justifies blanket change. User budgets/cancellation still terminate first. |
| Agent execution/tool/user authorization | Explicit max_time/remaining-active/dispatch/source-analysis budgets; local media tool ceiling900000ms, speech300000ms, render15000ms; publication settlement5000ms. New host dispatch and journal reserve/settle ceilings1830000ms; independent provider media dispatch has its own deadline. | Preserve persisted/user budgets. New host requests contain the shared1800000ms provider maximum plus30000ms settlement. Local processing limits and old journals remain unchanged. |
| Research/browser/search | Search per fetch 20000ms, explicit connection test 15000ms; planning browser bridge 30000ms; creator navigation/download 300000ms, other actions 60000ms plus 30000ms bridge grace; click acknowledgement 1000ms, settle 500ms are UI actions. | Retain except external search bridge increase. Caller cumulative budget remains authoritative. |
| Desktop startup/IPC/recovery/resource lifetime | Provider/history/agent generic RPC 5000ms, task-session RPC 300000ms, history mutation 300000ms, budgeted agent request max(generic,admitted budget+30000ms), utility readiness 60000ms both packaged/development, renderer crash recovery 10000ms. Skill effect transport 330000ms with 300000ms effect budget; protected system lifetime 240000ms now 270000ms transport. | Retain generic/readiness/recovery and original effects. No smaller value introduced. Crash-window/restart backoff, renderer reload polling and debounce are not work timeouts. |
| Ownership/grants/expiry | Provider removal reservation 30000ms renewed every 10000ms, native ownership 2000ms/500ms, prepared-task/preview/grant TTL 300000ms, commit-lock acquisition 30000ms polled 10ms | Retain all. These are fencing/authority lifetime or contention semantics, not long operation timers. Pending/lost owner must remain non-revivable. |
| Document extraction/runtime verification | Extraction and runtime verification combined request cap 30000ms; default asset analysis 120000ms max 300000ms | Retain. Explicit finite document worker admission includes bounded runtime-tree hashing and extraction; no observed timeout evidence supplied. |
| Resources configuration and compiled skills | Native policy refers to reviewed deadline.rs source, not an independent numeric timeout. Compiled skills contain fallback prose and max_turns/max_retries, no numeric runtime timeout defaults. | Retain. Do not rewrite generated content or reviewed-source digest because runtime deadlines outside this subtask are unchanged. |

`canonicalProviderTemplateLimits` already makes hidden first-byte and idle timers follow the visible total-timeout control when a template exposes only that control. All provider profiles now default to600s and expose a maximum1800s setting through the shared policy. Retries, semaphore waits, upload/submission/polling and result materialization use a shared deadline; multiplying the total by the retry count would incorrectly enlarge configured execution authority.

The retained 15-second render and local-image decode limits,120-second encode/audio/download limits and 30-second image/dialogue transforms are separate bounded operations. No measured failure or nesting mismatch in those paths justified blanket increases. Composition's 600-second admission is an upper authorization bound; child process limits and caller cancellation still apply.

Provider-removal reservation 30s/renewal 10s, native idle 2s/heartbeat 500ms, preview/prepared-task/grant TTL 5min, renderer debounce/recovery polling, crash restart backoff and publication/termination cleanup are retained. They implement ownership, UX scheduling, bounded cleanup, or authority expiry rather than a slow work deadline.

`resources/native/onepix-fs-guard/policy.json` lists the reviewed native source/digest, including `deadline.rs`; it does not define another timeout. Compiled skills contain retry/turn-count policy and timeout/fallback prose, with no independent numeric runtime timeout defaults. Generated bundles were not refreshed for this audit.

The retained 240-second Style `lifecycle/rebuild_projection` transport uses a different execution path from protected system preparation. `task-selection-service.ts:40–50` constructs the typed settings owner; `settings-host.ts:41–57` authenticates the human rebuild admission and returns its cancellation signal directly, without a `SystemStylePreparation` control. `resources/host.ts:81–90` invokes `StyleRepresentativeProjectionService`, whose serial scene/composition/thumbnail allowances are 60s+120s+30s=210s (`style-representative-owner.ts:63–67`). The 240-second transport therefore already contains 30s of overhead. Only `prepare_system` and `prepare_style_preview`, which wait on the original protected preparation lifetime, need 270s. No Style rebuild deadline was changed.

## Executed checks

Initial transport RED:

```text
pnpm exec vitest run apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/main/task-resource-utility-client.test.ts apps/desktop/test/utility/external-search-client.test.ts
8 expected failures,45 passed: delayed valid provider replies and four-minute preparation settlement were rejected; the search client had no fallback-safe production default.
```

Workflow batch RED/GREEN:

```text
pnpm exec vitest run apps/desktop/test/provider-utility-client.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/provider-workflow-host.test.ts apps/desktop/test/utility-runtime.test.ts -t 'original RunningHub sources|anchors a workflow batch|longer workflow transport|bounded original workflow refresh|complete source set with four workers|in-flight workflow refresh'
RED:8 failed,213 skipped. GREEN:8 passed,213 skipped.
```

Final direct regressions, after the final transport source change:

```text
pnpm exec vitest run apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/main/task-resource-utility-client.test.ts apps/desktop/test/utility/external-search-client.test.ts apps/desktop/test/external-search-bridge-host.test.ts apps/desktop/test/external-search-service.test.ts apps/desktop/test/external-search-fetch-transport.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/provider-workflow-host.test.ts apps/desktop/test/utility-runtime.test.ts
9 files passed;256 tests passed;16.08s;exit 0.
```

The initial sandbox run passed 254 tests; the two existing RunningHub redirect wire tests hit `listen EPERM: operation not permitted 127.0.0.1`. The same complete affected set was rerun with permission to bind loopback and passed 256/256. No external provider calls were made. `git diff --check` also passed.

Coverage includes valid replies after the old host deadline, an immediate caller abort, bounded eventual expiry, a real two-connector dispatcher through paired search bridge ports, four-minute preparation settlement,1/21/256-source refresh workloads, original dispatch anchoring, mismatch/duplicate/stale-generation handling, larger prior overrides, zero-source rejection, strict IPC workload bounds, real host source/workers reporting before network, and Utility shutdown abort.

Typecheck/build and the full native lifecycle are coordinated by the parent task and reported in the overall audit. Full suites, release/E 2E/packaging/performance/supply-chain gates were not run by this subtask because the affected runtime regressions cover its scope. These results are development verification, not Candidate or trusted release evidence.

## Timeout-reference file index

The following index contains all210 files found by the production reference scan. `Timer/settings lines` lists candidate setters/timer calls; `reference only` means the file carries a contract, diagnostic, forwarding path, prose, or other reference. Numeric literals inside Rust `#[cfg(test)]` sections and test/fixture paths are excluded. Line numbers are scan locations and may move as neighboring parent-task changes land.

### agent admitted budgets and resource lifetimes

| File | Timer/settings lines | First reference |
| --- | --- | --- |
| `apps/desktop/src/main/agent-utility-client.ts` | 21, 39, 43, 54, 55, 224, 263, 265, 334, 382 | 21 |
| `packages/agent-contracts/src/creation-journal.ts` | 185, 206 | 138 |
| `packages/agent-contracts/src/creation-local-tools.ts` | 4, 38 | 4 |
| `packages/agent-contracts/src/creation-research.ts` | reference only | 25 |
| `packages/agent-contracts/src/planning-failure.ts` | reference only | 27 |
| `packages/agent-execution/src/creation-phase-feedback.ts` | 45, 49 | 41 |
| `packages/agent-execution/src/creation-runner.ts` | 95, 519, 523, 949 | 94 |
| `packages/agent-execution/src/creation-view.ts` | reference only | 212 |
| `packages/agent-execution/src/orchestrator.ts` | 114, 423 | 114 |
| `packages/agent-runtime/src/openai-agents-planning-adapter.ts` | reference only | 192 |
| `packages/application/src/creation/asset-analysis.ts` | reference only | 23 |
| `packages/application/src/creation/composition-execution-contracts.ts` | reference only | 21 |
| `packages/domain/src/creation-research-policy.ts` | reference only | 4 |
| `packages/node-engine/src/internal/utility/resources/creator-commands.ts` | reference only | 164 |
| `packages/node-engine/src/internal/utility/resources/creator-skill-evaluation.ts` | reference only | 108 |
| `packages/node-engine/src/internal/utility/resources/settings-effect-control.ts` | reference only | 19 |
| `packages/node-engine/src/internal/utility/resources/settings-skill-evaluation.ts` | 22 | 22 |
| `packages/node-engine/src/internal/utility/resources/skill-evaluation-calls.ts` | 162 | 10 |
| `packages/node-engine/src/internal/utility/resources/skill-trial-status.ts` | reference only | 75 |
| `packages/node-engine/src/internal/utility/resources/system-knowledge-preparation.ts` | 95 | 15 |
| `packages/node-engine/src/internal/utility/resources/system-style-preparation.ts` | 85 | 26 |
| `packages/node-engine/src/internal/utility/task-session/creation-asset-analysis.ts` | 117, 131, 136 | 33 |
| `packages/node-engine/src/internal/utility/task-session/creation-document-analysis.ts` | 46 | 46 |
| `packages/node-engine/src/internal/utility/task-session/creation-entry.ts` | reference only | 163 |
| `packages/node-engine/src/internal/utility/task-session/creation-live-stage.ts` | 279 | 277 |
| `packages/node-engine/src/internal/utility/task-session/creation-runner-factory.ts` | 299, 371 | 27 |
| `packages/node-engine/src/internal/utility/task-session/creation-runtime-diagnostic.ts` | reference only | 36 |
| `packages/node-engine/src/internal/utility/task-session/creation-service.ts` | reference only | 1874 |
| `packages/node-engine/src/internal/utility/task-session/creation-source-refresh.ts` | 25 | 25 |
| `packages/persistence/src/creation-research-store.ts` | 85, 87, 111 | 85 |

### contracts and persistence authority

| File | Timer/settings lines | First reference |
| --- | --- | --- |
| `apps/desktop/src/shared/creator-research-limits.ts` | reference only | 2 |
| `packages/application/src/documents.ts` | 2 | 2 |
| `packages/application/src/media-ports.ts` | 14 | 14 |
| `packages/contracts/src/browser-research.ts` | reference only | 91 |
| `packages/contracts/src/external-search.ts` | reference only | 41 |
| `packages/contracts/src/index.ts` | reference only | 370 |
| `packages/contracts/src/search-connectors.ts` | reference only | 11 |
| `packages/contracts/src/utility.ts` | 125 | 125 |
| `packages/domain/src/index.ts` | reference only | 286 |
| `packages/node-engine/src/credentials.ts` | 65, 79 | 63 |
| `packages/persistence/src/composition-execution-store.ts` | reference only | 60 |
| `packages/persistence/src/skill-evaluation-attempt-store.ts` | reference only | 18 |
| `packages/pipelines/src/standard/steps/produce-assets.ts` | 287 | 287 |
| `packages/testing/src/provider-fixture/server.ts` | 188, 310, 405, 932 | 46 |
| `packages/testing/src/provider-fixture/websocket.ts` | 79, 185, 300 | 79 |
| `packages/tools/src/executor.ts` | 196, 225, 235, 246, 249, 257 | 196 |
| `packages/tools/src/media-tools.ts` | 27, 32, 37, 45 | 27 |
| `resources/compiled-skills/57087b143dd6bb77093ceabd9bb05c133e244bf50bddee050c225566283c2dde.v2.json` | reference only | 1 |
| `resources/compiled-skills/d5dc6a27ccda231b33477b93823269273eef035bcbe0edbda18edadff9b1dd7b.v2.json` | reference only | 1 |

### desktop ipc startup research and recovery

| File | Timer/settings lines | First reference |
| --- | --- | --- |
| `apps/desktop/src/main/browser-research-bridge-host.ts` | reference only | 247 |
| `apps/desktop/src/main/creator-research-browser.ts` | 131 | 131 |
| `apps/desktop/src/main/creator-research-host.ts` | 100, 105 | 1 |
| `apps/desktop/src/main/electron-browser-research-page.ts` | 255, 256, 282, 358 | 254 |
| `apps/desktop/src/main/execution-power-guard.ts` | reference only | 7 |
| `apps/desktop/src/main/external-search-fetch-transport.ts` | 24 | 24 |
| `apps/desktop/src/main/external-search-service.ts` | 102 | 102 |
| `apps/desktop/src/main/history-utility-client.ts` | 18, 37, 50, 64, 212, 253, 255 | 18 |
| `apps/desktop/src/main/index.ts` | 812, 813, 975, 993, 994, 1003, 1012, 1013, 1021, 1030, 1031, 1039, 1048, 1049, 1346, 1347, 1742, 1756, 2116, 2173, 2221 | 203 |
| `apps/desktop/src/main/ipc-handlers.ts` | 400, 2102, 2144, 2399 | 399 |
| `apps/desktop/src/main/provider-profile-projection.ts` | reference only | 59 |
| `apps/desktop/src/main/provider-utility-client.ts` | 36, 53, 64, 71, 140, 143, 643, 691 | 35 |
| `apps/desktop/src/main/task-resource-utility-client.ts` | 102, 103 | 98 |
| `apps/desktop/src/main/task-session-utility-client.ts` | 50, 54, 64, 284 | 50 |
| `apps/desktop/src/main/utility-readiness.ts` | 3, 4 | 3 |
| `apps/desktop/src/main/utility-supervisor.ts` | 67, 654 | 66 |
| `apps/desktop/src/utility/agent/browser-research-assembly.ts` | 6 | 3 |
| `apps/desktop/src/utility/index.ts` | 22, 28 | 22 |
| `packages/node-engine/src/internal/main/project-file-service.ts` | 1623 | 1623 |
| `packages/node-engine/src/internal/main/protocols/grant-registry.ts` | reference only | 85 |
| `packages/node-engine/src/internal/main/provider-removal-lease.ts` | 20, 34, 35, 67 | 19 |
| `packages/node-engine/src/internal/main/provider-settings-service.ts` | reference only | 1236 |
| `packages/node-engine/src/internal/main/workspace-authority.ts` | reference only | 61 |
| `packages/node-engine/src/internal/utility/action-transfer/services.ts` | 344, 359 | 344 |
| `packages/node-engine/src/internal/utility/agent/browser-research-client.ts` | 39, 44, 56, 75, 76, 136, 181 | 38 |
| `packages/node-engine/src/internal/utility/agent/external-search-client.ts` | 26, 35, 42, 54, 59, 60, 121 | 25 |
| `packages/node-engine/src/internal/utility/agent/planning-research.ts` | 242 | 242 |
| `packages/node-engine/src/internal/utility/agent/workspace-client.ts` | 36 | 36 |
| `packages/node-engine/src/internal/utility/assembly.ts` | 409, 411, 412, 572, 574, 575 | 118 |
| `packages/node-engine/src/internal/utility/asset-based/services.ts` | 457, 554 | 3 |
| `packages/node-engine/src/internal/utility/composition/full-pipeline-port.ts` | reference only | 130 |
| `packages/node-engine/src/internal/utility/composition/historical-scene-policy.ts` | reference only | 50 |
| `packages/node-engine/src/internal/utility/composition/pipeline-run-style-owner.ts` | reference only | 27 |
| `packages/node-engine/src/internal/utility/digital-human/image-normalizer.ts` | 93 | 93 |
| `packages/node-engine/src/internal/utility/document-runtime.ts` | 14, 15, 57 | 13 |
| `packages/node-engine/src/internal/utility/image-to-video/services.ts` | 307, 322 | 307 |
| `packages/node-engine/src/internal/utility/runtime.ts` | 1920 | 1919 |
| `packages/node-engine/src/internal/utility/short-drama/video-production.ts` | 129 | 129 |
| `packages/node-engine/src/internal/utility/standard/content-service.ts` | 69 | 69 |
| `packages/node-engine/src/internal/utility/standard/deterministic-capabilities.ts` | 525 | 525 |

### media decode render and materialization

| File | Timer/settings lines | First reference |
| --- | --- | --- |
| `apps/desktop/src/main/render-window/bridge.ts` | reference only | 136 |
| `apps/desktop/src/main/renderer-recovery.ts` | 31 | 26 |
| `apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx` | 252 | 252 |
| `apps/desktop/src/renderer/src/features/projects/ProjectFileTree.tsx` | 63 | 63 |
| `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx` | 84 | 84 |
| `apps/desktop/src/renderer/src/features/render-styles/RenderStylePreview.tsx` | 53 | 53 |
| `apps/desktop/src/renderer/src/features/settings/PlanningVerificationStatus.tsx` | reference only | 15 |
| `apps/desktop/src/renderer/src/features/settings/ProviderEditableFields.tsx` | reference only | 36 |
| `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx` | 676 | 676 |
| `apps/desktop/src/renderer/src/features/settings/SearchConnectorSettings.tsx` | 26 | 23 |
| `apps/desktop/src/renderer/src/features/settings/provider-form-state.ts` | reference only | 45 |
| `apps/desktop/src/renderer/src/features/tasks/TaskRunPanel.tsx` | 132 | 101 |
| `apps/desktop/src/renderer/src/features/tasks/agent-failure-format.ts` | reference only | 59 |
| `apps/desktop/src/renderer/src/features/tasks/task-failure-format.ts` | 17 | 17 |
| `apps/desktop/src/renderer/src/hooks/useTaskSession.ts` | 241, 260 | 241 |
| `apps/desktop/src/renderer/src/localization/catalogs.ts` | reference only | 675 |
| `packages/media/src/contracts/diagnostic.ts` | reference only | 13 |
| `packages/media/src/contracts/policy.ts` | 8 | 8 |
| `packages/media/src/contracts/render.ts` | 55 | 55 |
| `packages/media/src/node/asset-image-transform.ts` | 27 | 27 |
| `packages/media/src/node/composition-inspection.ts` | 18, 31, 49 | 18 |
| `packages/media/src/node/dialogue-driving-audio.ts` | 31 | 31 |
| `packages/media/src/node/download-adapter.ts` | 47, 76, 143, 259, 276, 310, 388, 570, 633, 1086, 1225, 1250, 1258, 1284, 1299, 1356, 1480 | 47 |
| `packages/media/src/node/local-output-materializer.ts` | 34, 429 | 34 |
| `packages/media/src/node/media-executor.ts` | 40, 967 | 40 |
| `packages/media/src/node/probe-adapter.ts` | 10, 12, 114 | 10 |
| `packages/media/src/node/process-supervisor.ts` | 50, 203, 236, 1173, 1177, 1178, 1772, 2233, 2252, 2312, 2324, 2558, 2587, 2608, 2618 | 50 |
| `packages/media/src/node/production-canvas.ts` | 22 | 22 |
| `packages/media/src/node/runtime-verifier.ts` | 24, 46, 609, 642, 655 | 24 |
| `packages/media/src/node/speech-audio-processor.ts` | 27, 199, 382 | 27 |
| `packages/media/src/node/timed-extraction.ts` | 56 | 56 |
| `packages/model-ports/src/speech/edge-adapter.ts` | 457, 482 | 218 |
| `packages/node-engine/src/internal/main/render-window/create-render-window.ts` | reference only | 2 |
| `packages/node-engine/src/internal/main/render-window/pool.ts` | 32, 94, 103, 179 | 32 |
| `packages/node-engine/src/internal/utility/media/composition-execution-service.ts` | 219 | 219 |
| `packages/node-engine/src/internal/utility/media/creation-scene-policy.ts` | reference only | 30 |
| `packages/node-engine/src/internal/utility/media/preview-service.ts` | 43, 53, 105 | 42 |
| `packages/node-engine/src/internal/utility/media/recovery.ts` | 160 | 160 |
| `packages/node-engine/src/internal/utility/media/style-render-service.ts` | 74 | 74 |
| `packages/node-engine/src/internal/utility/media/style-scene-render-service.ts` | reference only | 188 |
| `packages/node-engine/src/internal/utility/media/talking-video.ts` | 40 | 40 |
| `packages/node-engine/src/internal/utility/media/template-render-service.ts` | 247, 414, 419 | 247 |
| `packages/node-engine/src/internal/utility/speech/direct-finalizer.ts` | reference only | 139 |
| `packages/node-engine/src/internal/utility/speech/edge-runtime.ts` | 363, 368, 374, 375 | 110 |
| `packages/node-engine/src/render.ts` | 48, 66, 69 | 37 |

### native deadlines ownership fencing and shutdown

| File | Timer/settings lines | First reference |
| --- | --- | --- |
| `native/onepix-fs-guard/src/deadline.rs` | 7, 8 | 2 |
| `native/onepix-fs-guard/src/fs_guard.rs` | reference only | 3 |
| `native/onepix-fs-guard/src/lib.rs` | reference only | 1 |
| `native/onepix-fs-guard/src/main.rs` | 833 | 1 |
| `native/onepix-fs-guard/src/protocol.rs` | reference only | 90 |
| `native/onepix-fs-guard/src/supervisor.rs` | reference only | 8 |
| `packages/node-engine/src/internal/native-fs-guard/client.ts` | 32, 34, 130, 140, 403, 809, 985, 1000, 1011, 1017, 1022, 1028, 1030 | 32 |
| `packages/node-engine/src/internal/native-fs-guard/protocol.ts` | reference only | 65 |
| `packages/node-engine/src/internal/native-fs-guard/record-client.ts` | 31, 46, 88, 159 | 31 |
| `packages/node-engine/src/internal/native-fs-guard/resolver.ts` | 305, 329, 359 | 305 |
| `packages/node-engine/src/internal/native-fs-guard/source-client.ts` | 121, 122, 130 | 118 |
| `packages/node-engine/src/internal/native-fs-guard/workspace-client.ts` | 167, 196, 217 | 162 |
| `resources/native/onepix-fs-guard/policy.json` | reference only | 1 |

### provider profiles http polling and transport

| File | Timer/settings lines | First reference |
| --- | --- | --- |
| `packages/model-ports/src/provider/capability-evidence.ts` | reference only | 11 |
| `packages/model-ports/src/provider/endpoint.ts` | 82, 83, 84, 88, 93, 94, 95, 99 | 82 |
| `packages/model-ports/src/provider/failure.ts` | reference only | 21 |
| `packages/node-engine/src/internal/utility/provider/ark-agent-plan-asr-audio.ts` | 56 | 33 |
| `packages/node-engine/src/internal/utility/provider/ark-agent-plan-asr.ts` | 24, 50, 78, 101, 124 | 24 |
| `packages/node-engine/src/internal/utility/provider/binding-commit-lease.ts` | 54, 60 | 54 |
| `packages/node-engine/src/internal/utility/provider/credential-bridge-client.ts` | 28, 36, 46, 206, 208 | 27 |
| `packages/node-engine/src/internal/utility/provider/direct-media-resources.ts` | reference only | 187 |
| `packages/node-engine/src/internal/utility/provider/profile-references.ts` | 48, 51, 281, 283, 288, 294 | 48 |
| `packages/node-engine/src/internal/utility/provider/workflow-resources.ts` | 139, 199, 236, 258, 293 | 112 |
| `packages/provider-adapters/src/ark-agent-plan/asr-adapter.ts` | 71, 88, 89, 90 | 51 |
| `packages/provider-adapters/src/ark-agent-plan/asr-contracts.ts` | 24, 27, 28 | 11 |
| `packages/provider-adapters/src/ark-agent-plan/catalog.ts` | 64 | 59 |
| `packages/provider-adapters/src/ark-agent-plan/model-catalog.ts` | 47, 50 | 47 |
| `packages/provider-adapters/src/ark-agent-plan/registration.ts` | reference only | 83 |
| `packages/provider-adapters/src/ark-agent-plan/speech-adapter.ts` | 50, 98 | 31 |
| `packages/provider-adapters/src/capabilities/probe.ts` | 61 | 45 |
| `packages/provider-adapters/src/catalog/profile-template.ts` | 147, 150, 180, 181 | 133 |
| `packages/provider-adapters/src/catalog/provider-templates.ts` | 35, 36, 37, 41 | 35 |
| `packages/provider-adapters/src/comfyui/adapter.ts` | 670, 737 | 154 |
| `packages/provider-adapters/src/core/operation.ts` | reference only | 15 |
| `packages/provider-adapters/src/core/semaphore.ts` | 8, 106 | 8 |
| `packages/provider-adapters/src/dashscope/image-adapter.ts` | 856, 857, 858, 859 | 202 |
| `packages/provider-adapters/src/dashscope/video-adapter.ts` | 93, 666, 667, 668, 669, 1258 | 93 |
| `packages/provider-adapters/src/dashscope/video-terminal-failure.ts` | reference only | 17 |
| `packages/provider-adapters/src/dashscope/vision-adapter.ts` | 294, 295, 296, 297, 342 | 90 |
| `packages/provider-adapters/src/direct-media/async-runtime.ts` | reference only | 248 |
| `packages/provider-adapters/src/direct-media/data-url.ts` | 294 | 29 |
| `packages/provider-adapters/src/direct-media/materialization.ts` | reference only | 67 |
| `packages/provider-adapters/src/http/contracts.ts` | reference only | 51 |
| `packages/provider-adapters/src/kling/adapter.ts` | 728, 732, 736, 740 | 163 |
| `packages/provider-adapters/src/llm/adapter.ts` | 919 | 168 |
| `packages/provider-adapters/src/llm/index.ts` | reference only | 20 |
| `packages/provider-adapters/src/llm/request.ts` | 247, 248, 249, 250 | 30 |
| `packages/provider-adapters/src/node/comfyui-transport.ts` | 277, 280, 467, 469, 481, 487 | 119 |
| `packages/provider-adapters/src/node/http-transport.ts` | 352, 355, 443, 446, 553, 554, 555, 556, 1135, 1146, 1163, 1273, 1280, 1298, 1307, 1308 | 175 |
| `packages/provider-adapters/src/node/media-http-transport.ts` | 469, 470, 471, 472, 672, 673, 674, 675 | 38 |
| `packages/provider-adapters/src/openai-image/adapter.ts` | 474, 475, 476, 477, 580, 581, 582, 583, 661, 792 | 141 |
| `packages/provider-adapters/src/research/external-search-common.ts` | reference only | 21 |
| `packages/provider-adapters/src/research/search-dispatcher.ts` | reference only | 13 |
| `packages/provider-adapters/src/runninghub/adapter.ts` | 90 | 90 |
| `packages/provider-adapters/src/runninghub/metadata.ts` | 199, 200, 201, 202 | 193 |
| `packages/provider-adapters/src/runninghub/runtime.ts` | 106, 171 | 48 |
| `packages/provider-adapters/src/speech/contracts.ts` | reference only | 40 |
| `packages/provider-adapters/src/speech/edge-registration.ts` | reference only | 63 |
| `packages/provider-adapters/src/speech/provider-speech-adapter.ts` | reference only | 201 |
| `packages/provider-adapters/src/speech/workflow-speech-adapter.ts` | 214 | 214 |
| `packages/provider-adapters/src/token-plan/asr-adapter.ts` | 294, 298, 302, 306, 401 | 106 |
| `packages/provider-adapters/src/token-plan/catalog.ts` | 52, 53, 54, 58 | 52 |
| `packages/provider-adapters/src/token-plan/chat-request.ts` | 126, 130, 134, 138, 220 | 28 |
| `packages/provider-adapters/src/token-plan/index.ts` | reference only | 50 |
| `packages/provider-adapters/src/token-plan/managed-text-adapter.ts` | 231, 232, 236, 237, 423 | 137 |
| `packages/provider-adapters/src/token-plan/text-adapter.ts` | 170, 171, 175, 176, 625 | 92 |
| `packages/provider-adapters/src/token-plan/vision-adapter.ts` | 337, 341, 345, 349, 438 | 126 |
| `packages/provider-adapters/src/tts/adapter.ts` | 559 | 189 |
| `packages/provider-adapters/src/tts/index.ts` | reference only | 27 |
| `packages/provider-adapters/src/tts/request.ts` | 329, 330, 331, 332 | 37 |
| `packages/provider-adapters/src/tts/voice-catalog.ts` | reference only | 116 |
| `packages/provider-adapters/src/volcengine-ark/image-adapter.ts` | 505, 506, 507, 508, 632, 674 | 208 |
| `packages/provider-adapters/src/volcengine-ark/video-adapter.ts` | 653, 654, 655, 656, 875 | 143 |
| `packages/provider-adapters/src/wavespeed/adapter.ts` | 395, 464, 465, 466, 467 | 176 |
| `packages/provider-adapters/src/wavespeed/catalog.ts` | 56, 57, 58, 62 | 41 |
| `packages/provider-adapters/src/wavespeed/registration.ts` | 51, 52, 53, 54 | 29 |
