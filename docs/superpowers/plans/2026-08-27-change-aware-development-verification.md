# Change-Aware Development Verification Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a deterministic local verifier that selects proportionate checks from changed paths, explains its decisions, records development-only timing evidence, and makes task-level verification the default onePix Agent workflow.

**Architecture:** A bounded Git change collector feeds a pure reviewed impact planner. The planner returns an immutable, deduplicated command plan; a serial runner executes reviewed executable/argument arrays and writes a canonical development-only report. Existing Candidate and trusted release gates remain unchanged and cannot consume the new report.

**Tech Stack:** Node.js 24 ESM, pnpm 11 workspaces, strict TypeScript tests, Vitest 4, Git, Playwright CLI entrypoints, existing canonical JSON writer

**Spec:** `docs/superpowers/specs/2026-08-27-change-aware-development-verification-design.md`

## Global Constraints

- Keep the product name exactly `onePix` / `一素`; do not introduce alternate product spellings.
- Keep the external legacy implementation read-only and outside every runtime or verification dependency.
- Use pnpm workspaces, Node.js `>=24 <26`, pnpm `>=11 <12`, and strict TypeScript tests.
- Follow test-first development: write the focused failure, prove it fails for the intended reason, implement the smallest behavior, and rerun the focused test.
- Preserve every existing Agent Creation, Pipeline, Release Hardening, package, supply-chain, and trusted CI command and evidence schema.
- Execute only reviewed executable/argument arrays; never construct shell command strings from changed paths.
- Treat development reports as `trust_scope: "development-feedback-v1"`; no Candidate audit may accept them.
- Keep Playwright `workers: 1` unchanged.
- Do not implement result caching in Phase 1.
- Do not modify `.github/workflows/**` in this plan; CI routing is a separate Phase 2 plan after the local selector is stable.
- Preserve unrelated working-tree changes, including `docs/superpowers/plans/2026-08-22-macos-x64-package-manifest.md` when present.

---

## File Structure and Responsibilities

```text
scripts/quality/development-verification/change-set.mjs
  Collects and validates committed, staged, unstaged, renamed, deleted, and
  untracked repository paths without network access.

scripts/quality/development-verification/impact-map.mjs
  Owns the immutable command catalog and ordered reviewed path rules.

scripts/quality/development-verification/planner.mjs
  Combines path impacts, expands escalation, deduplicates commands, and emits
  an immutable explainable plan without starting processes.

scripts/quality/development-verification/report.mjs
  Validates and atomically writes the canonical development-only report.

scripts/quality/development-verification/runner.mjs
  Executes a validated plan serially, stops on first failure, and records time.

scripts/run-development-verification.mjs
  Parses the public CLI, prints the plan, and connects collection, planning,
  execution, and report writing.

tests/contract/development-verification-change-set.test.ts
  Locks Git parsing, bounds, base selection, rename handling, and dirty state.

tests/contract/development-verification-planner.test.ts
  Locks path-to-scope mappings, exact commands, reasons, deduplication, and
  fail-closed escalation.

tests/contract/development-verification-runner.test.ts
  Locks serial execution, failure behavior, timing, schema, and trust scope.

tests/contract/development-verification-cli.test.ts
  Locks CLI flags, explain behavior, printed plans, package scripts, and Agent
  development policy integration.

docs/development/verification.md
  Documents focused, task, integration, and Candidate verification use.

AGENTS.md
  Makes focused TDD plus one final `pnpm verify:task` the repository default.

package.json
  Exposes `verify:changed`, `verify:task`, and `verify:full`.
```

### Shared interfaces

All modules exchange frozen plain objects with these logical shapes:

```ts
type VerificationMode = "changed" | "task" | "full";
type Escalation = "NONE" | "INTEGRATION";

interface DevelopmentChangeSet {
  base: string;
  dirty: boolean;
  head: string;
  paths: readonly string[];
}

interface PlannedCommand {
  args: readonly string[];
  executable: "git" | "pnpm";
  id: string;
  reasons: readonly string[];
}

interface DevelopmentVerificationPlan extends DevelopmentChangeSet {
  candidate_requirements: readonly string[];
  commands: readonly PlannedCommand[];
  escalation: Escalation;
  mode: VerificationMode;
  runtime_change: boolean;
  scopes: readonly string[];
}
```

Use snake case only for persisted report fields required by the approved spec.
Internal JavaScript function names use lower camel case.

---

### Task 1: Pure Impact Map and Deduplicating Planner

**Files:**
- Create: `scripts/quality/development-verification/impact-map.mjs`
- Create: `scripts/quality/development-verification/planner.mjs`
- Test: `tests/contract/development-verification-planner.test.ts`

