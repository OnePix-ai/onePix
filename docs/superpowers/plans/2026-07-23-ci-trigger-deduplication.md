# onePix CI Trigger Deduplication Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop duplicate feature-branch GitHub Actions runs while preserving pull-request preflight, trusted `main` evidence, Windows baseline review, and legally approved desktop publication.

**Architecture:** Treat workflow event configuration as a tested contract alongside the existing package, provenance, permission, and publication assertions. Both workflows will accept pushes only from `main`; pull-request behavior remains workflow-specific, and desktop manual dispatch remains unchanged. Remote rollout validation measures the number and event type of created runs independently from runner conclusions, because organization billing can reject a correctly triggered run before execution.

**Tech Stack:** GitHub Actions YAML, Node.js 24, pnpm 11, TypeScript 7 strict mode, Vitest 4, `yaml` parser, GitHub CLI.

## Global Constraints

- Work only in `/Users/wangyl/Code/onePix`; treat `/Users/wangyl/Code/Pixelle-Video` as read-only compatibility evidence.
- Keep the product name exactly `onePix` / `一素`.
- Keep `pnpm-workspace.yaml` `allowBuilds` exactly `electron`, `electron-winstaller`, and `esbuild`.
- Preserve every existing job, matrix target, command, permission, evidence schema, checkout ref, legal release gate, and Windows baseline-review condition.
- Keep `.github/workflows/desktop-build.yml` `workflow_dispatch` inputs and approved-package publication behavior unchanged.
- Keep `.github/workflows/m3-visual-windows.yml` pull-request event types exactly `opened`, `synchronize`, `reopened`, and `labeled`.
- Both workflow push allowlists must be exactly `["main"]`; no `codex/**` or other feature-branch push trigger may remain.
- A feature branch without a pull request intentionally receives no automatic CI.
- Use TDD: prove the trigger contract fails before editing either workflow, then make only the two-line YAML removal needed for green.
- Treat GitHub run creation and runner execution as separate facts. Billing rejection may affect conclusions, but it must not change the expected event cardinality.

---

## File Structure and Responsibilities

```text
tests/contract/package-config.test.ts
  Parses both workflow files and locks their trigger policy together with the
  existing matrix, provenance, permission, publication, and baseline-review
  invariants.

.github/workflows/desktop-build.yml
  Runs native package evidence for pull requests and trusted main pushes, and
  retains legally approved manual publication for an exact main commit.

.github/workflows/m3-visual-windows.yml
  Runs Windows visual evidence for pull requests and trusted main pushes, and
  retains the labeled pull-request path for reviewed baseline bundles.
```

## Task 1: Lock and Implement the Trigger Contract

**Files:**
- Modify: `tests/contract/package-config.test.ts:114-139`
- Modify: `tests/contract/package-config.test.ts:408-417`
- Modify: `tests/contract/package-config.test.ts:660-674`
- Modify: `.github/workflows/desktop-build.yml:15-19`
- Modify: `.github/workflows/m3-visual-windows.yml:3-13`

**Interfaces:**
- Consumes: YAML workflow documents parsed by `parse()` from the existing `yaml` package.
- Produces: `WorkflowTriggers`, where `push.branches` is `string[]` and `pull_request` is either `null` or `{ types?: string[] }`.
- Produces: a desktop trigger contract with empty `pull_request`, exact `push.branches`, and the existing `workflow_dispatch.inputs`.
- Produces: a Windows visual trigger contract with exact pull-request event types and exact `push.branches`.

- [ ] **Step 1: Add trigger types to the workflow test models**

Insert this interface after `CheckoutEnvironment`, then use it from both workflow models:

```ts
interface WorkflowTriggers {
  pull_request: null | {
    types?: string[];
  };
  push: {
    branches: string[];
  };
}

interface WindowsVisualWorkflowConfig {
  env: CheckoutEnvironment;
  on: WorkflowTriggers;
  jobs: {
    "reviewed-baseline-commit": {
      if: string;
      needs: string;
      "runs-on": string;
      steps: WorkflowStep[];
    };
    visual: {
      if: string;
      outputs: Record<string, string>;
      "runs-on": string;
      steps: WorkflowStep[];
    };
  };
  permissions: { contents: "read" };
}

interface WorkflowConfig {
  env: CheckoutEnvironment & { PIXELLE_REFERENCE_ROOT: string };
  on: WorkflowTriggers & {
    workflow_dispatch: {
      inputs: Record<string, Record<string, unknown>>;
    };
  };
  jobs: {
```

Keep the remainder of the existing `WorkflowConfig.jobs` and `permissions` declarations unchanged.

- [ ] **Step 2: Write the failing desktop trigger assertions**

Immediately after parsing `workflow` in `runs every package target on its matching native GitHub runner`, add:

```ts
expect(workflow.on.push.branches).toEqual(["main"]);
expect(workflow.on.pull_request).toBeNull();
expect(workflow.on.workflow_dispatch.inputs).toBeDefined();
expect(JSON.stringify(workflow.on.push)).not.toContain("codex/**");
```

Do not remove the existing detailed `workflow_dispatch` input assertions later in the same test. The new presence assertion protects the event shape; the existing assertions continue to protect its legal controls and exact values.

- [ ] **Step 3: Write the failing Windows visual trigger assertions**

