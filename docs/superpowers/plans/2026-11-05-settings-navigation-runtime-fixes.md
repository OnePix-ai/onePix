# Settings navigation and creation reliability fixes

**Goal:** Correct the reported task-model status, provider setup, knowledge navigation and creation startup failures without resetting user content.

**Approach:** Keep existing surfaces. Separate model invocation credentials from optional catalog refresh configuration. Use independent collection/document queries instead of deriving collection navigation from a mixed resource page. Trace creation startup from the saved task and immutable model pin before changing runtime behavior.

## Confirmed evidence

- `AgentModelSettings` renders verification status outside its collapsed panel and automatically probes an automatic selection. An inconclusive result becomes a failed state and blocks creation.
- `ResourceSettingsWorkbench` calls `restart()` when selecting a collection, resetting the mixed resource cursor and replacing the whole list with loading.
- The add-provider capability field only filters template choices; provider creation already derives capabilities from its selected template.
- The supplied official `ListArkAgentPlanModel` documentation (live fetch 2026-11-05) specifies POST `https://ark.cn-beijing.volcengineapi.com/?Action=ListArkAgentPlanModel&Version=2024-01-01`, and explicitly supports Access Key authentication only. Inference continues to use the independent Agent Plan API Key.
- The reported task's latest development diagnostic records a TypeError at `model_lease`, before model dispatch. Investigate its current pinned snapshot rather than assuming another model-output failure.

## Work and checks

- [x] Add failing renderer regressions for folded new-task settings, correct model identity, inconclusive verification and creating without a paid preflight.
- [x] Keep verification details inside expanded planning settings and preserve runtime authority.
- [x] Remove add-provider capability filtering, preserving actual model capability routing; run add/provider direct regressions.
- [x] Collapse catalog-only AK/SK behind optional model-list configuration; prove saving/enabling an invocation API Key requires no catalog keys. Keep the documented list endpoint and signing boundary.
- [x] Separate collection navigation from document pagination; preserve stable selection, filters, DOM and scroll while documents change. Test native query scoping/pagination and renderer race/state behavior.
- [x] Reproduce the creation model-lease failure with sanitized facts, add failing regression, fix its source and verify original snapshot/model authority remains enforced.
- [x] Review the combined diff, run affected tests, strict TypeScript and desktop build. Full E2E, release gates and packaging are omitted unless changed systems require them.
- [ ] Commit, merge into current main and push under the user's standing authorization after checks pass.

No compatibility bridge is required. User source files, generated media and saved records are not rewritten or deleted.

## Results

The Creator failure was reproduced using the existing immutable task pin and real `UtilityProviderHost`, with network and credential access disabled. Template assertion filled an optional catalog edition default into the registration closure; the closure then differed from the exact snapshot used by registry invocation. Registration now pins the exact safe profile, validates the template separately, and retains all original canonical context/model guards. The original model can be restored without changing its snapshot or data.

Unknown planning evidence is permitted only as an attempt using the original budgeted JSON request and schema checks. Snapshot and leased descriptor must agree on the current execution fingerprint/state. Unsupported evidence on either side remains rejected; explicit selections do not silently change. Automatic prefers supported candidates.

Knowledge collection classification uses the exact immutable owner revision before pagination. Collection and document cursors are independent; classification cache holds at most 512 subtype/collection summaries and no source text. Shared revision updates rebase the collection navigation offset rather than resetting it. Different scopes may contain real same-named collections; no collection is merged or deleted by its display name.

Verification evidence (development only):

- Provider UI/form and documented catalog route: 6 files, 96 tests, `/private/tmp/onepix-settings-provider-final.log`.
- New-task/actual request/planning/evaluation: 9 files, 345 tests (implementer output), including actual createAgent → send with one original JSON call and no probe.
- Knowledge direct regressions: 7 files, 67 tests. The batch in `/private/tmp/onepix-knowledge-final.log` had 66 green and one added fixture using another document's attachment, correctly denied by the owner. Correcting only that fixture produced a green rerun in `/private/tmp/onepix-knowledge-scope-final.log`.
- Ark registration/registry/media/restore: 16 files, 342 tests (implementer output excerpts in `/private/tmp/onepix-ark-restoration-verification.log`); the final host fixture separately passed 53 tests after its type correction.
- The full `creation-runner-factory.test.ts` run was interrupted with SIGINT after it entered the unrelated native workspace Skill evidence matrix. It has no final passing result and is not counted as green. The 6 initialization/model-pin/recovery cases passed separately in `/private/tmp/onepix-settings-creation-runner-focused.log` (100 unrelated cases excluded).
- Strict TypeScript and desktop build exit 0, `/private/tmp/onepix-settings-navigation-types-final.log` and `/private/tmp/onepix-settings-navigation-build-final.log`.
- Independent review found no actionable P1/P2. Full repository/E2E/release/packaging gates are omitted: this request changes settings and runtime admission, and direct affected regressions cover those systems; no release package is being produced.