**Interfaces:**
- Consumes: `DevelopmentChangeSet` and `VerificationMode` from the shared interface above.
- Produces: `DEVELOPMENT_COMMAND_CATALOG`, `FULL_VERIFICATION_COMMAND_IDS`, `classifyDevelopmentPath(path)`, and `planDevelopmentVerification({ changeSet, mode })`.
- Produces for later tasks: a frozen `DevelopmentVerificationPlan`; no child process or filesystem write occurs.

- [ ] **Step 1: Write the failing planner contract tests**

Create `tests/contract/development-verification-planner.test.ts` with table-driven cases that assert the exact public behavior:

```ts
import { describe, expect, it } from "vitest";

// @ts-expect-error Executable quality module intentionally has no declaration file.
import { DEVELOPMENT_COMMAND_CATALOG } from "../../scripts/quality/development-verification/impact-map.mjs";
// @ts-expect-error Executable quality module intentionally has no declaration file.
import { planDevelopmentVerification } from "../../scripts/quality/development-verification/planner.mjs";

const changeSet = (paths: string[]) => ({
  base: "origin/main",
  dirty: true,
  head: "a".repeat(40),
  paths,
});

describe("development verification planner", () => {
  it.each([
    {
      path: "docs/development/verification.md",
      commands: ["git-diff-check"],
      scopes: ["documentation"],
    },
    {
      path: "packages/agent-planning/src/coordinator.ts",
      commands: ["git-diff-check", "agent-package-tests", "typecheck"],
      scopes: ["agent-packages"],
    },
    {
      path: "apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx",
      commands: ["git-diff-check", "agent-renderer-tests", "typecheck", "renderer-layout"],
      scopes: ["agent-renderer"],
    },
    {
      path: "apps/desktop/src/utility/agent/service.ts",
      commands: ["git-diff-check", "agent-desktop-tests", "typecheck", "desktop-build", "agent-planning-e2e"],
      scopes: ["agent-desktop"],
    },
    {
      path: "apps/desktop/src/main/provider-settings-service.ts",
      commands: ["git-diff-check", "provider-tests", "typecheck", "provider-settings-e2e"],
      scopes: ["provider-settings"],
    },
    {
      path: "resources/templates/video/basic.json",
      commands: ["git-diff-check", "templates-check", "visual-e2e"],
      scopes: ["visual-resources"],
    },
    {
      path: "packages/contracts/src/agent.ts",
      commands: ["git-diff-check", "deterministic-core-tests", "typecheck"],
      scopes: ["deterministic-core"],
    },
  ])("selects reviewed checks for $path", ({ path, commands, scopes }) => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual(commands);
    expect(plan.scopes).toEqual(scopes);
    expect(plan.commands.every(({ reasons }: { reasons: string[] }) => reasons.length > 0)).toBe(true);
  });

  it("deduplicates shared checks and keeps all reasons", () => {
    const plan = planDevelopmentVerification({
      changeSet: changeSet([
        "packages/agent-planning/src/coordinator.ts",
        "packages/agent-contracts/src/session.ts",
      ]),
      mode: "task",
    });
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
      "git-diff-check",
      "agent-package-tests",
      "typecheck",
    ]);
    expect(plan.commands.find(({ id }: { id: string }) => id === "typecheck")?.reasons).toHaveLength(2);
  });

  it("merges every matching impact instead of stopping at the first rule", () => {
    const plan = planDevelopmentVerification({
      changeSet: changeSet(["apps/desktop/src/utility/agent/provider-resolution.ts"]),
      mode: "task",
    });
    expect(plan.scopes).toEqual(["agent-desktop", "provider-settings"]);
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
      "git-diff-check", "agent-desktop-tests", "provider-tests", "typecheck",
      "desktop-build", "agent-planning-e2e", "provider-settings-e2e",
    ]);
  });

  it("escalates global Electron, selector, and unknown production changes", () => {
    for (const path of [
      "playwright.config.ts",
      "scripts/quality/development-verification/planner.mjs",
      "apps/desktop/src/new-unknown-boundary.ts",
    ]) {
      const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
      expect(plan.escalation).toBe("INTEGRATION");
      expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
        "git-diff-check",
        "agent-skills-check",
        "media-fixtures-check",
        "templates-check",
        "workflow-compile-check",
        "typecheck",
        "full-vitest",
        "self-contained-check",
        "desktop-build",
        "renderer-layout",
        "full-e2e",
      ]);
    }
  });

  it("reports Candidate requirements without launching Candidate commands", () => {
    const plan = planDevelopmentVerification({
      changeSet: changeSet(["scripts/quality/release-hardening/check.mjs"]),
      mode: "task",
    });
    expect(plan.candidate_requirements).toEqual(["pnpm release-hardening:gate"]);
    expect(plan.commands.some(({ id }: { id: string }) => id.includes("release-hardening"))).toBe(false);
  });

  it.each([
    ["scripts/quality/agent-creation/check.mjs", "pnpm agent-creation:gate"],
    ["scripts/quality/release-hardening/check.mjs", "pnpm release-hardening:gate"],
    ["pnpm-lock.yaml", "pnpm supply-chain:check"],
  ])("maps %s to the exact explicit Candidate requirement", (path, requirement) => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
    expect(plan.candidate_requirements).toContain(requirement);
    expect(plan.commands.map(({ id }: { id: string }) => id)).not.toContain(requirement);
  });

  it("uses the exact Integration catalog for full mode", () => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([]), mode: "full" });
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
      "git-diff-check",
      "agent-skills-check",
      "media-fixtures-check",
      "templates-check",
      "workflow-compile-check",
      "typecheck",
      "full-vitest",
      "self-contained-check",
      "desktop-build",
      "renderer-layout",
      "full-e2e",
    ]);
    expect(Object.isFrozen(DEVELOPMENT_COMMAND_CATALOG)).toBe(true);
  });
});
```

