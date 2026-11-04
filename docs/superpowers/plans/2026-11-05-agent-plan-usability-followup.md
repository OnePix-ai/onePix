# Agent Plan and resource usability follow-up

The subsequent user instruction confirms that this unreleased product does not need compatibility with old vector settings or snapshots. The later [current-contract cleanup](2026-11-05-remove-vector-compatibility.md) removes the migration and frozen-reader exceptions described in this historical implementation record.

**Goal:** Make recovery conversational, organize knowledge collections/documents within the existing page, and remove the unused vector integration without damaging saved settings or user files.

**Architecture:** Preserve provider identity and deterministic execution, native idempotency and approvals. Retain the Plan-specific catalog API. Changes to the knowledge page stay inside its current workspace; no navigation relocation or new cloud dependency.

## API decisions from current official documentation

| API | Documented scope | Decision |
| --- | --- | --- |
| [Models API](https://ark.volcengine.com/region:cn-beijing/docs/models-api) | `GET /api/v3/models`; normal Ark API Key; visible model versions, domains, token limits and features | Useful for ordinary Ark deployments, but does not document Plan membership or acceptance of its dedicated Key. Keep the dedicated Plan catalog endpoint; do not invent `/api/plan/v3/models` or silently use a normal paid endpoint. |
| [Plan catalog](https://ark.volcengine.com/region:cn-beijing/docs/list-ark-agent-plan-model-api) | `ListArkAgentPlanModel`, Edition, Access Key authentication | Continue using this operation for Plan membership, retaining configured models and pending classification. Exclude the explicitly retired vector models. |
| [Messages token count](https://ark.volcengine.com/region:cn-beijing/docs/messages-count-tokens-api) | `POST /api/compatible/v1/messages/count_tokens`, matching Messages request body | Current Plan binding uses OpenAI Chat completions. Counting a translated Messages envelope would not establish the real Chat request budget; do not add a mandatory remote preflight or claim exact Chat counts. |
| [Plan search](https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-search) | Dedicated search via Skill/MCP; separate Harness entitlement and usage | Relevant to video topic research. Existing research adapters already use controlled tools; a new search service needs its own controlled provider/budget boundary. Do not install third-party runtimes or enable cloud services automatically. |
| [Agent invocation practice](https://ark.volcengine.com/region:cn-beijing/docs/agent-model-invocation-practice) | Exact reasoning replay, output bounds and stable tool definitions | Preserve current bounded outputs and recovery. The application currently drives JSON actions through its own loop, so introducing unrelated encrypted history without a matching native message history would be incorrect. |

## UI and behavior decisions

- Knowledge uses adjacent collection and document panes, preserving the existing project/search/source/time/scope filters, same-page document semantics and existing editor. Tabs would hide the parent collection while browsing documents; adjacent panes retain that context. Narrow workspaces stack the panes.
- Remove standalone Agent operation/planning recovery buttons. Keep a short conversational status. Explicit user recovery messages replay the exact retained request through existing idempotency checks; ordinary new requirements still reach the Agent. Persist the user control message once without modifying the creator journal or invalidating the original planning authority.
- Remove Ark vector models, adapter, unused generic port/registry resolver and default selector because production retrieval has no consumer. Normalize only the retired models/default on settings load before strict validation. Frozen task snapshots retain their original digest and an exact read-only retired annotation, excluded from candidates and runtime registration, so existing text/video tasks can continue. Do not mutate source input or delete configuration files, source documents or media. TTS/ASR and other defaults remain.

## Tasks

- [x] Recovery worker: identify the button-producing state, add failing conversation tests, implement exact-request conversational recovery and run direct regressions. Native control records use independent metadata, fixed request identity, a client display send time and a separate host record time. Recording rebases only the metadata CAS revision and cannot overwrite another pending business recovery.
- [x] Knowledge worker: add split-view behavior coverage, implement responsive panes and preserve filters/selection/pagination/editor interactions. Direct behavior/owner regressions and a focused real Electron width/font test passed; a further RED/GREEN case fixes renamed collection headings while retaining the original import reference.
- [x] Vector worker: remove unused integration, add exact saved-configuration normalization and prove other provider/default data survives. Final 10-file regression set passed 306 tests, including real file reopen, immutable frozen snapshot restore, text execution and video binding preservation.
- [x] Root: test-first exclude retired vectors from remote catalog, add localized recovery status and record API decisions. The smallest retired-list test failed before the change; the catalog and authority regressions then passed (13 tests).
- [x] Final: independent review, affected tests, strict TypeScript and desktop build after final code. Integration uses the existing user authorization to fast-forward main and push after committing this verified tree.

## Verification boundaries

Cover recovery after a lost IPC response, exact edited-input replay, no implicit approval or duplicate unknown operation, retained knowledge selection after opening a document, mixed page filtering, old vector settings with other enabled models, and repeated catalog refresh. Use controlled transports. Full repository/E2E/release/packaging gates and live paid API calls are outside this directly affected verification scope.

## Verification results

- Recovery renderer: 208 tests across six directly affected files passed. The initial combined run had one obsolete exact request assertion missing `sent_at`; updating that assertion and rerunning the complete 69-test route file passed. The other five files' 139 tests were already green. Logs: `/private/tmp/onepix-conversation-recovery-final-renderer.log`, `/private/tmp/onepix-conversation-recovery-route-final.log`.
- Work/assessment action identities: 8 tests passed (`/private/tmp/onepix-conversation-recovery-work-controls.log`). Identities are captured when the user initiates an action, so replay cannot construct a different operation ID.
- Native recovery: 9 focused cases plus one strict forged-Continue negative case passed (`/private/tmp/onepix-conversation-recovery-native-final.log`, `/private/tmp/onepix-conversation-recovery-forged-control.log`). A prior native-helper exit under concurrent test load was reproduced as a failed check, then the complete affected cases passed in the quieter rerun without changing guard policies.
- Task metadata/contracts/Main/preload/legacy send: 61 tests passed (`/private/tmp/onepix-agent-followup-boundaries-final.log`).
- Vector removal: 306 tests passed across ten files (`/private/tmp/onepix-retire-embedding-final-regression.log`). After the final template capability narrowing fix, provider contracts, pinned/remote catalog and frozen settings regressions passed again: 76 tests (`/private/tmp/onepix-agent-followup-provider-final.log`). These sets overlap and must not be summed as unique tests.
- Knowledge: direct knowledge/page/editor/memory tests and owner lifecycle passed; final rename/import-reference regression passed all 5 knowledge tests (`/private/tmp/onepix-knowledge-rename-final.log`). One real Electron test proved 1440px adjacent panes, 390px stacking, no horizontal overflow, and global font-size changes (`/private/tmp/onepix-knowledge-split-layout.log`).
- Independent source review covered the layout/API decisions, frozen snapshot integrity and all five reported recovery findings. The latter five were fixed with regression cases before clean re-review.
- Desktop build and strict TypeScript passed after the final code/test changes (`/private/tmp/onepix-agent-followup-build-final.log`, `/private/tmp/onepix-agent-followup-types-final.log`). Final `git diff --check` passed. All evidence is development verification, not Candidate or trusted release evidence. No user credential or paid/live model was used.
