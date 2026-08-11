# Migration Completion Cleanup Audit

Status: **cleanup complete; final local audit PASS**

This record captures the Task 7 cleanup evidence. The subsequent
[final completion audit](final-completion-audit.md) is authoritative for the
whole branch and keeps unavailable trusted-target evidence explicit.

## Characterization and process artifacts

- Removed 41 tracked files under the retired characterization root: 35 executable-source artifacts and six configuration/media fixtures.
- Removed nine tracked SDD reports from earlier plans.
- Removed the three now-empty ignored SDD directories belonging to those earlier plans.
- Removed inspected `coverage/` and `test-results/` residue after focused verification.
- Preserved the active migration worktree, the current plan ledger, dependency installs, and the verified FFmpeg cache for Task 8 verification.
- Every tracked deletion is recoverable from base commit `9c66c56a8c450c3b986696792a0a908354d1b439`.

The frozen coverage map remains repository-owned. Its verifier now requires every mapped legacy artifact to be absent while every mapped TypeScript replacement test and fixture remains present.

## Branch equivalence

All required commands were run against local `main` before cleanup. Empty results are recorded explicitly; no command produced a `+` line.

```text
git cherry main codex/m5a-evidence-gate-redesign
(no output)
git cherry main codex/m5b-workflow-providers
(no output)
git cherry main codex/m5c-task6
(no output)
git cherry main codex/m5c-task7
(no output)
git cherry main codex/m5c-task8
(no output)
git cherry main codex/m5c-task9
(no output)
git cherry main codex/m5c-task10
(no output)
git cherry main codex/m5c-task11
- f300278cc28ae848d5a0f12c83faec81fc50632a
- b996ab6864a1a430cec959e160ffa06d44242a04
- 1e61de6e0d81d44a525cc9dc94d5ac2cee826d97
- 58f93aa176deaa2912eec46cfa5a214babf7dba7
git cherry main codex/m5c-task12
(no output)
git cherry main codex/m5c-task13
(no output)
git cherry main codex/m5c-task14
(no output)
git cherry main codex/m5c-task15
(no output)
git cherry main codex/m5c-task16
(no output)
git cherry main codex/m5c-task17
(no output)
git cherry main codex/m5c-task18
(no output)
```

The two registered old worktrees were clean before removal:

- `codex/m5a-evidence-gate-redesign` at `2d35012c84ca8bc4b0e208c26db13ffab29125af`
- `codex/m5b-workflow-providers` at `efaa6161a075565ef0c22a7b3900b344e27fcbba`

Both were removed with `git worktree remove`. `git worktree prune` then removed 11 registrations whose temporary directories no longer existed. The 15 listed local migration branches were deleted only after a fresh repeat of the same no-`+` evidence. No remote branch was deleted or changed. Registered worktrees after cleanup are only `main` and the active migration worktree.

## External read-only boundary

The legacy source implementation was inspected read-only before and after cleanup:

```text
branch: main...origin/main [ahead 2]
HEAD: 671ea9f1484ea5f07faacdd48a0a7a203aa488dd
diff --stat: empty
```

The before and after identity and working-tree state are identical.

## Verification evidence

- Current-tree contract RED: 86 violations before cleanup.
- Coverage deletion contract RED: the first mapped artifact existed when absence was required.
- Coverage deletion contract GREEN: 15 tests passed after deletion.
- Frozen manifest repair GREEN: 132 M2/M3/M4 tests passed after correcting the reviewed workflow-inventory digest.
- Every unique replacement test named by the coverage map: 36 files, 1,048 tests passed.
- Task 4 focused gates: 12 files, 453 tests passed.
- Task 5 focused gates: eight files, 35 tests passed.
- Task 6 focused gates: five files, 68 tests passed.
- Scrub regression: 10 files, 286 tests passed with one expected skip.
- Task 7 boundary suite: eight files, 101 tests passed.
- TypeScript typecheck passed.

The enforced migration scan and final whitespace checks were rerun immediately before the Task 7 commit. Task 8 subsequently completed the whole-branch local decision; the verified FFmpeg cache remained an intentional local runtime dependency rather than a tracked deliverable.

## Specification-review remediation

Task 7 review found that the positive template projection contract had been removed with its live source input and that retained historical plans still contained obsolete operational instructions. The remediation remains self-contained:

- `tests/fixtures/compatibility/templates/projection-cases.json` stores three reviewed template inputs as manifest-bound compressed bytes: a square image, the hidden portrait asset, and `video_default` with reviewed `512x288` media metadata.
- `packages/resources/test/legacy-template-import.test.ts` exercises the real importer and projector, including reviewed source identity, exact source/file digests and size, exact deterministic manifest digest, canvas/media content, hidden ID handling, strict manifest output, and repeat determinism.
- `tests/contract/m3-legacy-template.contract.test.ts` sends the same repository-owned reviewed input through the real projector, strict manifest parser, and importer.
- The first review fix was incomplete: its three positive cases all used the `1024x1024` fallback value. Round two captured a new RED with two missing-`video_default` failures, then restored GREEN using literal, hand-reviewed `512x288` expectations through the real projector, importer, and strict parser. No production API change was required.
- The first documentation audit also omitted `docs/release/**` and therefore its zero-stale claim was invalid. Round two manually reviewed every documentation hunk changed by `acb161e` and all 68 tracked retained files under release, superpowers specifications/plans, development/architecture guides, and migration audits.
- Three final searches independently cover direct roots/environment/tool phases, runnable removed runner/live-pair procedures, and known corruption shapes. All three produce no output. Historical Python/runtime/file-format decisions remain explicit where useful, while current instructions use repository-owned frozen fixtures and current onePix commands.
- The active Task 7/Task 8 plan retained its execution-time wording; the final completion audit records the completed local result.

Fresh remediation verification: focused positive template tests 13/13; frozen coverage contract 15/15; Task 7 boundary suite 101/101; enforced scanner `[]`; typecheck and diff checks exit 0. The external legacy source implementation remains at `671ea9f1484ea5f07faacdd48a0a7a203aa488dd` with its prior branch status and empty diff.

## Quality hardening

The coverage verifier now exact-binds the complete ordered legacy-artifact/test/fixture table. The current-tree scanner includes cached and nonignored untracked files, enforces one README occurrence, rejects operational name construction and runnable fenced Markdown commands, while preserving the reviewed tracked-only loader API. Template test bytes use one bounded, strict base64/gzip decoder with exact size and SHA checks. M6B/C/D plans now require frozen `legacy` records and current TypeScript runners.

Current read-only snapshot: `main` is `fff64f77969f960ebb13d1b99afa770e19bed71e`; registered worktrees are only `main` and the active migration worktree. The sibling remains `671ea9f1484ea5f07faacdd48a0a7a203aa488dd`. The pre-deletion cherry results and remote-ref statements above are historical captured evidence: deleted local refs prevent independent recomputation, and no contemporaneous before/after remote-ref inventory was recorded. The final completion audit is the current authority.