- [ ] **Step 2: Run the planner tests and prove the red state**

Run:

```bash
pnpm vitest run tests/contract/development-verification-planner.test.ts
```

Expected: FAIL because `impact-map.mjs` and `planner.mjs` do not exist.

- [ ] **Step 3: Implement the immutable command catalog and ordered impact rules**

In `impact-map.mjs`, define commands with arrays only. Use this reviewed order and exact command payloads:

```js
const command = (id, executable, args) => Object.freeze({
  args: Object.freeze(args),
  executable,
  id,
});

export const DEVELOPMENT_COMMAND_CATALOG = Object.freeze({
  "git-diff-check": command("git-diff-check", "git", ["diff", "--check"]),
  "agent-skills-check": command("agent-skills-check", "pnpm", ["agent-skills:check"]),
  "media-fixtures-check": command("media-fixtures-check", "pnpm", ["media:fixtures:check"]),
  "templates-check": command("templates-check", "pnpm", ["templates:check"]),
  "workflow-compile-check": command("workflow-compile-check", "pnpm", ["workflow:compile:check"]),
  "agent-package-tests": command("agent-package-tests", "pnpm", [
    "vitest", "run", "packages/agent-contracts/test", "packages/agent-planning/test",
    "packages/agent-execution/test", "packages/agent-runtime/test",
  ]),
  "agent-renderer-tests": command("agent-renderer-tests", "pnpm", [
    "vitest", "run",
    "apps/desktop/test/renderer/agent-model-settings.test.tsx",
    "apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx",
    "apps/desktop/test/renderer/agent-planning-workspace.test.tsx",
  ]),
  "agent-desktop-tests": command("agent-desktop-tests", "pnpm", [
    "vitest", "run", "apps/desktop/test/main/agent-ipc-handlers.test.ts",
    "apps/desktop/test/preload/agent-api.test.ts",
    "apps/desktop/test/utility/agent-service.test.ts",
    "apps/desktop/test/utility/agent-execution-start-port.test.ts",
    "apps/desktop/test/utility/agent-recovery.test.ts",
  ]),
  "provider-tests": command("provider-tests", "pnpm", [
    "vitest", "run", "packages/provider-adapters/test/registry.test.ts",
    "apps/desktop/test/provider-settings.test.tsx",
    "apps/desktop/test/provider-settings-service.test.ts",
    "apps/desktop/test/provider-configuration-coordinator.test.ts",
  ]),
  "deterministic-core-tests": command("deterministic-core-tests", "pnpm", ["test:deterministic-core"]),
  "typecheck": command("typecheck", "pnpm", ["typecheck"]),
  "self-contained-check": command("self-contained-check", "pnpm", ["quality:self-contained"]),
  "desktop-build": command("desktop-build", "pnpm", ["build"]),
  "renderer-layout": command("renderer-layout", "pnpm", ["test:renderer-layout"]),
  "agent-planning-e2e": command("agent-planning-e2e", "pnpm", [
    "exec", "playwright", "test", "tests/e2e/agent-planning.electron.spec.ts",
  ]),
  "provider-settings-e2e": command("provider-settings-e2e", "pnpm", [
    "exec", "playwright", "test", "tests/e2e/provider-settings.electron.spec.ts",
  ]),
  "visual-e2e": command("visual-e2e", "pnpm", ["test:visual"]),
  "full-vitest": command("full-vitest", "pnpm", ["test"]),
  "full-e2e": command("full-e2e", "pnpm", ["test:e2e"]),
});

export const FULL_VERIFICATION_COMMAND_IDS = Object.freeze([
  "git-diff-check", "agent-skills-check", "media-fixtures-check",
  "templates-check", "workflow-compile-check", "typecheck", "full-vitest",
  "self-contained-check", "desktop-build", "renderer-layout", "full-e2e",
]);
```

