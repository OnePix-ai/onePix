# Capability-Semantic Naming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace every active migration-milestone name with a durable onePix capability name without changing test, coverage, evidence, package, or release behavior.

**Architecture:** Preserve the existing command -> specialized runner -> test/audit -> evidence -> aggregate-gate flow. Rename each capability family atomically with `git mv`, update exact imports and schema identifiers, and enforce the final boundary with a repository naming-policy scanner that excludes only historical plans, specifications, and completion audits.

**Tech Stack:** pnpm workspaces, Node.js ESM, strict TypeScript, Vitest 4, V8 coverage, Playwright, Electron, Zod, Git.

## Global Constraints

- Product-facing spelling remains exactly `onePix`; do not introduce `OnePix`, `onePIX`, or `One Pixel`.
- Do not modify or delete the sibling reference repository; the packaged application must not bundle or invoke Python.
- Preserve every current test selection, coverage include/exclude set, threshold, timeout, reporter, report directory, phase order, candidate check, isolation rule, evidence predicate, and fail-closed behavior.
- Do not merge coverage configurations or replace specialized runners with a generic engine.
- Remove old commands and executable entrypoints immediately; do not add aliases, wrappers, symlinks, fallbacks, or deprecation shims.
- Historical `docs/superpowers/plans/**`, `docs/superpowers/specs/**`, `docs/migration/*-completion-audit.md`, and `docs/migration/final-completion-audit.md` retain their original text and names.
- Use authoritative evidence writers for digest-bearing current records; never hand-edit their hashes.
- Execute this plan in an isolated worktree created with `superpowers:using-git-worktrees`.

## Exact Root Command Mapping

| Old command | New command |
| --- | --- |
| `test:m2` | `test:deterministic-core` |
| `test:m2:coverage` | `test:deterministic-core:coverage` |
| `test:m3` | `test:media-resources` |
| `test:m3:unit` | `test:media-resources:unit` |
| `test:m3:coverage` | `test:media-resources:coverage` |
| `test:m3:visual` | `test:media-resources:visual` |
| `test:m4` | `test:standard-pipeline` |
| `test:m4:coverage` | `test:standard-pipeline:coverage` |
| `test:m4:canonical` | `test:standard-pipeline:canonical` |
| `test:m4:repeat` | `test:standard-pipeline:repeat` |
| `test:m5a` | `test:provider-core` |
| `test:m5a:coverage` | `test:provider-core:coverage` |
| `test:m5a:canonical` | `test:provider-core:canonical` |
| `test:m5a:repeat` | `test:provider-core:repeat` |
| `test:m5b` | `test:workflow-providers` |
| `test:m5b:coverage` | `test:workflow-providers:coverage` |
| `test:m5b:repeat` | `test:workflow-providers:repeat` |
| `test:m5c` | `test:direct-media-providers` |
| `test:m5c:coverage` | `test:direct-media-providers:coverage` |
| `test:m5c:repeat` | `test:direct-media-providers:repeat` |
| `test:m5d` | `test:speech-providers` |
| `test:m5d:coverage` | `test:speech-providers:coverage` |
| `test:m5d:repeat` | `test:speech-providers:repeat` |
| `test:m5e` | `test:provider-verification` |
| `test:m5e:coverage` | `test:provider-verification:coverage` |
| `test:m5e:repeat` | `test:provider-verification:repeat` |
| `test:m7:coverage` | `test:desktop-workflows:coverage` |
| `m3:audit` | `media-resources:audit` |
| `m3:gate` | `media-resources:gate` |
| `m4:audit` | `standard-pipeline:audit` |
| `m5a:audit` | `provider-core:audit` |
| `m5b:audit` | `workflow-providers:audit` |
| `m5b:gate` | `workflow-providers:gate` |
| `m5c:audit` | `direct-media-providers:audit` |
| `m5c:gate` | `direct-media-providers:gate` |
| `m5d:audit` | `speech-providers:audit` |
| `m5d:gate` | `speech-providers:gate` |
| `m5e:audit` | `provider-verification:audit` |
| `m5e:gate` | `provider-verification:gate` |
| `m6a:characterize` | `asset-pipeline:characterize` |
| `m6a:gate` | `asset-pipeline:gate` |
| `m6b:characterize` | `digital-human-pipeline:characterize` |
| `m6b:gate` | `digital-human-pipeline:gate` |
| `m6c:characterize` | `image-to-video-pipeline:characterize` |
| `m6c:gate` | `image-to-video-pipeline:gate` |
| `m6d:characterize` | `action-transfer-pipeline:characterize` |
| `m6d:gate` | `action-transfer-pipeline:gate` |
| `m7a:gate` | `history-storage:gate` |
| `m7a:legacy` | `history-storage:legacy` |
| `m7a:scan` | `history-storage:scan` |
| `m7b:check` | `history-workbench:check` |
| `m7b:scan` | `history-workbench:scan` |
| `m7c:check` | `batch-creation:check` |
| `m7c:scan` | `batch-creation:scan` |
| `m7:gate` | `desktop-workflows:gate` |
| `m7:scan` | `desktop-workflows:scan` |
| `m8:lifecycle:current` | `release-hardening:lifecycle:current` |
| `m8:audit` | `release-hardening:audit` |
| `m8:gate` | `release-hardening:gate` |
| `m8:scan` | `release-hardening:scan` |
| `m8:startup` | `release-hardening:startup` |
| `m8:stability` | `release-hardening:stability` |
| `m8:performance` | `release-hardening:performance` |
| `m8:recovery` | `release-hardening:recovery` |
| `m8:workflow:check` | `release-hardening:workflow:check` |
| `m9:evaluate` | `agent-creation:evaluate` |
| `m9:scan` | `agent-creation:scan` |
| `m9:audit` | `agent-creation:audit` |
| `m9:gate` | `agent-creation:gate` |
| `migration:inventory` | `quality:inventory` |
| `migration:scan` | `quality:self-contained` |

---

### Task 1: Add the active-name residue policy unit

**Files:**
- Create: `scripts/quality/repository/active-naming-policy.mjs`
- Create: `tests/contract/capability-naming-policy.test.ts`

**Interfaces:**
- Consumes: entries shaped as `{ path: string, text: string }`.
- Produces: `findActiveMilestoneReferences(entries): ReadonlyArray<{ path: string; match: string }>` and `isHistoricalNamingPath(path): boolean`.