Immediately after parsing `workflow` in `collects and accepts Windows visual baselines without repository write authority`, add:

```ts
expect(workflow.on.push.branches).toEqual(["main"]);
expect(workflow.on.pull_request).toEqual({
  types: ["opened", "synchronize", "reopened", "labeled"],
});
expect(JSON.stringify(workflow.on.push)).not.toContain("codex/**");
```

- [ ] **Step 4: Run the focused tests and prove the red state**

Run:

```bash
pnpm vitest run tests/contract/package-config.test.ts -t "runs every package target on its matching native GitHub runner|collects and accepts Windows visual baselines without repository write authority"
```

Expected: both selected tests fail at `push.branches`, receiving `["main", "codex/**"]` instead of `["main"]`. The TypeScript test file must compile, and failures must come from the new behavior assertions rather than malformed types or YAML parsing.

- [ ] **Step 5: Remove only the duplicate feature-branch push entries**

Change the desktop trigger to:

```yaml
  pull_request:
  push:
    branches:
      - main
```

Change the Windows visual trigger to:

```yaml
on:
  push:
    branches:
      - main
  pull_request:
    types:
      - opened
      - synchronize
      - reopened
      - labeled
```

No other workflow line changes in this task.

- [ ] **Step 6: Run the focused tests and prove the green state**

Run:

```bash
pnpm vitest run tests/contract/package-config.test.ts -t "runs every package target on its matching native GitHub runner|collects and accepts Windows visual baselines without repository write authority"
```

Expected: 2 selected tests pass. The remaining tests in the file may be reported as skipped by the name filter.

- [ ] **Step 7: Run the complete workflow contract file**

Run:

```bash
pnpm vitest run tests/contract/package-config.test.ts
```

Expected: all tests in `tests/contract/package-config.test.ts` pass, including existing native matrix, provenance, legal publication, and Windows baseline-review assertions.

- [ ] **Step 8: Verify repository-wide checks**

Run each command independently:

```bash
pnpm check
pnpm build
git diff --check
git status --short
```

Expected: `pnpm check`, `pnpm build`, and `git diff --check` exit 0. `git status --short` lists only the three scoped files:

```text
 M .github/workflows/desktop-build.yml
 M .github/workflows/m3-visual-windows.yml
 M tests/contract/package-config.test.ts
```

- [ ] **Step 9: Review the minimal diff**

Run:

```bash
git diff -- .github/workflows/desktop-build.yml .github/workflows/m3-visual-windows.yml tests/contract/package-config.test.ts
```

Expected: the two YAML files each remove only `- codex/**`; the TypeScript file adds only the trigger type model and assertions described above.

- [ ] **Step 10: Commit the tested implementation**

```bash
git add .github/workflows/desktop-build.yml .github/workflows/m3-visual-windows.yml tests/contract/package-config.test.ts
git commit -m "ci: deduplicate feature branch workflows"
```

Expected: one commit containing exactly the three scoped files.

## Task 2: Roll Out Once and Verify Remote Event Cardinality

**Files:**
- Modify: none
- Inspect: `.github/workflows/desktop-build.yml`
- Inspect: `.github/workflows/m3-visual-windows.yml`

**Interfaces:**
- Consumes: the Task 1 implementation commit on branch `codex/m2-deterministic-core` and Draft PR #2.
- Produces: one remote push update and GitHub Actions run metadata proving that the feature SHA receives only pull-request workflow events.

- [ ] **Step 1: Record the candidate SHA and verify the branch is ready**

Run:

```bash
git status --short --branch
git rev-parse HEAD
```

Expected: the worktree is clean, the branch is `codex/m2-deterministic-core`, and `git rev-parse HEAD` prints the Task 1 commit SHA. The read-only queries below resolve that same exact SHA directly from Git.

- [ ] **Step 2: Push the branch exactly once**

Run:

```bash
git push origin codex/m2-deterministic-core
```

Expected: the remote branch advances to the exact SHA printed by `git rev-parse HEAD`.

- [ ] **Step 3: Wait for GitHub to register workflow runs**

Run:

```bash
gh run list --repo OnePix-ai/onePix --commit "$(git rev-parse HEAD)" --limit 20 --json databaseId,event,name,headSha,status,conclusion,url
```

If the response is initially empty, wait 15 seconds and run the same read-only command once more.

Expected: GitHub returns workflow metadata for the exact current commit. Runner conclusions may be `failure` when organization Actions billing still prevents job startup; this does not invalidate event registration.

- [ ] **Step 4: Verify exact event cardinality**

Inspect the JSON from Step 3 and require all four statements:

```text
Desktop package evidence:
  pull_request count = 1
  push count = 0

Windows template visual evidence:
  pull_request count = 1
  push count = 0
```

Expected: exactly two runs exist for the candidate, both with `event: "pull_request"` and `headSha` equal to `git rev-parse HEAD`. There is no feature-branch `push` run for either workflow.

- [ ] **Step 5: Record the remaining external blocker without weakening M3**

Run:

```bash
gh run list --repo OnePix-ai/onePix --commit "$(git rev-parse HEAD)" --limit 20
pnpm m3:audit
```

Expected: the run list makes current runner conclusions visible. `pnpm m3:audit` remains technically incomplete until successful trusted `main` evidence exists for all required native and visual gates; do not change audit authority or mark M3 complete because trigger deduplication succeeded.