Implement ordered path predicates for these rule IDs: `development-verifier`,
`release-hardening`, `agent-creation-quality`, `global-electron`,
`visual-resources`, `provider-settings`, `agent-desktop`, `agent-renderer`,
`agent-packages`, `deterministic-core`, `tests`, `documentation`, and
`unknown-production`. Export `classifyDevelopmentPath(path)` and reject paths
that are not normalized repository-relative strings.

Evaluate every predicate and merge all matching scopes, command IDs, reasons,
escalations, and Candidate requirements. Do not stop after the first match.
Apply `documentation` only to Markdown/ordinary documentation paths and apply
`unknown-production` only when no more specific production rule matched.

Use this exact Candidate requirement map:

```js
const CANDIDATE_REQUIREMENTS = Object.freeze({
  "agent-creation-quality": "pnpm agent-creation:gate",
  "release-hardening": "pnpm release-hardening:gate",
  "supply-chain-input": "pnpm supply-chain:check",
});
```

`pnpm-lock.yaml` is `supply-chain-input`. Root/package manifests, workspace and
TypeScript configuration, and Electron builder configuration escalate to
Integration but do not claim a Candidate requirement solely from their path.

- [ ] **Step 4: Implement pure planning and deduplication**

In `planner.mjs`, validate the mode and change-set shape before using the impact
map. Merge reasons by command ID with a `Map`, sort scopes and requirements, and
materialize commands in catalog order:

```js
export function planDevelopmentVerification({ changeSet, mode }) {
  const validatedMode = validMode(mode);
  const validatedChangeSet = validChangeSet(changeSet);
  const impacts = validatedChangeSet.paths.map(classifyDevelopmentPath);
  const integration = validatedMode === "full" ||
    impacts.some(({ escalation }) => escalation === "INTEGRATION");
  const selectedIds = integration
    ? FULL_VERIFICATION_COMMAND_IDS
    : uniqueInCatalogOrder(impacts.flatMap(({ commandIds }) => commandIds));
  const commands = selectedIds.map((id) => Object.freeze({
    ...DEVELOPMENT_COMMAND_CATALOG[id],
    reasons: Object.freeze(reasonsFor(id, impacts, validatedMode)),
  }));
  return deepFreeze({
    ...validatedChangeSet,
    candidate_requirements: uniqueSorted(impacts.flatMap(({ candidateRequirements }) => candidateRequirements)),
    commands,
    escalation: integration && validatedMode !== "full" ? "INTEGRATION" : "NONE",
    mode: validatedMode,
    runtime_change: impacts.some(({ runtimeChange }) => runtimeChange),
    scopes: uniqueSorted(impacts.flatMap(({ scope }) => scope)),
  });
}
```

An empty changed/task plan still selects `git-diff-check`, uses an empty scope
list, and sets `runtime_change: false`. `full` always selects the exact full
catalog even with no changed paths.

- [ ] **Step 5: Run the focused planner tests and prove green**

Run:

```bash
pnpm vitest run tests/contract/development-verification-planner.test.ts
```

Expected: all planner cases pass.

- [ ] **Step 6: Commit the pure selector**

```bash
git add scripts/quality/development-verification/impact-map.mjs scripts/quality/development-verification/planner.mjs tests/contract/development-verification-planner.test.ts
git commit -m "feat: plan change-aware development checks"
```

---

### Task 2: Bounded Git Change Collection

**Files:**
- Create: `scripts/quality/development-verification/change-set.mjs`
- Test: `tests/contract/development-verification-change-set.test.ts`

**Interfaces:**
- Consumes: repository root, optional base ref, and injectable `git(args)` returning `Buffer`.
- Produces: `parseNameStatusZ(bytes)`, `parsePathListZ(bytes)`, `resolveDevelopmentBase(options)`, and `collectDevelopmentChangeSet(options): Promise<DevelopmentChangeSet>`.
- Produces for Task 4: sorted paths and a locally resolved base; performs no network operation.

- [ ] **Step 1: Write failing parser and collector tests**

Create `tests/contract/development-verification-change-set.test.ts` with these exact behaviors:

