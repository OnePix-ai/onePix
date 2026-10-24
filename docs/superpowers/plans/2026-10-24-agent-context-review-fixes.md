# Agent context review fixes

**Goal:** Fix the seven confirmed review findings, verify affected paths, independently review, merge main and push as requested.
**Spec:** The seven confirmed findings reported in this conversation, the existing docs/superpowers/specs/2026-10-24-agent-context-efficiency-design.md, and root AGENTS.md.
**Workspace:** codex/production-loop, starting at 1f39730a. origin/main and local main are both b1f7357c after fetch.

## Constraints

- Preserve layout, existing components and Chinese/English language switching; add no new controls.
- Preserve original data, scope checks, budgets, approval policy and no-replay of uncertain requests.
- Use focused RED→GREEN tests and direct regressions; no paid provider call, video generation, packaging or full release suites.
- The user already authorizes continuous fixes, committing, merging main and pushing. No further permission step is needed.

## Review focus

- A task reasoning selection must cross renderer, IPC, domain and stored composition without throwing.
- Model renames, large refreshed catalogs and edits made during an asynchronous save must not lose or misbind settings.
- Explicit selected knowledge must not depend on unrelated discovery pages; collection membership and access remain checked.
- An indexed match at an exact UTF-8 page boundary must retain the complete matching text and valid source proofs.
- Unknown compression remains non-replayable while its UI status permits the authorized recovery path; original stage responses stay readable.

## Tasks

- [x] Task 1: Publish optional auto/fast/deep task reasoning in the domain composition contract. Add composition/IPC and renderer-path regressions, confirm RED then GREEN.
- [x] Task 2: Bind advanced provider settings to the current edited model identities and submit only dirty entries. Cover rename+edit, 65+ catalogs, reset/save behavior, and preserve concurrent edits. Confirm RED then GREEN.
- [x] Task 3: Restore phase.feedback.response in paged original history reads, preserving exact event IDs, byte offsets and scope. Confirm RED then GREEN.
- [x] Task 4: Persist an unknown-compression marker in the durable continuation, clear it only on explicitly authorized fresh recovery, and project model_result_unknown without replay. Add real reducer/runner/view tests. Confirm RED then GREEN.
- [x] Task 5: Retain indexed keyword evidence across original byte-page boundaries using exact verified source ranges. Add English/Chinese/Unicode boundary tests without broadening resource scope. Confirm RED then GREEN.
- [x] Task 6: Query explicitly selected knowledge documents directly, paginate explicit collection members independently, and keep bounded automatic discovery. Add late-catalog-selection and existing scope/revocation regressions. Confirm RED then GREEN.
- [x] Task 7: Run final affected regressions and strict typecheck, obtain an independent review, and prepare the reviewed fix for the already-authorized main integration. Merge/push and remote identity are checked after this plan is committed.

## Execution record

Ruling: Reuse the existing isolated worktree and execute inline, with one fresh independent review at the end. Earlier user authorization covers merge/push; do not repeat confirmation. Keep ignored evidence/profiles in place instead of deleting the managed worktree.
Ruling: Root AGENTS.md affected-check policy overrides skill defaults requesting full suites. A development build is only needed if integration or review identifies a compiled-artifact risk.
Pre-flight: Tasks 1 and 2 share model settings intent but distinct contracts; Task 4 uses the history/read guarantees from Task 3; Tasks 5 and 6 share knowledge-owner source checks. Keep final checks on their combined tree.

Task 1: RED strict composition failure; GREEN four direct files (54 tests at that point), including actual create IPC parsing and fast/deep renderer interaction.
Task 2: RED rename, sparse 65-model save, and update contract cases; GREEN provider UI/service/contract regressions. Update requests allow atomic deliberate edits up to the existing 10,000-model catalog bound; ordinary saves send only dirty rows.
Task 3: RED stage reply unavailable; GREEN exact/sequence original history reads with original byte proof.
Task 4: RED settled unknown compression projected ready; GREEN reducer, view, runner no-replay/restart and real file-store persistence.
Task 5: All three real owner/index English/Chinese/Unicode boundary cases RED; source-range bridge fix then 2 files / 33 tests GREEN, including progressive actual owner loading.
Task 6: Late document and collection members RED; direct document reads and separately counted direct_documents, independent collection paging, bounded automatic discovery and 128 queried-document cap GREEN (5 files / 17 tests, including real scope/revocation/source-proof and shared planning consumers).
Independent review found two additional edge cases within Tasks 2/4. Both were reproduced before correction: catalog refresh retained removed model drafts, and nested review compaction uncertainty left an unrecoverable conversation cursor. The provider editor now merges only surviving exact IDs; the reducer retires only the idle failed nested lane while retaining uncertainty, time and all outer operations. Fresh independent re-review reports no remaining actionable findings. Additional final regressions are recorded before integration.

Final development verification: 11 files / 211 direct tests GREEN; after the review corrections, the last affected settings/journal/view/persistence set is 4 files / 110 tests GREEN, fresh-intent reconciliation is 8 selected tests GREEN, and the runner feedback/no-replay/failure subset is 3 tests GREEN. The full 93-test CreationRunner file also passed before the two final review corrections; relevant paths were then rerun as described. Knowledge checks are the 33-test owner/source boundary set and 17-test planning set above. Counts overlap and are not additive. Final strict pnpm typecheck, pnpm build and git diff --check all pass. No remaining actionable findings in independent re-review.
Omitted intentionally: full repository suites, E2E, packaging/install, release evidence gates and paid API calls. These fixes have direct unit/integration regressions; the user requested code integration, not another installation or paid generation. This is development evidence only.
Integration procedure: commit this reviewed tree, fast-forward the clean local main from b1f7357c, run a focused merged-tree smoke regression, push main without force, then compare local main and remote refs/heads/main. Preserve the managed worktree and ignored evidence.
