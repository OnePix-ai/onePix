# Provider capability and editable settings — implementation verification

Implemented against main a8a74b341cb2449473b110ff1125b71c3840a0ac in the existing isolated worktree. Existing settings navigation, provider cards, one-click creation and plan-review workflow remain.

## Result

Planning eligibility now uses versioned, exact-binding JSON Object evidence rather than model-name or copied JSON-modality declarations. Unknown/default selections remain visible and persist as pending. A provider card offers explicit exact-model verification with a one-call cost notice; no verification runs on startup/save/catalog refresh. Requests use native credentials, fixed protocol requests, strict nonce/nested output validation, one submission, a 30-second maximum and 256 output tokens. Authentication/rate limits/timeouts/bad output remain unknown; only explicit response-format rejection records unsupported. The first verifier covers JSON Object on implemented chat transports; JSON Schema/tools/vision and unsupported protocols receive no inferred support.

Main accepts exact IDs plus literal one-call authorization, verifies the Utility snapshot/fingerprint, and persists definitive proof through serialized prepare/persist/activate. Cancellation propagates to the native request; cancellation during persistence/activation restores the previous snapshot. Refresh retains only applicable proof for the same exact model. Address/credential/API-contract changes invalidate current proof without mutating historical snapshots; aliases/limits do not. Response model aliases and Azure deployment/canonical names do not incorrectly invalidate proof for the exact requested model.

Custom verified:false text identities remain unchanged and are usable as explicit text candidates. Structured planning still requires bound supported evidence. Explicit pending catalog metadata blocks product placeholders; unverified nontext capabilities stay unavailable. Durable creation/evaluation identities retain exact provider/model/snapshot/digest checks.

Saved provider concurrency/appropriate total timeout and permitted URLs remain editable. Fixed official addresses stay constrained with an explanation. Saved-card validation ignores hidden model-ID placeholders while retaining enable-time validation.

## Review

An independent reviewer reproduced four P2 findings and rechecked the fixes: refresh default reconciliation using merged proof; cancellation rollback during commit/activation; quadratic catalog fingerprint processing; custom unverified text selection gates. A final supplemental review checked durable model identity. No remaining blocking finding was reported.

Evidence normalization now validates one profile and hashes bounded execution bindings per model. Non-timing traversal/digest regressions preserve correctness; a local diagnostic measured 600-model normalization from seconds to tens of milliseconds. This is development diagnosis, not a performance qualification gate.

## Executed verification

- Final integrated affected/direct unit set: 50 files, 1,673 tests passed, structured report in test-results/provider-capability-settings-20261023/unit-regressions.json.
- Six additional direct creation/evaluation consumer files: 97 tests passed after explicit proof fixtures/current in-memory journal schema projection. Historical golden JSON remains untouched. Together: 56 files, 1,770 tests with passing latest results.
- Strict pnpm typecheck and pnpm build passed after the final production edits; git diff --check passed.
- Actual provider component, actual stylesheet and real native safe projection in an isolated Electron window: 1280/390 widths, light/dark, no horizontal overflow/runtime errors, explicit exact-model one-call action verified. Native API is mocked and all network requests blocked in this visual fixture.
- Full built-app startup/DOM inspection reached the real task UI. Full settings interaction and screenshot were blocked by the QA process entering macOS SecItemAdd (one-second local stack diagnosis); this run is not counted as full-app settings visual acceptance. Component screenshots and exact limitation are preserved under test-results/provider-capability-settings-20261023/.

No live/paid model requests or real credentials were used. Full suites, E2E, verify:task, Agent Creation/Release Hardening, stability/performance and supply-chain evidence gates were omitted because these are focused development fixes. Local packaging/startup smoke and installation are delivery checks, not Candidate/trusted release evidence.

## Package-boundary follow-up

The first local archive was rejected before installation: new provider capability sources were missing explicit governance registration, and the Renderer card's one-call authorization object used the same property name as forbidden HTTP authorization material. Added exactly four reviewed source paths to the existing closed scanner list, retaining sensitive-capture negatives and sealed manifest checks. Renamed the required strict request property to probe_authorization across IPC/Utility/Renderer; the one-call limits and protected native authority remain identical. The unchanged Renderer material scanner now covers the actual transformed card in a new regression. Independent follow-up review found no authority regression.

After these changes: 328 direct protocol/IPC/Renderer checks and 46 remaining boundary/supervisor checks passed; governance contracts/direct policy regressions passed 102 checks. Typecheck/build and the four isolated Electron visual scenarios were rerun. The rejected archive is retained as local diagnostic evidence and was never installed.