```ts
import { describe, expect, it } from "vitest";

// @ts-expect-error Executable quality module intentionally has no declaration file.
import { collectDevelopmentChangeSet, parseNameStatusZ } from "../../scripts/quality/development-verification/change-set.mjs";

describe("development verification change collection", () => {
  it("keeps both sides of renames and deleted paths", () => {
    expect(parseNameStatusZ(Buffer.from(
      "M\0apps/desktop/src/main/index.ts\0" +
      "D\0packages/domain/src/old.ts\0" +
      "R100\0old/name.ts\0new/name.ts\0",
    ))).toEqual([
      "apps/desktop/src/main/index.ts",
      "packages/domain/src/old.ts",
      "old/name.ts",
      "new/name.ts",
    ]);
  });

  it("unites committed, staged, unstaged, and untracked paths", async () => {
    const outputs = new Map<string, Buffer>([
      ["rev-parse\0--verify\0origin/main^{commit}", Buffer.from("b".repeat(40) + "\n")],
      ["merge-base\0HEAD\0origin/main", Buffer.from("c".repeat(40) + "\n")],
      ["rev-parse\0--verify\0HEAD^{commit}", Buffer.from("a".repeat(40) + "\n")],
      ["diff\0--name-status\0-z\0--find-renames\0" + "c".repeat(40) + "..HEAD", Buffer.from("M\0packages/domain/src/a.ts\0")],
      ["diff\0--name-status\0-z\0--find-renames\0--cached", Buffer.from("A\0packages/domain/test/a.test.ts\0")],
      ["diff\0--name-status\0-z\0--find-renames", Buffer.from("M\0README.md\0")],
      ["ls-files\0--others\0--exclude-standard\0-z", Buffer.from("docs/new.md\0")],
    ]);
    const result = await collectDevelopmentChangeSet({
      git: async (args: string[]) => outputs.get(args.join("\0")) ?? Buffer.alloc(0),
      repositoryRoot: "/repo",
    });
    expect(result).toEqual({
      base: "origin/main",
      dirty: true,
      head: "a".repeat(40),
      paths: ["README.md", "docs/new.md", "packages/domain/src/a.ts", "packages/domain/test/a.test.ts"],
    });
  });

  it.each(["/absolute.ts", "../escape.ts", "a/../../escape.ts", "", "a\\b.ts"])(
    "rejects unsafe path %s",
    (path) => expect(() => parseNameStatusZ(Buffer.from(`M\0${path}\0`))).toThrow(),
  );

  it("fails when path count or byte bounds are exceeded", () => {
    expect(() => parseNameStatusZ(Buffer.from(`M\0${"x".repeat(4097)}\0`), {
      maximumBytes: 1024,
      maximumPaths: 2,
    })).toThrow();
  });
});
```

- [ ] **Step 2: Run the change-set tests and prove red**

Run:

```bash
pnpm vitest run tests/contract/development-verification-change-set.test.ts
```

Expected: FAIL because `change-set.mjs` does not exist.

- [ ] **Step 3: Implement bounded NUL-delimited Git parsing**

Use maximums of 4,096 paths, 1 MiB combined Git output, and 4,096 UTF-8 bytes
per path. Accept status tokens matching `A`, `C[0-9]+`, `D`, `M`, `R[0-9]+`,
`T`, or `U`. Rename/copy tokens consume two paths; other tokens consume one.
Reject absolute paths, backslashes, empty components, `.`/`..` components,
NULs inside decoded tokens, invalid UTF-8, and output without the final NUL.

Use `TextDecoder("utf-8", { fatal: true })`; do not split shell-formatted text.

- [ ] **Step 4: Implement offline base resolution and collection**

Implement an injectable Git adapter using `execFile("git", args, { cwd,
encoding: "buffer", maxBuffer: 1024 * 1024, windowsHide: true })`. Resolve the
base in exact order: explicit `--base`, `origin/main`, `main`, then `HEAD`. For an
explicit base, a failed `rev-parse --verify <base>^{commit}` is fatal; fallback
refs may continue to the next choice.

Collect with these exact argument arrays:

```js
const committed = ["diff", "--name-status", "-z", "--find-renames", `${mergeBase}..HEAD`];
const staged = ["diff", "--name-status", "-z", "--find-renames", "--cached"];
const unstaged = ["diff", "--name-status", "-z", "--find-renames"];
const untracked = ["ls-files", "--others", "--exclude-standard", "-z"];
```

Set `dirty` from staged, unstaged, or untracked results only. Union all four
sources, sort by Unicode code point, freeze the returned object and path array,
and verify `HEAD^{commit}` is exactly 40 lowercase hexadecimal characters.

- [ ] **Step 5: Run the focused change-set tests and prove green**

Run:

```bash
pnpm vitest run tests/contract/development-verification-change-set.test.ts
```

Expected: all parser, base, union, rename, and bound cases pass.

- [ ] **Step 6: Commit the Git collector**

```bash
git add scripts/quality/development-verification/change-set.mjs tests/contract/development-verification-change-set.test.ts
git commit -m "feat: collect bounded development changes"
```

---

### Task 3: Serial Runner and Development-Only Report

**Files:**
- Create: `scripts/quality/development-verification/report.mjs`
- Create: `scripts/quality/development-verification/runner.mjs`
- Test: `tests/contract/development-verification-runner.test.ts`

**Interfaces:**
- Consumes: frozen `DevelopmentVerificationPlan`, repository root, clock, and injectable command runner.
- Produces: `runDevelopmentVerification(plan, options)` and `writeDevelopmentVerificationReport(path, report)`.
- Persists: canonical `test-results/development-verification/latest.json` with schema version 1 and development-only trust scope.

