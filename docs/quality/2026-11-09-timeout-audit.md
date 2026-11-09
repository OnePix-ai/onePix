# Timeout audit and source-refresh verification — 2026-11-09

## Request and scope

Fix the complete native source-refresh lifecycle check, review the project's timeout settings, and increase insufficient allowances without decreasing any timeout. Existing source files, media, persisted task authority and native fencing remain intact. No paid generation, commit, deployment or legacy-runtime changes are part of this task.

The runtime scan covers 1,861 production text files, including 142 resource configuration files and 19 compiled-skill JSON files. It identifies 210 timeout-reference files, of which 142 contain candidate settings/timer calls. The script/test/configuration scan covers 534 executable files and identifies 157 candidate-reference files. The detailed indexes include forwarding/contract/diagnostic references and scheduling timers, rather than representing each match as an independent execution deadline.

- [Runtime values, rationale and complete file index](2026-11-09-runtime-timeout-audit.md)
- [Tool/test values, containment arithmetic and complete file index](2026-11-09-tool-test-timeout-audit.md)

## Source-refresh root cause and correction

The retained native fixture stopped emitting heartbeats between `2026-11-08T09:29:19.883Z` and `09:38:55.091Z`, a 575.208-second gap. The OS power log records Idle Sleep at **17:29:17 Asia/Shanghai**, lasting 579 seconds, with wake at 17:38:56. The outer fixture still had time remaining; suspension expired its active operation and native ownership, so increasing that fixture's timeout alone would not restore correct execution.

Native test owners now acquire a macOS idle-sleep assertion through their original body, shutdown and native-child drain. The assertion is released and its original child joined on success, error or deadline. Worker death also releases it. The desktop already uses its execution power guard. Native heartbeat, idle fences, action authority and original receipts are unchanged.

Independent review found a close-notification race: an unexpectedly killed power helper could pass the last synchronous liveness check. A real `SIGKILL` regression reproduced this; release now checks the original close outcome, and guard failure retains the original operation error. The focused regression and all owner lifecycle tests pass after this correction.

## Increased allowances

| Boundary | Before | After |
| --- | --- | --- |
| Provider connection / model and voice catalogs | 5s / at least 60s | At least the previous allowance, or selected profile total + 30s |
| Complete workflow metadata refresh | At least 60s | At least the previous allowance, or actual source waves × profile total + 30s |
| Search bridge | 25s | 60s, containing two 20s connector attempts and bridge overhead |
| System/style preparation transport | 240s | 270s; original preparation lifetime remains 240s |
| Decoded frame count / frame clock / scene scan | 15s / 30s / 30s | 120s each; ordinary metadata probes remain 15s |
| New host model dispatch and journal capacity | 300s | 630s, containing configured 600s model requests and settlement |
| Two serial provider E2E tool phases | 300s / 600s | 1,800s each |
| Selected Electron/visual scenario parents | Insufficient for their existing serial waits | Increased to contain existing child work; exact values in tool/test audit |

Workflow allowance uses the pinned original profile and actual trusted source count/concurrency. Only the first matching startup event can adjust the timer, anchored to the original dispatch time. Mismatched, duplicate and stale-generation events cannot renew it. Cancellation stays immediate.

Existing task policies and explicitly smaller user budgets are retained. Heartbeats, cancellation grace, ownership expiry, polling, debounce and negative-test deadlines retain their meanings and values. Provider retries already share one original total deadline; they do not receive a fresh total for every retry. WaveSpeed's longer background media allowance remains independent from LLM model-turn dispatch.

## Verification record

Focused RED runs reproduced missing power protection, unexpected-helper loss, decoded-media premature timeout, configured ten-minute model preemption, provider/transport and workflow-batch preemption, and serial tool-phase preemption before their fixes.

After the final corresponding source changes:

- Power-owner and producer lifecycle: **16 passed**, including real macOS assertions and the unexpected-helper race.
- Media probe, frame extraction and full-decode budgets: **23 passed**, including actual FFmpeg frame/scene output and cancellation regressions.
- Agent contracts: **31 passed**. Selected model/time/recovery regressions: **18 passed**, including a 600-second response within the new host allowance and retention of the old 300-second finite allowance.
- Provider, search, resource transport and complete workflow refresh: **256 passed across 9 files**. Two loopback-listener sandbox restrictions in the first run were resolved by rerunning the same set with loopback permission.
- Tool phase runners: **22 passed**. Playwright discovery loaded **10 tests across 6 changed specs** without executing E2E.
- Source status, immutable refresh history and producer tracking: **8 passed**.
- Typecheck, desktop build and whitespace checks: passed.

The complete native test file passed **2/2 tests** in **1,315.41 seconds**: the unchanged **45-step lifecycle** passed in 1,219.342 seconds, followed by the **7-step focused history** case in 85.230 seconds. The final code's separate **3-step smoke plus 7-step history** run also passed **2/2 tests** in 133.42 seconds. These cover actual native move/trash/restore, source changes, revocation, retained original media, archived history and original-result lookup. The final native fixture retains its original 45-minute owner allowance and every lifecycle assertion; no deadline was reduced. The new-host ceiling increase does not shorten any native or fixture allowance.

Commands and original logs:

```text
pnpm exec vitest run apps/desktop/test/utility/creation-source-native-refresh.test.ts
/private/tmp/onepix-source-refresh-full-20261109.log — exit0,2 passed

ONEPIX_REFRESH_SMOKE=1 pnpm exec vitest run apps/desktop/test/utility/creation-source-native-refresh.test.ts
/private/tmp/onepix-source-refresh-postchange-smoke-history.log — exit0,2 passed
```

Full suites, full Electron E2E, packaging and release/evidence gates were omitted under `AGENTS.md`: the executed checks cover the affected runtime and verification paths. These are development verification results, not Candidate/trusted release evidence.

Logs are retained under `/private/tmp/onepix-timeout-*.log` and `/private/tmp/onepix-source-refresh-*.log`. Native fixture packets retain the original child launch/exit, source snapshots and boundary observations. No user data was cleared to obtain passing results.