- [ ] **Step 1: Write the failing policy tests**

```ts
import { describe, expect, it } from "vitest";

import {
  findActiveMilestoneReferences,
  isHistoricalNamingPath,
} from "../../scripts/quality/repository/active-naming-policy.mjs";

describe("active capability naming policy", () => {
  it("rejects milestone paths, commands, configs, constants, and migration entrypoints", () => {
    const findings = findActiveMilestoneReferences([
      { path: "vitest.m5a-coverage.config.ts", text: "export const M5A_COVERAGE_INCLUDE = [];" },
      { path: "package.json", text: '"test:m2": "vitest run"' },
      { path: "scripts/m8/check.mjs", text: "export function runM8Gate() {}" },
      { path: "package.json", text: '"migration:scan": "node scripts/migration/self-contained-policy.mjs"' },
    ]);

    expect(findings.map(({ path }) => path)).toEqual([
      "vitest.m5a-coverage.config.ts",
      "package.json",
      "scripts/m8/check.mjs",
      "package.json",
    ]);
  });

  it("excludes only approved historical documentation", () => {
    expect(isHistoricalNamingPath("docs/superpowers/plans/2026-07-13-m2-plan.md")).toBe(true);
    expect(isHistoricalNamingPath("docs/superpowers/specs/2026-08-12-capability-semantic-naming-design.md")).toBe(true);
    expect(isHistoricalNamingPath("docs/migration/m7-completion-audit.md")).toBe(true);
    expect(isHistoricalNamingPath("docs/development/m4-verification.md")).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test and verify the missing-module failure**

Run: `pnpm vitest run tests/contract/capability-naming-policy.test.ts`

Expected: FAIL because `scripts/quality/repository/active-naming-policy.mjs` does not exist.

- [ ] **Step 3: Implement bounded path and content matching**

```js
const HISTORICAL_PATH_PATTERNS = Object.freeze([
  /^docs\/superpowers\/plans\//u,
  /^docs\/superpowers\/specs\//u,
  /^docs\/migration\/(?:[^/]+-completion-audit|final-completion-audit)\.md$/u,
]);