- [ ] **Step 1: Write failing runner and report tests**

Create `tests/contract/development-verification-runner.test.ts` using a temporary
directory cleaned in `afterEach`. Cover serial success, first failure, spawn
error, no-runtime empty plan, exact canonical JSON, mode/schema validation, file
mode `0o600` on non-Windows, and absence of output/environment fields. The core
success assertion is:

```ts
const plan = {
  base: "origin/main",
  candidate_requirements: [],
  commands: [
    { args: ["diff", "--check"], executable: "git", id: "git-diff-check", reasons: ["always"] },
    { args: ["typecheck"], executable: "pnpm", id: "typecheck", reasons: ["agent-packages"] },
  ],
  dirty: true,
  escalation: "NONE",
  head: "a".repeat(40),
  mode: "task",
  paths: ["packages/agent-planning/src/coordinator.ts"],
  runtime_change: true,
  scopes: ["agent-packages"],
};
const calls: string[][] = [];
let tick = 0;
const report = await runDevelopmentVerification(plan, {
  now: () => new Date(1_800_000_000_000 + tick++ * 1_000),
  reportPath,
  repositoryRoot,
  runCommand: async (executable: string, args: string[]) => {
    calls.push([executable, ...args]);
    return 0;
  },
});
expect(calls).toEqual([["git", "diff", "--check"], ["pnpm", "typecheck"]]);
expect(report).toMatchObject({
  local_status: "LOCAL_PASS",
  schema_version: 1,
  trust_scope: "development-feedback-v1",
});
expect(report.commands.map(({ duration_ms }: { duration_ms: number }) => duration_ms)).toEqual([1000, 1000]);
```

For failure, return exit code 7 on the second command, assert that later commands
are not called, `local_status` is `LOCAL_FAIL`, and the partial two-command report
is written.

- [ ] **Step 2: Run the runner tests and prove red**

Run:

```bash
pnpm vitest run tests/contract/development-verification-runner.test.ts
```

Expected: FAIL because `runner.mjs` and `report.mjs` do not exist.

- [ ] **Step 3: Implement strict report validation and atomic writing**

Import `writeCanonicalJsonAtomic` from `scripts/release/canonical-json.mjs`.
Validate exact top-level keys and command keys, safe finite non-negative
`duration_ms`, exit codes `0..255`, ISO timestamps, sorted unique paths/scopes/
requirements, approved modes/statuses, 40-character lowercase head SHA, and the
literal trust scope. Create the report directory with mode `0o700` before writing.

Do not include stdout, stderr, environment, command display strings, file
contents, or secrets. Freeze the validated report returned to the caller.

- [ ] **Step 4: Implement serial execution and failure handling**

Use injected `runCommand` in tests. The production adapter uses `spawn` with
`shell: false`, `stdio: "inherit"`, `cwd: repositoryRoot`, `windowsHide: true`,
and maps `pnpm` to `pnpm.cmd` only on Windows. Resolve on `close`, convert spawn
errors to exit code 1, and forward `SIGINT`/`SIGTERM` to the active child before
settling failure.

Record `started_at`, `completed_at`, and `duration_ms` per command. Stop after the
first non-zero exit. Use `NO_RUNTIME_CHANGE` only when the path list is empty and
`runtime_change` is false; documentation changes that pass use `LOCAL_PASS`.
Always write the complete or partial report before returning.

- [ ] **Step 5: Run the focused runner tests and prove green**

Run:

```bash
pnpm vitest run tests/contract/development-verification-runner.test.ts
```

Expected: all runner, failure, timing, schema, canonical JSON, and permission
cases pass.

- [ ] **Step 6: Commit runner and report support**

```bash
git add scripts/quality/development-verification/report.mjs scripts/quality/development-verification/runner.mjs tests/contract/development-verification-runner.test.ts
git commit -m "feat: record development verification results"
```

---

### Task 4: Public CLI and Package Scripts

**Files:**
- Create: `scripts/run-development-verification.mjs`
- Create: `tests/contract/development-verification-cli.test.ts`
- Modify: `package.json:13-125`
- Modify: `tests/contract/package-config.test.ts:1380-1420`

**Interfaces:**
- Consumes: `collectDevelopmentChangeSet`, `planDevelopmentVerification`, and `runDevelopmentVerification` from Tasks 1–3.
- Produces: `parseDevelopmentVerificationArgs(argv)` and `runDevelopmentVerificationCli(argv, options)`.
- Produces public commands: `pnpm verify:changed`, `pnpm verify:task`, and `pnpm verify:full`.

- [ ] **Step 1: Write failing CLI and package-script contracts**

Create `tests/contract/development-verification-cli.test.ts`. Inject collector,
planner, runner, and output writer to prove:

