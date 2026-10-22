# Independent final branch review

Initial whole-branch review: baseline `9b34f551` → immutable head `f35ec831f50a354b8d06c1fe467b0361ba31844e`, followed by focused repair reviews through `789a20c3`, on 2026-10-23. **Final independent code-review verdict at `789a20c3`: READY.** Both original findings and the promotion repair regression are closed. The findings below preserve the review history; the final closure section is authoritative. Parent-owned final verification must pass before integration.

## Findings

### [P1] Bind the requested scope to the same directive and target

Location: `packages/node-engine/src/internal/utility/resources/resource-management-intent.ts:80–95` (immutable reviewed head).

The global-scope check accepts `global` in any clause matching the kind/action, and target matching independently accepts the target in any such clause. Therefore the production guard authorizes global `trash` of `alpha` for the original instruction `Archive knowledge ID alpha in this project; archive knowledge ID beta in global.` The global grant in the Creator access context is correctly true because this message does request a global action, but it only authorizes that action on beta. A second direct reproduction also accepts a project `trash` of alpha for `Archive global knowledge ID alpha.`: project requests merely have to equal the task scope and are not checked against the explicit global qualifier.

Resource IDs can repeat across project/global scopes; a model choosing the wrong scoped ref can therefore archive or edit an unrelated resource even though its original user evidence passes every shared guard. The guard is shared by raw resource mutations, authoring target checks, and asset maintenance in both Utility and Main. Filter to the directive identifying the requested target/action, then enforce its source/target scope semantics (including copy/clone destination scope); reject an explicitly different scope. Add English and Chinese compound-instruction regressions and inverse project/global cases.

Validation: direct Node invocation of the production `requireCreationManagementIntent` returned `ALLOWED` for both cases above. No storage or provider calls were involved. The author implementer started a fix after this finding was reported; those uncommitted edits are outside this immutable-head verdict.

### [P2] Return a known rejection for proven asset pre-admission denials

Location: `packages/node-engine/src/internal/utility/assets/commands.ts:40–42`, with recovery at `:68–70`.

`management()` throws `CreationManagementIntentError` before Main admission or any write when, for example, a model requests `assets.archive` under an ordinary `Create a video with Cup` user request. Because these definitions are keyed writes, `AgentCommandRegistry.executeCreation` catches that exception as `unknown / durable_command_reply_unknown`. The Creator then exits with `operation_pending`. Recovery only looks for management, lifecycle and flow receipts, all absent for this rejected action; the host command definition converts absence back to unknown. The conversation cannot continue to explain the refusal or correct its action despite the operation being provably unstarted. The existing real-entry denial test only asserts that the result is not succeeded, so it permits this stuck state.

Normalize only a typed denial for which pure reads prove no original management admission/effect exists, and expose the same terminal rejection during original lookup/recovery. Preserve unknown for post-admission errors, uncertain writes, corruption and revoked/unverifiable authority. This mirrors the narrow distinction already implemented for `resources.author` and raw resource mutations; do not broadly catch asset errors as harmless failures.

Validation: a tiny Node reproduction used production `createCreatorAssetCommands` and `AgentCommandRegistry`, a host-bound generic user request and a temporary empty root. Result: `{"outcome":{"status":"unknown","output":{"reason":"durable_command_reply_unknown"}},"bridgeCalls":0,"files":[]}`. The recovery consequence was traced through the production lookup/reconcile definitions and the Creator's `operation_pending` return. No native publication, provider or real user data was used.

## Scope and assessment

Read root `AGENTS.md`, the approved implementation plan, spec including actual boundaries, verification report, full changed-file footprint, and all 78 production-file diffs in bounded chunks. The diff had 3,129 lines; truncated output portions were reread separately. Followed concrete integration paths into the unchanged command registry, Creator runner, resource owner and settings selection logic. Did not rely on prior specialist-review approvals.

The implementation substantially covers approved A–D: managed discovery separates resources from media and carries exact refs/coverage; explicit selection and readiness remain checked; authoring owns source bytes and preserves owner validation/indexing boundaries; immutable media edits/copies retain prior versions and lifecycle transitions have durable CAS receipts; conversation cards come from linked host observations and preserve saved/read/applied distinctions. Existing navigation and creation execution paths remain integrated rather than replaced. The two findings above are authority/recovery gaps, so this head is not ready for integration despite the otherwise complete coverage.

Executed only the two focused production-function reproductions described above. The first attempt at the registry reproduction used a malformed test idempotency key and failed schema validation before execution; the corrected 64-hex key reproduced the actual issue. No repository source/tests or Git state were edited by this reviewer; only this review report was written. Small temporary fixture roots contain no user data.

Did not run test suites, native tests, typecheck, desktop build, E2E, packaging, paid providers or release gates: the parent owns that already recorded evidence, and this review needed only narrow probes for concrete doubts. Parent-reported checks are supporting context, not independently rerun evidence. Fix both findings, rerun the direct affected regressions after final edits, and obtain a focused independent re-review before marking the branch ready.