const ACTIVE_MILESTONE_PATTERNS = Object.freeze([
  /(?:^|\/)m[0-9][a-e]?(?:[./_-]|$)/iu,
  /\btest:m[0-9][a-e]?(?:[:"'\s]|$)/iu,
  /\bvitest\.m[0-9][a-e]?(?:[._-]|$)/iu,
  /\bM[0-9][A-E]?_[A-Z0-9_]+\b/u,
  /\bmigration:(?:inventory|scan)\b/u,
  /\bscripts\/migration\//u,
  /\bdocs\/migration\/completion-inventory\.json\b/u,
  /(?:^|\/)migration-(?:characterization-coverage|completion-inventory|self-contained)(?:[._-]|$)/u,
]);

export function isHistoricalNamingPath(path) {
  return HISTORICAL_PATH_PATTERNS.some((pattern) => pattern.test(path));
}

export function findActiveMilestoneReferences(entries) {
  return entries.flatMap(({ path, text }) => {
    if (isHistoricalNamingPath(path)) return [];
    const candidates = [path, text];
    const match = ACTIVE_MILESTONE_PATTERNS
      .map((pattern) => candidates.map((candidate) => candidate.match(pattern)?.[0]).find(Boolean))
      .find(Boolean);
    return match === undefined ? [] : [{ path, match }];
  });
}
```

- [ ] **Step 4: Run the focused policy tests**

Run: `pnpm vitest run tests/contract/capability-naming-policy.test.ts`

Expected: PASS with 2 tests.

- [ ] **Step 5: Commit the policy unit**

```bash
git add scripts/quality/repository/active-naming-policy.mjs tests/contract/capability-naming-policy.test.ts
git commit -m "test: define active capability naming policy"
```

---

### Task 2: Rename repository quality inventory and self-contained checks

**Files:**
- Rename: `scripts/migration/completion-inventory.mjs` -> `scripts/quality/repository/capability-inventory.mjs`
- Rename: `scripts/migration/self-contained-policy.mjs` -> `scripts/quality/repository/self-contained-policy.mjs`
- Rename: `docs/migration/completion-inventory.json` -> `docs/quality/capability-inventory.json`
- Rename: `tests/contract/migration-completion-inventory.test.ts` -> `tests/contract/capability-inventory.test.ts`
- Rename: `tests/contract/migration-self-contained.test.ts` -> `tests/contract/repository-self-contained.test.ts`
- Rename: `tests/contract/migration-characterization-coverage.test.ts` -> `tests/contract/compatibility-baseline-coverage.test.ts`
- Modify: `package.json`
- Modify: `docs/development/characterization.md`
- Modify: `tests/contract/package-config.test.ts`

**Interfaces:**
- Produces package commands `quality:inventory` and `quality:self-contained`.
- Produces `validateCapabilityInventory`, `verifyCapabilityInventory`, `loadCurrentWorktreeFiles`, `loadTrackedFiles`, and `scanTrackedFiles` at the new module paths.

- [ ] **Step 1: Add command and inventory-name expectations before renaming**

```ts
expect(packageJson.scripts).toMatchObject({
  "quality:inventory": "node scripts/quality/repository/capability-inventory.mjs docs/quality/capability-inventory.json",
  "quality:self-contained": "node scripts/quality/repository/self-contained-policy.mjs",
});
expect(packageJson.scripts).not.toHaveProperty("migration:inventory");
expect(packageJson.scripts).not.toHaveProperty("migration:scan");
```

- [ ] **Step 2: Run the exact package and inventory tests to capture RED**

Run: `pnpm vitest run tests/contract/package-config.test.ts tests/contract/migration-completion-inventory.test.ts tests/contract/migration-self-contained.test.ts`

Expected: FAIL because the new commands and paths are absent.

- [ ] **Step 3: Move the files with Git history**

```bash
mkdir -p scripts/quality/repository docs/quality
git mv scripts/migration/completion-inventory.mjs scripts/quality/repository/capability-inventory.mjs
git mv scripts/migration/self-contained-policy.mjs scripts/quality/repository/self-contained-policy.mjs
git mv docs/migration/completion-inventory.json docs/quality/capability-inventory.json
git mv tests/contract/migration-completion-inventory.test.ts tests/contract/capability-inventory.test.ts
git mv tests/contract/migration-self-contained.test.ts tests/contract/repository-self-contained.test.ts
git mv tests/contract/migration-characterization-coverage.test.ts tests/contract/compatibility-baseline-coverage.test.ts
```

- [ ] **Step 4: Rename the inventory interface and upgrade its naming-only schema**

Update the module exports and tests from `validateCompletionInventory` /
`verifyCompletionInventory` to `validateCapabilityInventory` /
`verifyCapabilityInventory`. Set `schema_version` to `2`, remove
`source_task_id`, rename the top-level `milestones` array to
`capability_groups`, rename each entry's `evidence` object to `verification`,
and remove `audit_anchor`. Preserve `local_status`, capabilities, owners, tests,
and gates. Replace group IDs with this exact ordered list:

```json
[
  "compatibility-baseline",
  "desktop-foundation",
  "deterministic-core",
  "media-resources",
  "standard-pipeline",
  "provider-platform",
  "specialized-pipelines",
  "desktop-workflows",
  "release-hardening",
  "agent-creation"
]
```

Keep every existing capability, owner, test, gate, and PASS association in its
current group. Update test and gate paths to their semantic names. The v2 JSON
must contain no path under `docs/migration/**`.

- [ ] **Step 5: Update package commands, imports, defaults, and current docs**

Set the default inventory path to `docs/quality/capability-inventory.json`,
update all test imports to `scripts/quality/repository/**`, and replace the two
current commands in `docs/development/characterization.md`.

- [ ] **Step 6: Run the renamed repository-quality contracts**

Run: `pnpm vitest run tests/contract/capability-inventory.test.ts tests/contract/repository-self-contained.test.ts tests/contract/compatibility-baseline-coverage.test.ts tests/contract/package-config.test.ts`

Expected: PASS.

- [ ] **Step 7: Run both new commands**

Run: `pnpm quality:inventory`

Expected: `MIGRATION_INVENTORY_VALID` is no longer emitted; replace the stable
success token with `CAPABILITY_INVENTORY_VALID groups=10` and assert it in
the contract.

Run: `pnpm quality:self-contained -- --enforce`

Expected: `[]` and exit 0.

- [ ] **Step 8: Commit repository-quality naming**

```bash
git add package.json scripts/quality/repository docs/quality docs/development/characterization.md tests/contract
git commit -m "refactor: name repository checks by capability"
```

---

### Task 3: Rename deterministic core, media resources, and standard pipeline gates

**Files:**
- Rename: `vitest.m2-coverage.config.ts` -> `vitest.deterministic-core.coverage.config.ts`
- Rename: `vitest.m3-coverage.config.ts` -> `vitest.media-resources.coverage.config.ts`
- Rename: `vitest.m4-coverage.config.ts` -> `vitest.standard-pipeline.coverage.config.ts`
- Rename: `scripts/m3-audit.mjs` -> `scripts/quality/media-resources/audit.mjs`
- Rename: `scripts/run-m3-gate.mjs` -> `scripts/run-media-resources-gate.mjs`
- Rename: `scripts/m4-audit.mjs`, `scripts/m4-compatibility.mjs`, `scripts/m4-network-denial.mjs`, `scripts/m4-process.mjs` -> `scripts/quality/standard-pipeline/`
- Rename: `scripts/run-m4-tests.mjs`, `scripts/run-m4-coverage.mjs`, `scripts/run-m4-canonical.mjs`, `scripts/run-m4-repeat.mjs` -> `scripts/run-standard-pipeline-*.mjs`
- Rename: `tests/contract/m2-*.test.ts` -> `tests/contract/deterministic-core-*.test.ts`
- Rename: `tests/contract/m3-audit.test.ts` -> `tests/contract/media-resources-audit.test.ts`
- Rename: `tests/contract/m3-gate-runner.test.ts` -> `tests/contract/media-resources-gate-runner.test.ts`
- Rename: `tests/contract/m3-legacy-template.contract.test.ts` -> `tests/contract/media-resources-legacy-template.contract.test.ts`
- Rename: `tests/contract/m3-media-golden.contract.test.ts` -> `tests/contract/media-resources-golden.contract.test.ts`
- Rename: `tests/contract/m4-audit.test.ts` -> `tests/contract/standard-pipeline-audit.test.ts`
- Rename: `tests/contract/m4-boundaries.contract.test.ts` -> `tests/contract/standard-pipeline-boundaries.contract.test.ts`
- Rename: `tests/contract/m4-network-denial.contract.test.ts` -> `tests/contract/standard-pipeline-network-denial.contract.test.ts`
- Rename: `tests/contract/m4-standard-golden.contract.test.ts` -> `tests/contract/standard-pipeline-golden.contract.test.ts`
- Rename: `tests/support/m4-fixtures.ts` -> `tests/support/standard-pipeline-fixtures.ts`
- Rename: `tests/support/m4-network-probe.mjs` -> `tests/support/standard-pipeline-network-probe.mjs`
- Rename: `docs/development/m4-audit.md` -> `docs/development/standard-pipeline-audit.md`
- Rename: `docs/development/m4-verification.md` -> `docs/development/standard-pipeline-verification.md`
- Rename: `.github/workflows/m3-visual-windows.yml` -> `.github/workflows/media-resources-visual-windows.yml`
- Modify: `package.json`, `scripts/m3-audit.mjs` consumers, `.github/workflows/desktop-build.yml`, current README/docs, and affected tests.

**Interfaces:**
- Produces `test:deterministic-core`, `test:deterministic-core:coverage`.
- Produces `test:media-resources`, `test:media-resources:unit`, `test:media-resources:coverage`, `test:media-resources:visual`.
- Produces `test:standard-pipeline`, `test:standard-pipeline:coverage`, `test:standard-pipeline:canonical`, `test:standard-pipeline:repeat`.
- Renames `M4_TESTS` to `STANDARD_PIPELINE_TESTS` without changing the array.

- [ ] **Step 1: Change exact package-script contracts to the new command set**

```ts
expect(packageJson.scripts).toMatchObject({
  "test:deterministic-core": expect.any(String),
  "test:deterministic-core:coverage": "vitest run --config vitest.deterministic-core.coverage.config.ts",
  "test:media-resources": "pnpm test:media-resources:unit && pnpm test:media-resources:coverage && pnpm media:fixtures:check && pnpm templates:check",
  "test:standard-pipeline": "node scripts/run-standard-pipeline-tests.mjs",
});
for (const oldName of ["test:m2", "test:m3", "test:m4"]) {
  expect(packageJson.scripts).not.toHaveProperty(oldName);
}
```

- [ ] **Step 2: Run focused contracts and capture RED**

Run: `pnpm vitest run tests/contract/package-config.test.ts tests/contract/m2-boundaries.contract.test.ts tests/contract/m3-gate-runner.test.ts tests/contract/m4-boundaries.contract.test.ts`

Expected: FAIL on old command and path expectations.

- [ ] **Step 3: Perform the exact path renames**

Use `git mv` for every file listed in this task. Place the four standard-pipeline
modules at:

```text
scripts/quality/standard-pipeline/audit.mjs
scripts/quality/standard-pipeline/compatibility.mjs
scripts/quality/standard-pipeline/network-denial.mjs
scripts/quality/standard-pipeline/process.mjs
```

- [ ] **Step 4: Update imports, constants, commands, audit IDs, and evidence directories**

Replace `M2` / `M3` / `M4` exported and local gate identifiers with
`DETERMINISTIC_CORE`, `MEDIA_RESOURCES`, and `STANDARD_PIPELINE`. Keep JSON task
schema fields that use domain version labels unchanged unless they explicitly
identify a milestone gate.

- [ ] **Step 5: Run focused renamed contracts**

Run: `pnpm vitest run tests/contract/deterministic-core-boundaries.contract.test.ts tests/contract/deterministic-core-golden.contract.test.ts tests/contract/media-resources-audit.test.ts tests/contract/media-resources-gate-runner.test.ts tests/contract/media-resources-legacy-template.contract.test.ts tests/contract/media-resources-golden.contract.test.ts tests/contract/standard-pipeline-audit.test.ts tests/contract/standard-pipeline-boundaries.contract.test.ts tests/contract/standard-pipeline-network-denial.contract.test.ts tests/contract/standard-pipeline-golden.contract.test.ts`

Expected: PASS.

- [ ] **Step 6: Run the renamed capability commands**

Run: `pnpm test:deterministic-core`

Run: `pnpm test:deterministic-core:coverage`

Run: `pnpm test:media-resources`

Run: `pnpm test:standard-pipeline`

Run: `pnpm test:standard-pipeline:coverage`

Expected: every command exits 0 with its pre-rename thresholds intact.

- [ ] **Step 7: Commit the core capability rename**

```bash
git add package.json vitest.* scripts/quality scripts/run-* tests/contract tests/support docs/development .github/workflows README.md
git commit -m "refactor: name core gates by capability"
```

---

### Task 4: Rename the provider-core gate family

**Files:**
- Rename: `vitest.m5a-coverage.config.ts` -> `vitest.provider-core.coverage.config.ts`
- Rename directory: `scripts/m5a/` -> `scripts/quality/provider-core/`
- Move and rename: `scripts/m5a-audit.mjs`, `scripts/m5a-audit.runtime.mjs`, `scripts/m5a-network-guard.mjs`, `scripts/m5a-toolchain-policy.mjs`, `scripts/m5a-toolchain-policy.json` -> `scripts/quality/provider-core/`
- Rename: `scripts/run-m5a-{tests,coverage,canonical,repeat}*` -> `scripts/run-provider-core-{tests,coverage,canonical,repeat}*`
- Rename: `scripts/write-m5a-trusted-record.mjs` -> `scripts/write-provider-core-trusted-record.mjs`
- Rename: `tests/contract/m5a-*.test.ts` -> `tests/contract/provider-core-*.test.ts`
- Modify: `package.json`, `tests/contract/package-config.test.ts`, current README/docs, and all imports of the renamed modules.

**Interfaces:**
- Produces `test:provider-core`, `test:provider-core:coverage`, `test:provider-core:canonical`, `test:provider-core:repeat`, and `provider-core:audit`.
- Renames `M5A_TESTS`, `M5A_COVERAGE_*`, and `M5A_ADAPTER_THRESHOLDS` to `PROVIDER_CORE_*` with byte-for-byte equivalent values.

- [ ] **Step 1: Change provider-core command and coverage expectations to RED**

```ts
expect(packageJson.scripts).toMatchObject({
  "test:provider-core": "node scripts/run-provider-core-tests.mjs",
  "test:provider-core:coverage": "node scripts/run-provider-core-coverage.mjs",
  "test:provider-core:canonical": "node scripts/run-provider-core-canonical.mjs",
  "test:provider-core:repeat": "node scripts/run-provider-core-repeat.mjs",
});
expect(packageJson.scripts).not.toHaveProperty("test:m5a");
```

- [ ] **Step 2: Run provider-core contracts and capture RED**

Run: `pnpm vitest run tests/contract/m5a-gate-runner.test.ts tests/contract/m5a-audit.test.ts tests/contract/m5a-package.contract.test.ts tests/contract/package-config.test.ts`

Expected: FAIL on new paths, commands, and identifiers.

- [ ] **Step 3: Move the provider-core files and update every import**

Use `git mv` for the exact files above. Rename audit IDs, schema IDs, evidence
directories, exported types, and constants from `m5a` / `M5A` to
`provider-core` / `PROVIDER_CORE`. Do not change the schema field set or digest
inputs other than the renamed identifier value.

- [ ] **Step 4: Run all renamed provider-core contracts**

Run: `pnpm vitest run tests/contract/provider-core-*.test.ts`

Expected: PASS.

- [ ] **Step 5: Run the complete provider-core gates**

Run: `pnpm test:provider-core`

Run: `pnpm test:provider-core:coverage`

Run: `pnpm test:provider-core:canonical`

Expected: all commands exit 0 and coverage remains at the existing provider-core thresholds.

- [ ] **Step 6: Commit provider-core naming**

```bash
git add package.json vitest.provider-core.coverage.config.ts scripts/quality/provider-core scripts/run-provider-core-* scripts/write-provider-core-trusted-record.mjs tests/contract/provider-core-* README.md docs
git commit -m "refactor: name provider core gates semantically"
```

---

### Task 5: Rename workflow-provider gates

**Files:**
- Rename: `vitest.m5b-coverage.config.ts` -> `vitest.workflow-providers.coverage.config.ts`
- Rename directory: `scripts/m5b/` -> `scripts/quality/workflow-providers/`
- Move: `scripts/m5b-audit.mjs`, `scripts/m5b-audit.runtime.mjs` -> `scripts/quality/workflow-providers/`
- Rename: `scripts/run-m5b-{tests,coverage,repeat,gate}*` -> `scripts/run-workflow-providers-{tests,coverage,repeat,gate}*`
- Rename: `tests/contract/m5b-*.test.ts` -> `tests/contract/workflow-providers-*.test.ts`
- Modify: `package.json`, aggregate provider commands, current README/docs, package verifier imports, and affected tests.

**Interfaces:**
- Produces `test:workflow-providers`, `test:workflow-providers:coverage`, `test:workflow-providers:repeat`.
- Renames every `M5B_*` exported value to `WORKFLOW_PROVIDERS_*` without changing its value.

- [ ] **Step 1: Write new exact command/config expectations and run them RED**

Run: `pnpm vitest run tests/contract/m5b-package.contract.test.ts tests/contract/m5b-audit.test.ts tests/contract/package-config.test.ts`

Expected: FAIL after expectations are changed to `workflow-providers`.

- [ ] **Step 2: Move files and replace path, identifier, audit, and evidence names**

Use `git mv` for the files above. Keep workflow import, compilation, package
material, provider-source, candidate, and repeat semantics unchanged.

- [ ] **Step 3: Run focused and complete gates**

Run: `pnpm vitest run tests/contract/workflow-providers-*.test.ts`

Run: `pnpm test:workflow-providers`

Run: `pnpm test:workflow-providers:coverage`

Expected: PASS.

- [ ] **Step 4: Commit workflow-provider naming**

```bash
git add package.json vitest.workflow-providers.coverage.config.ts scripts/quality/workflow-providers scripts/run-workflow-providers-* tests/contract/workflow-providers-* scripts/verify-package.runtime.mjs README.md docs
git commit -m "refactor: name workflow provider gates semantically"
```

---

### Task 6: Rename direct-media and speech-provider gates

**Files:**
- Rename: `vitest.m5c-coverage.config.ts` -> `vitest.direct-media-providers.coverage.config.ts`
- Rename: `vitest.m5d-coverage.config.ts` -> `vitest.speech-providers.coverage.config.ts`
- Rename directories: `scripts/m5c/` -> `scripts/quality/direct-media-providers/`; `scripts/m5d/` -> `scripts/quality/speech-providers/`
- Move root audit/runtime modules into their capability directories.
- Rename root `run-m5c-*` -> `run-direct-media-providers-*`.
- Rename root `run-m5d-*` -> `run-speech-providers-*`.
- Rename `tests/contract/m5c-*` -> `tests/contract/direct-media-providers-*`.
- Rename `tests/contract/m5d-*` -> `tests/contract/speech-providers-*`.
- Rename `tests/integration/m5d-speech-runtime.test.ts` -> `tests/integration/speech-providers-runtime.test.ts`.
- Modify: `package.json`, current docs, aggregate provider references, package verifier references, and affected tests.

**Interfaces:**
- Produces `test:direct-media-providers`, `:coverage`, `:repeat`.
- Produces `test:speech-providers`, `:coverage`, `:repeat`.
- Renames `M5C_*` to `DIRECT_MEDIA_PROVIDERS_*` and `M5D_*` to `SPEECH_PROVIDERS_*` with unchanged values.

- [ ] **Step 1: Update command and config contracts, then capture RED**

Run: `pnpm vitest run tests/contract/m5c-evidence.test.ts tests/contract/m5d-evidence.test.ts tests/contract/package-config.test.ts`

Expected: FAIL on the new direct-media and speech names.

- [ ] **Step 2: Move direct-media files and update exact identifiers**

```text
vitest.direct-media-providers.coverage.config.ts
scripts/quality/direct-media-providers/audit.mjs
scripts/quality/direct-media-providers/audit.runtime.mjs
scripts/run-direct-media-providers-tests.mjs
scripts/run-direct-media-providers-tests.runtime.mjs
scripts/run-direct-media-providers-coverage.mjs
scripts/run-direct-media-providers-repeat.mjs
scripts/run-direct-media-providers-gate.mjs
```

- [ ] **Step 3: Move speech-provider files and update exact identifiers**

```text
vitest.speech-providers.coverage.config.ts
scripts/quality/speech-providers/audit.mjs
scripts/quality/speech-providers/audit.runtime.mjs
scripts/run-speech-providers-tests.mjs
scripts/run-speech-providers-tests.runtime.mjs
scripts/run-speech-providers-coverage.mjs
scripts/run-speech-providers-repeat.mjs
scripts/run-speech-providers-gate.mjs
scripts/run-speech-providers-check.runtime.mjs
```

- [ ] **Step 4: Run focused and complete capability gates**

Run: `pnpm vitest run tests/contract/direct-media-providers-*.test.ts tests/contract/speech-providers-*.test.ts tests/integration/speech-providers-runtime.test.ts`

Run: `pnpm test:direct-media-providers`

Run: `pnpm test:direct-media-providers:coverage`

Run: `pnpm test:speech-providers`

Run: `pnpm test:speech-providers:coverage`

Expected: PASS.

- [ ] **Step 5: Commit direct-media and speech naming**

```bash
git add package.json vitest.direct-media-providers.coverage.config.ts vitest.speech-providers.coverage.config.ts scripts/quality/direct-media-providers scripts/quality/speech-providers scripts/run-direct-media-providers-* scripts/run-speech-providers-* tests scripts/verify-package.runtime.mjs README.md docs
git commit -m "refactor: name media provider gates semantically"
```

---

### Task 7: Rename aggregate provider verification

**Files:**
- Rename: `vitest.m5e-coverage.config.ts` -> `vitest.provider-verification.coverage.config.ts`
- Rename directory: `scripts/m5e/` -> `scripts/quality/provider-verification/`
- Move: `scripts/m5e-audit.mjs`, `scripts/m5e-audit.runtime.mjs` -> `scripts/quality/provider-verification/`
- Rename: `scripts/run-m5e-{tests,coverage,repeat,gate}*` -> `scripts/run-provider-verification-{tests,coverage,repeat,gate}*`
- Rename: `scripts/write-m5e-trusted-record.mjs` -> `scripts/write-provider-verification-trusted-record.mjs`
- Rename: `tests/contract/m5e-*` -> `tests/contract/provider-verification-*`
- Rename: `tests/smoke/m5e-*` -> `tests/smoke/provider-verification-*`
- Rename: `tests/fixtures/media/m5e-rc-output.mp4` -> `tests/fixtures/media/provider-verification-rc-output.mp4`
- Modify: `package.json`, release/package gates, current README/docs, and affected tests.

**Interfaces:**
- Produces `test:provider-verification`, `:coverage`, `:repeat`.
- Renames all `M5E_*` exports, evidence IDs, fixture IDs, and report directories to `PROVIDER_VERIFICATION_*` / `provider-verification`.

- [ ] **Step 1: Change aggregate provider expectations and capture RED**

Run: `pnpm vitest run tests/contract/m5e-local-evidence.test.ts tests/contract/m5e-gate.test.ts tests/contract/package-config.test.ts`

Expected: FAIL on the new aggregate names.

- [ ] **Step 2: Move files and update aggregate provider references**

Keep media evidence, local evidence, fixture matrix, redaction, repeat, package,
and audit validation behavior unchanged. Regenerate a current checked-in trusted
record only through `scripts/write-provider-verification-trusted-record.mjs` if
its identifier or path is part of its digest.

- [ ] **Step 3: Run focused, coverage, and repeat gates**

Run: `pnpm vitest run tests/contract/provider-verification-*.test.ts tests/smoke/provider-verification-*.spec.ts`

Run: `pnpm test:provider-verification`

Run: `pnpm test:provider-verification:coverage`

Run: `pnpm test:provider-verification:repeat`

Expected: PASS.

- [ ] **Step 4: Commit aggregate provider naming**

```bash
git add package.json vitest.provider-verification.coverage.config.ts scripts/quality/provider-verification scripts/run-provider-verification-* scripts/write-provider-verification-trusted-record.mjs tests README.md docs
git commit -m "refactor: name provider verification semantically"
```

---

### Task 8: Rename the four specialized pipeline gates

**Files:**
- Rename directories: `scripts/m6a/` -> `scripts/quality/asset-pipeline/`; `scripts/m6b/` -> `scripts/quality/digital-human-pipeline/`; `scripts/m6c/` -> `scripts/quality/image-to-video-pipeline/`; `scripts/m6d/` -> `scripts/quality/action-transfer-pipeline/`.
- Rename root runners: `run-m6a-*` -> `run-asset-pipeline-*`; `run-m6b-*` -> `run-digital-human-pipeline-*`; `run-m6c-*` -> `run-image-to-video-pipeline-*`; `run-m6d-*` -> `run-action-transfer-pipeline-*`.
- Rename contracts: `m6a-*` -> `asset-pipeline-*`; `m6b-*` -> `digital-human-pipeline-*`; `m6c-*` -> `image-to-video-pipeline-*`; `m6d-*` -> `action-transfer-pipeline-*`.
- Rename fixture directories: `tests/fixtures/m6a`, `m6b`, `m6c`, `m6d` -> their four capability names.
- Modify: release candidate orchestration, package scripts/references, current docs, and affected tests.

**Interfaces:**
- Produces four characterization, production-scan, and gate entrypoint families with semantic names.
- Renames `M6A_*`, `M6B_*`, `M6C_*`, `M6D_*` to `ASSET_PIPELINE_*`, `DIGITAL_HUMAN_PIPELINE_*`, `IMAGE_TO_VIDEO_PIPELINE_*`, `ACTION_TRANSFER_PIPELINE_*`.

- [ ] **Step 1: Change all four gate-runner path expectations and capture RED**

Run: `pnpm vitest run tests/contract/m6a-gate-runner.test.ts tests/contract/m6b-gate-runner.test.ts tests/contract/m6c-gate-runner.test.ts tests/contract/m6d-gate-runner.test.ts`

Expected: four failures on the semantic paths.

- [ ] **Step 2: Move the asset and digital-human pipeline files**

Use `git mv` for the exact directory, root runner, contract, and fixture mappings
above. Update manifest-relative fixture paths and `.d.mts` declarations together.

- [ ] **Step 3: Move the image-to-video and action-transfer pipeline files**

Use `git mv` for the exact directory, root runner, contract, and fixture mappings
above. Preserve characterization input/output/security-difference bytes.

- [ ] **Step 4: Run the full renamed pipeline contract set**

Run: `pnpm vitest run tests/contract/asset-pipeline-*.test.ts tests/contract/digital-human-pipeline-*.test.ts tests/contract/image-to-video-pipeline-*.test.ts tests/contract/action-transfer-pipeline-*.test.ts`

Expected: PASS.

- [ ] **Step 5: Run each semantic production scanner and gate**

Run: `node scripts/run-asset-pipeline-production-scan.mjs`

Run: `node scripts/run-digital-human-pipeline-production-scan.mjs`

Run: `node scripts/run-image-to-video-pipeline-production-scan.mjs`

Run: `node scripts/run-action-transfer-pipeline-production-scan.mjs`

Expected: each scanner exits 0 with its existing empty finding set.

- [ ] **Step 6: Commit specialized pipeline naming**

```bash
git add scripts/quality scripts/run-*-pipeline-* tests/contract tests/fixtures package.json docs README.md
git commit -m "refactor: name specialized pipeline gates semantically"
```

---

### Task 9: Rename desktop workflow gates

**Files:**
- Rename directories: `scripts/m7/` -> `scripts/quality/desktop-workflows/`; `scripts/m7a/` -> `scripts/quality/history-storage/`; `scripts/m7b/` -> `scripts/quality/history-workbench/`; `scripts/m7c/` -> `scripts/quality/batch-creation/`.
- Rename root runners: `run-m7-*` -> `run-desktop-workflows-*`; `run-m7a-*` -> `run-history-storage-*`; `run-m7b-*` -> `run-history-workbench-*`; `run-m7c-*` -> `run-batch-creation-*`.
- Rename: `vitest.m7-renderer-coverage.config.ts` -> `vitest.desktop-workflows.coverage.config.ts`.
- Rename: `tests/contract/m7-gate-runner.test.ts` -> `tests/contract/desktop-workflows-gate-runner.test.ts`.
- Rename: `tests/contract/m7a-gate-runner.test.ts` -> `tests/contract/history-storage-gate-runner.test.ts`.
- Rename: `tests/contract/m7b-check-runner.test.ts` -> `tests/contract/history-workbench-check-runner.test.ts`.
- Rename: `tests/contract/m7c-batch-contracts.contract.test.ts` -> `tests/contract/batch-creation-contracts.contract.test.ts`.
- Rename: `tests/contract/m7c-check-runner.test.ts` -> `tests/contract/batch-creation-check-runner.test.ts`.
- Modify: `package.json`, current renderer/release docs, aggregate gates, and affected tests.

**Interfaces:**
- Produces `test:desktop-workflows:coverage` and semantic gate entrypoints for desktop workflows, history storage, history workbench, and batch creation.
- Renames `M7_RENDERER_*` to `DESKTOP_WORKFLOWS_*` with unchanged values.

- [ ] **Step 1: Change renderer coverage and gate path expectations to RED**

Run: `pnpm vitest run tests/contract/m7-gate-runner.test.ts tests/contract/m7a-gate-runner.test.ts tests/contract/m7b-check-runner.test.ts tests/contract/m7c-check-runner.test.ts tests/contract/package-config.test.ts`

Expected: FAIL on new commands and paths.

- [ ] **Step 2: Move files and update desktop capability identifiers**

Use the exact mappings above. Keep history compatibility, workbench, batch,
localization, Renderer coverage, and production-scan behavior unchanged.

- [ ] **Step 3: Run focused and coverage gates**

Run: `pnpm vitest run tests/contract/desktop-workflows-*.test.ts tests/contract/history-storage-*.test.ts tests/contract/history-workbench-*.test.ts tests/contract/batch-creation-*.test.ts`

Run: `pnpm test:desktop-workflows:coverage`

Expected: PASS at the existing 70 line / 60 branch coverage floor.

- [ ] **Step 4: Commit desktop workflow naming**

```bash
git add package.json vitest.desktop-workflows.coverage.config.ts scripts/quality scripts/run-desktop-workflows-* scripts/run-history-storage-* scripts/run-history-workbench-* scripts/run-batch-creation-* tests/contract docs README.md
git commit -m "refactor: name desktop workflow gates semantically"
```

---

### Task 10: Rename release-hardening gates

**Files:**
- Rename directory: `scripts/m8/` -> `scripts/quality/release-hardening/`.
- Move: `scripts/m8-audit.mjs`, `scripts/m8-audit.d.mts` -> `scripts/quality/release-hardening/audit.mjs`, `audit.d.mts`.
- Rename: `scripts/run-m8-gate.mjs` -> `scripts/run-release-hardening-gate.mjs`.
- Rename: `scripts/run-m8-production-scan.mjs`, `.d.mts` -> `scripts/run-release-hardening-production-scan.mjs`, `.d.mts`.
- Rename: `tests/contract/m8-*` -> `tests/contract/release-hardening-*`.
- Rename: `tests/integration/m8-*` -> `tests/integration/release-hardening-*`.
- Rename fixture directory: `tests/fixtures/m8/` -> `tests/fixtures/release-hardening/`.
- Modify: release scripts, package configuration, current release docs, workflows, and affected tests.

**Interfaces:**
- Produces release-hardening audit, production-scan, lifecycle, startup, update, recovery, performance, process, evidence, and aggregate-gate module names.
- Renames every active `M8_*` identifier and `m8` evidence path to `RELEASE_HARDENING_*` / `release-hardening`.

- [ ] **Step 1: Change release-hardening import and gate expectations to RED**

Run: `pnpm vitest run tests/contract/m8-gate-runner.test.ts tests/contract/m8-audit.test.ts tests/contract/m8-production-scan.test.ts`

Expected: FAIL on new paths and identifiers.

- [ ] **Step 2: Move all release-hardening modules, declarations, tests, and fixtures**

Use `git mv` for every path listed above. Update `.d.mts` module declarations in
the same change as their `.mjs` implementations. Preserve the 12-phase order,
process-exit grace, candidate reinspection, signing, lifecycle, update,
performance, recovery, trusted evidence, and package checks.

- [ ] **Step 3: Run the full release-hardening contracts**

Run: `pnpm vitest run tests/contract/release-hardening-*.test.ts tests/integration/release-hardening-*.test.ts`

Expected: PASS.

- [ ] **Step 4: Run production scan without running the long aggregate gate**

Run: `node scripts/run-release-hardening-production-scan.mjs`

Expected: exit 0 with no findings.

- [ ] **Step 5: Commit release-hardening naming**

```bash
git add scripts/quality/release-hardening scripts/run-release-hardening-* tests/contract/release-hardening-* tests/integration/release-hardening-* tests/fixtures/release-hardening package.json docs/release .github/workflows
git commit -m "refactor: name release hardening gates semantically"
```

---

### Task 11: Rename agent-creation gates

**Files:**
- Rename directory: `scripts/m9/` -> `scripts/quality/agent-creation/`.
- Rename: `scripts/run-m9-gate.mjs` -> `scripts/run-agent-creation-gate.mjs`.
- Rename: `tests/contract/m9-*` -> `tests/contract/agent-creation-*`.
- Rename fixture directory: `tests/fixtures/m9/` -> `tests/fixtures/agent-creation/`.
- Rename: `packages/agent-planning/test/fixtures/m9a-cases.ts` -> `packages/agent-planning/test/fixtures/agent-creation-cases.ts`.
- Rename: `docs/release/m9-local-verification.md` -> `docs/release/agent-creation-local-verification.md`.
- Modify: package/release commands, agent-planning imports, current release docs, aggregate gates, and affected tests.

**Interfaces:**
- Produces the agent-creation evaluation, production-scan, package evidence, supply-chain evidence, audit, and gate module names.
- Renames active `M9_*`, `m9`, and `m9a` identifiers to `AGENT_CREATION_*` / `agent-creation`.

- [ ] **Step 1: Change agent-creation path and exact phase expectations to RED**

Run: `pnpm vitest run tests/contract/m9-gate-runner.test.ts tests/contract/m9-audit.test.ts tests/contract/m9-evaluation.test.ts`

Expected: FAIL on the semantic module and command names.

- [ ] **Step 2: Move the agent-creation modules, tests, fixtures, and current docs**

Use the exact mappings above. Preserve the ten phase commands, exact ordering,
first-failure short circuit, pre/post clean candidate inspection, bounded
nofollow evidence reads, exact metric keys, package predicates, and atomic
LOCAL_PASS writer.

- [ ] **Step 3: Run all renamed agent-creation contracts**

Run: `pnpm vitest run tests/contract/agent-creation-*.test.ts packages/agent-planning/test/fixture-runtime.test.ts`

Expected: PASS.

- [ ] **Step 4: Run the agent-creation production scanner**

Run: `node scripts/quality/agent-creation/production-scan.mjs`

Expected: `[]` and exit 0.

- [ ] **Step 5: Commit agent-creation naming**

```bash
git add scripts/quality/agent-creation scripts/run-agent-creation-gate.mjs tests/contract/agent-creation-* tests/fixtures/agent-creation packages/agent-planning/test docs/release package.json README.md
git commit -m "refactor: name agent creation gates semantically"
```

---

### Task 12: Update cross-cutting consumers and enforce zero active residue

**Files:**
- Modify: `scripts/quality/repository/active-naming-policy.mjs`
- Modify: `tests/contract/capability-naming-policy.test.ts`
- Modify: `package.json`
- Modify active references in: `.github/workflows/**`, `README.md`, `apps/**`, `packages/**`, `resources/**`, `scripts/**`, `tests/**`, `docs/development/**`, `docs/release/**`.
- Preserve unchanged: historical paths listed in Global Constraints.

**Interfaces:**
- Produces `scanActiveCapabilityNames(repositoryRoot): Promise<ReadonlyArray<{ path: string; match: string }>>`.
- Makes the real-worktree naming contract require an empty finding set.

- [ ] **Step 1: Add the real repository scan expectation**

```ts
import { resolve } from "node:path";

import { scanActiveCapabilityNames } from "../../scripts/quality/repository/active-naming-policy.mjs";

it("contains no active milestone or migration entrypoint names", async () => {
  const repositoryRoot = resolve(import.meta.dirname, "../..");
  await expect(scanActiveCapabilityNames(repositoryRoot)).resolves.toEqual([]);
}, 60_000);
```

- [ ] **Step 2: Run the real scan and capture the complete RED finding list**

Run: `pnpm vitest run tests/contract/capability-naming-policy.test.ts -t "contains no active"`

Expected: FAIL and enumerate every remaining active old path/reference.

- [ ] **Step 3: Implement worktree loading through the existing bounded repository loader**

```js
import { loadCurrentWorktreeFiles } from "./self-contained-policy.mjs";

export async function scanActiveCapabilityNames(repositoryRoot) {
  const files = await loadCurrentWorktreeFiles(repositoryRoot);
  return findActiveMilestoneReferences(
    files.map(({ path, bytes }) => ({
      path,
      text: bytes.includes(0) ? "" : bytes.toString("utf8"),
    })),
  );
}
```

Do not add a second Git enumeration or weaken the loader's ENOENT, symlink,
file-type, or read failure policy. Binary files still participate in path
matching, while their bytes are excluded from content matching.

- [ ] **Step 4: Resolve every reported active reference**

Update imports, command strings, filenames, test descriptions, exported
identifiers, report directories, schema identifiers, current docs, workflow
names, and package/release orchestration. Do not edit excluded historical files.

- [ ] **Step 5: Verify exact new root commands and absence of old commands**

```ts
const oldCommands = Object.keys(packageJson.scripts).filter((name) => /^test:m\d|^m\d|^migration:/u.test(name));
expect(oldCommands).toEqual([]);
```

- [ ] **Step 6: Run the policy, package, and aggregate command contracts**

Run: `pnpm vitest run tests/contract/capability-naming-policy.test.ts tests/contract/package-config.test.ts tests/contract/release-candidate.test.ts tests/contract/agent-creation-gate-runner.test.ts`

Expected: PASS and zero active naming findings.

- [ ] **Step 7: Run an independent residue query**

Run:

```bash
rg -n -i '(test:m[0-9]|vitest\.m[0-9]|scripts/m[0-9]|\bM[0-9][A-E]?_)' package.json README.md .github apps packages resources scripts tests docs/development docs/release
```

Expected: no output. Any legitimate domain token must be narrowed in the query
and documented in the policy test rather than broadly allowlisted.

- [ ] **Step 8: Commit the cross-cutting closure**

```bash
git add package.json README.md .github apps packages resources scripts tests docs/development docs/release
git commit -m "test: prevent active milestone naming regressions"
```

---

### Task 13: Run the complete acceptance matrix

**Files:**
- Verify only; modify files only if a failing test exposes a missed rename and repeat that task's RED/GREEN cycle.

**Interfaces:**
- Consumes all semantic commands and gates created in Tasks 1-12.
- Produces a clean, reviewable branch with no active milestone residue.

- [ ] **Step 1: Verify every Vitest coverage profile is addressable**

Run each command separately:

```bash
pnpm test:deterministic-core:coverage
pnpm test:media-resources:coverage
pnpm test:standard-pipeline:coverage
pnpm test:provider-core:coverage
pnpm test:workflow-providers:coverage
pnpm test:direct-media-providers:coverage
pnpm test:speech-providers:coverage
pnpm test:provider-verification:coverage
pnpm test:desktop-workflows:coverage
```

Expected: all commands exit 0 at the unchanged thresholds.

- [ ] **Step 2: Run all repository unit and contract tests**

Run: `CI=true pnpm test`

Expected: exit 0 with zero failed files and zero failed tests.

- [ ] **Step 3: Run root typecheck and repository quality commands**

Run: `CI=true pnpm typecheck`

Run: `CI=true pnpm quality:inventory`

Run: `CI=true pnpm quality:self-contained -- --enforce`

Expected: typecheck exit 0, `CAPABILITY_INVENTORY_VALID groups=10`, and `[]`.

- [ ] **Step 4: Build the desktop application**

Run: `CI=true pnpm build`

Expected: main, preload, and Renderer builds all exit 0.

- [ ] **Step 5: Package and run native verification**

Run: `CI=true pnpm package:current`

Expected: package policy pass, one verified ASAR, and native unpacked-app smoke pass.

- [ ] **Step 6: Verify final naming and Git state**

Run: `pnpm vitest run tests/contract/capability-naming-policy.test.ts`

Run: `git diff --check`

Run: `git status --short --branch`

Expected: naming policy PASS, no diff errors, and only the intended committed
branch state after generated ignored artifacts are removed.

- [ ] **Step 7: Request final code review**

Use `superpowers:requesting-code-review` against the complete branch. Require
reviewers to compare every coverage config and aggregate phase list against the
pre-rename base, and to confirm historical files were not rewritten.

- [ ] **Step 8: Resolve review findings in their owning task**

If review has findings, return to the owning Task 1-12, add a focused failing
contract for the exact finding, apply the minimal correction, commit with that
task's listed files and message family, then repeat Steps 2-6. Do not create an
empty or generic closure commit when review has no findings.