```ts
expect(parseDevelopmentVerificationArgs(["task", "--base", "feature-base", "--explain"]))
  .toEqual({ base: "feature-base", explain: true, mode: "task" });
expect(() => parseDevelopmentVerificationArgs(["task", "--unknown"]))
  .toThrow("Unknown development verification option");
expect(() => parseDevelopmentVerificationArgs(["full", "--base", "main"]))
  .toThrow("verify:full does not accept --base");
```

For explain mode, assert the collector and planner run, the rendered output lists
mode, base, paths, scopes, escalation, Candidate requirements, exact commands,
and reasons, while the runner and report writer are never called. For normal
mode, assert the runner is called once and the CLI exit code matches
`LOCAL_PASS`/`NO_RUNTIME_CHANGE` as 0 and `LOCAL_FAIL` as 1.

Extend the existing package-config assertion with exact strings:

```ts
expect(rootPackage.scripts).toMatchObject({
  "verify:changed": "node scripts/run-development-verification.mjs changed",
  "verify:task": "node scripts/run-development-verification.mjs task",
  "verify:full": "node scripts/run-development-verification.mjs full",
});
```

- [ ] **Step 2: Run CLI/package contracts and prove red**

Run:

```bash
pnpm vitest run tests/contract/development-verification-cli.test.ts tests/contract/package-config.test.ts
```

Expected: CLI import fails and the three package script assertions fail.

- [ ] **Step 3: Implement strict CLI parsing and plan rendering**

Accept mode as the first positional argument. `changed` and `task` accept at most
one `--base <non-empty-ref>` plus `--explain`; `full` accepts only `--explain`.
Reject duplicate flags, positional extras, missing values, and unknown modes.

Print a stable text plan before execution:

```text
DEVELOPMENT_VERIFICATION_PLAN mode=task escalation=NONE
base=origin/main head=<sha> dirty=true
paths=<count> scopes=<comma-separated-or-none>
candidate_requirements=<comma-separated-or-none>
command[1]=git diff --check
reason[1]=documentation:docs/development/verification.md
```

Rendering escapes control characters in paths and reasons. It never prints
environment values or file contents.

- [ ] **Step 4: Wire collection, planning, execution, and exit status**

Default the repository root from the script location rather than `process.cwd()`.
For `full`, collect changes against the normal fallback base for reporting but
always request `mode: "full"` from the planner. For `--explain`, return after
printing. For normal runs, use the default report path
`test-results/development-verification/latest.json` and set `process.exitCode`
from the report status.

Guard direct execution with `fileURLToPath(import.meta.url) ===
resolve(process.argv[1])`; exported functions remain injectable for tests.

- [ ] **Step 5: Add exact package scripts and pass contracts**

Add to the root `scripts` object:

```json
"verify:changed": "node scripts/run-development-verification.mjs changed",
"verify:task": "node scripts/run-development-verification.mjs task",
"verify:full": "node scripts/run-development-verification.mjs full"
```

Run:

```bash
pnpm vitest run tests/contract/development-verification-cli.test.ts tests/contract/package-config.test.ts
```

Expected: CLI and package configuration contracts pass.

- [ ] **Step 6: Exercise explain mode without running tests**

Run:

```bash
pnpm verify:task -- --explain
pnpm verify:full -- --explain
```

Expected: both commands exit 0, print deterministic plans, write no
`test-results/development-verification/latest.json`, and the task plan explains
why the verifier's own changed paths escalate to Integration.

- [ ] **Step 7: Commit the public CLI**

```bash
git add package.json scripts/run-development-verification.mjs tests/contract/development-verification-cli.test.ts tests/contract/package-config.test.ts
git commit -m "feat: expose development verification commands"
```

---

### Task 5: Agent Policy and Developer Documentation

**Files:**
- Modify: `AGENTS.md:23-29`
- Create: `docs/development/verification.md`
- Modify: `README.md:280-315`
- Modify: `tests/contract/development-verification-cli.test.ts`

**Interfaces:**
- Consumes: the three public verification commands from Task 4.
- Produces: repository instructions that distinguish Focused, Task, Integration,
  and Candidate verification and require one final task-level run.

- [ ] **Step 1: Add failing documentation-policy contracts**

Extend `development-verification-cli.test.ts` to read `AGENTS.md`,
`docs/development/verification.md`, and `README.md`. Assert:

```ts
expect(agentGuide).toContain("pnpm verify:task");
expect(agentGuide).toContain("smallest focused failing test");
expect(agentGuide).toContain("Candidate");
expect(agentGuide).toContain("Do not run full E2E");
expect(verificationGuide).toContain("development-feedback-v1");
expect(verificationGuide).toContain("pnpm verify:full");
expect(readme).toContain("pnpm verify:task");
```

Also assert that the guide does not claim development reports are release,
trusted, package, or supply-chain evidence.

- [ ] **Step 2: Run the documentation-policy contract and prove red**