## P1 follow-up: copy source scope

A further production-guard probe confirmed the source half of the same finding: `Copy global asset ID alpha to this project` is accepted by `requireAssetManagementIntent` when the supplied `command.version` is actually project-scoped alpha. The request passed into the shared guard carries destination `scope` and target `{id,name}`, but omits the actual source scope. Consequently fixing destination checks alone cannot reject this wrong-source selection. Propagate exact source scope for copy/clone targets and match explicit global/project-ID source qualifiers independently of the destination. This probe ran while the same-clause fix was in progress and remains part of P1, not a third finding.

## Focused P1 re-review — `f35ec831..4e9854f9`

Read the complete 43 KB repair package (8 files, 2 commits), including direct guard, raw mutation replay and protected style clone regressions. Target matching now narrows the accepted directive before destination scope validation; exact source scope is propagated through raw resource mutations, authoring and asset authority and retained in resource management admissions. The original cross-clause and wrong-source mechanisms are addressed. Ambiguous targeted mixed-kind lists are conservatively refused while targetless multi-kind saves remain supported.

**Scoped verdict: one repair regression remains; do not close P1 yet.**

### [P2] Preserve the separate project source and global destination of `assets.promote`

Location at `4e9854f9`: `packages/node-engine/src/internal/utility/resources/resource-management-intent.ts:109–121` (the `copy`/sourceText/destinationText branch).

Only copy and clone use distinct source and destination clauses. Promotion also reads a project source and creates a new global identity, but currently goes through the non-copy branch, which applies the whole directive to both checks. `Promote asset ID alpha to global`, with a project-scoped alpha and a valid independent `asset_publication.write_global=true` grant, fails `creation_management_scope_not_requested`: global is needed to match the destination but cannot match the project source. `将项目素材 ID alpha 发布到全局` is likewise rejected. This breaks the existing authorized promotion operation after the repair. Classify promotion as a source-to-destination operation while keeping its independent publication grant and explicit global consent; add positive and wrong-source regressions through the actual asset authority.

Validation: direct Node calls to production `requireAssetManagementIntent` reproduced both refusals. No tests suites, providers, native work or user data were involved. The original P2 pre-admission rejection fix remains pending separate review; this is not whole-branch approval.


## Final focused closure — `4e9854f9..789a20c3`

Read the complete final repair delta (55 KB, 8 files, 4 commits), limited to the residual P1/P2 issues and their direct tests. No additional actionable finding remains in the reviewed branch.

- **P1 closed.** Same-target directive filtering precedes scope checks; exact source scope is carried into host authority and durable raw-resource admissions. Copy, clone and promotion now separate source and destination scope. Promotion preserves the independent publication grant and explicit global destination requirement. Exact project IDs and inverse source-scope cases are covered. The English `as` destination-name case cannot substitute the new name for the source identity. Protected system style editing still clones into custom project scope through the existing owner.
- **Promotion repair regression closed.** `assets.promote` now uses source/destination semantics rather than requiring its project source to equal its global destination; rebind remains tied to its existing resource scope.
- **P2 closed.** `assetManagementPreAdmissionRejection` runs in execute, lookup and reconcile. It accepts only a static whitelist of typed management denials, first proves original admission absent, then checks absence again before returning a known `saved:false/applied:false` rejection. Existing admission, malformed storage and post-admission exceptions fall through to the existing uncertain-result handling; recovery does not resubmit effects. An absent original user event is handled only after authenticated execution binding, which distinguishes absence from unreadable journal evidence. There is no broad catch around publication or lifecycle writes.

Independent final narrow verification used production functions in one Node probe: three original wrong-scope/source cases now reject; both English and Chinese project-to-global promotions now pass; actual Creator asset command definitions through `AgentCommandRegistry` return known unapplied rejection in initial execution, pure lookup and recovery. Output: `{"scopeNegativeCases":3,"promotionPositiveCases":2,"assetRejectionPhases":["succeeded","succeeded","succeeded"],"bridgeCalls":0,"files":[],"result":"PASS"}`. Here `succeeded` means the command returned a definitive rejection payload, not that a library mutation succeeded. No resource success card can be projected from that payload.

Reviewed focused tests additionally assert existing/corrupt admissions remain unknown, post-admission effects are not retried, no-user-event rejection remains pure, and source/destination/grant negative cases. Parent-reported focused/native results were not independently rerun. No broad suites, providers, native jobs, typecheck, build or packaging were run by this reviewer; root is running final strict types, desktop build and directly affected integration checks for this head. This READY verdict is the independent spec/code-quality assessment, not Candidate or trusted release evidence, and does not assert results for those still parent-owned checks. No source edits were made by this reviewer.