Run:

```bash
pnpm vitest run tests/contract/development-verification-cli.test.ts
```

Expected: policy assertions fail because the new guide and wording are absent.

- [ ] **Step 3: Add the concise Agent verification policy**

Append `## Verification Rules` after the existing Development Rules in
`AGENTS.md` with these normative statements:

```markdown
## Verification Rules

- During TDD, run the smallest focused failing test and its direct regression set.
- After the final code change, run `pnpm verify:task` once.
- Do not run full E2E, packaging, Release Hardening, Agent Creation, performance,
  stability, or supply-chain evidence gates for an ordinary task unless the
  verifier escalates, the task changes those systems, or the user requests them.
- A code change after a passing task verification invalidates that result.
- Report executed and omitted checks with reasons. Development verification is
  not Candidate or trusted release evidence.
```

- [ ] **Step 4: Write the development verification guide and README entry**

Document the four levels, exact command syntax, base resolution, explain output,
fail-closed escalation, Candidate requirements, report location/schema/trust
scope, and examples for documentation, Agent package, Agent Utility, Provider,
visual, and release-sensitive changes. State explicitly that Candidate gates
still require their current clean committed candidate.

In README's developer verification section, lead with `pnpm verify:task`, link to
`docs/development/verification.md`, and retain existing Candidate commands under
a separate release/evidence paragraph.

- [ ] **Step 5: Run documentation and focused verifier contracts**

Run:

```bash
pnpm vitest run tests/contract/development-verification-cli.test.ts tests/contract/development-verification-planner.test.ts
git diff --check
```

Expected: all selected tests and diff checking pass.

- [ ] **Step 6: Commit policy and documentation**

```bash
git add AGENTS.md README.md docs/development/verification.md tests/contract/development-verification-cli.test.ts
git commit -m "docs: adopt proportionate Agent verification"
```

---

### Task 6: Phase 1 Integration Verification and Handoff

**Files:**
- Modify only files required by validated failures discovered during this task.
- Review: `docs/superpowers/specs/2026-08-27-change-aware-development-verification-design.md`
- Review: `docs/superpowers/plans/2026-08-27-change-aware-development-verification.md`

**Interfaces:**
- Consumes: all Phase 1 modules, public scripts, and policy documentation.
- Produces: fresh focused and Integration-level evidence for the final Phase 1
  code state, without running any Candidate gate.

- [ ] **Step 1: Run all development-verification contracts together**

Run:

```bash
pnpm vitest run tests/contract/development-verification-change-set.test.ts tests/contract/development-verification-planner.test.ts tests/contract/development-verification-runner.test.ts tests/contract/development-verification-cli.test.ts tests/contract/package-config.test.ts
```

Expected: all selected contract files pass with fresh output.

- [ ] **Step 2: Inspect the selected task plan before its expensive checks**

Run:

```bash
pnpm verify:task -- --explain
```

Expected: exit 0; because the selector implementation itself changed, the plan
reports `escalation=INTEGRATION`, lists the exact eleven Integration commands,
does not list a Candidate command for automatic execution, and explains every
selection.

- [ ] **Step 3: Run the task verifier once on the final code state**

Run:

```bash
pnpm verify:task
```

Expected: exit 0 with a fresh `LOCAL_PASS` report. This is the one justified
complete E2E run for the high-risk selector implementation. Do not separately
rerun typecheck, full Vitest, build, layout, or full E2E after this command unless
the code changes or a command failed.

- [ ] **Step 4: Validate report trust and Candidate-gate preservation**

Run:

```bash
node -e 'const r=require("./test-results/development-verification/latest.json"); if(r.trust_scope!=="development-feedback-v1"||r.local_status!=="LOCAL_PASS") process.exit(1)'
pnpm vitest run tests/contract/agent-creation-gate-runner.test.ts tests/contract/release-hardening-gate-runner.test.ts
```

Expected: report validation exits 0 and both existing Candidate gate runner
contracts pass unchanged. Do not run either Candidate gate itself.

- [ ] **Step 5: Review the complete diff and working tree**

Run:

```bash
git diff --check
git status --short
git diff --stat 1b04fc71..HEAD
```

Expected: no whitespace errors; the pre-existing untracked macOS x64 plan remains
unmodified; Phase 1 changes are limited to the files listed in this plan.

- [ ] **Step 6: Commit only validated integration corrections when present**

If Step 3 or Step 4 required code corrections, stage only those reviewed files
and commit:

```bash
git commit -m "fix: stabilize development verification"
```

If no correction was needed, do not create an empty commit.

- [ ] **Step 7: Record Phase 2 follow-up boundary**

In the final handoff, report measured command durations from
`latest.json`, confirm that Candidate gates were intentionally out of scope, and
recommend creating the separate CI-routing implementation plan only after this
local selector has been used on several real tasks.
