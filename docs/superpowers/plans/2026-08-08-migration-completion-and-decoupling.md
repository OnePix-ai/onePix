# Migration Completion and Decoupling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove the complete M0-M9 migration, remove every active legacy source implementation and sibling-repository dependency, clean migration process artifacts, and leave onePix independently buildable, testable, packageable, and operational.

**Architecture:** Retain reviewed compatibility outcomes as repository-owned fixtures, verify them with TypeScript contracts, and make all milestone gates consume only the onePix tree. Add a migration boundary scanner and evidence inventory, replace live legacy execution in M3-M8 with self-contained checks, then clean process artifacts only after branch-equivalence and fresh full-suite verification.

**Tech Stack:** Node.js 24, pnpm 11.7.0, TypeScript 7, Vitest 4, Playwright 1.61, Electron 43, Electron Builder 26, Zod, JSON/SHA-256 fixtures, FFmpeg/ffprobe 8.0.1.

## Global Constraints

- Product-facing names are exactly `onePix`, `一素`, `@onepix/*`, and `ai.onepix.desktop`.
- Use pnpm workspaces and strict TypeScript.
- Production Domain, Application, Pipeline, Model Port, and Agent contracts do not depend on Electron, React, provider SDKs, or concrete storage.
- Renderer code does not access Node.js, arbitrary IPC, secrets, FFmpeg, or unrestricted filesystem APIs.
- Agent planning, memory, retrieval, tools, and skills cannot bypass the deterministic pipeline kernel.
- JSON task artifacts remain the first-release source of truth.
- The released application must not bundle or invoke legacy source implementation.
- The legacy source repository remains read-only and is not a final build, test, gate, CI, or packaging dependency.
- The root `README.md` is the only tracked file allowed to name the legacy source project directly.
- Preserve reviewed migration specifications and implementation plans; remove generated SDD reports and scratch artifacts.
- Do not delete a legacy assertion until an exact TypeScript replacement is recorded and verified.
- Do not delete remote branches.

---

## File Structure

- `scripts/migration/self-contained-policy.mjs`: tracked-tree scanner for direct legacy names, sibling paths, legacy-source executables, legacy-source material, and process artifacts.
- `scripts/migration/completion-inventory.mjs`: validates the M0-M9 inventory schema and renders the final evidence table.
- `scripts/compatibility/frozen-run.mjs`: verifies SHA-256-bound compatibility fixtures and returns immutable parsed data.
- `tests/fixtures/compatibility/**`: all retained Golden, history, provider, scenario, template, workflow, and performance baselines.
- `tests/contract/migration-self-contained.test.ts`: scanner and current-tree policy contracts.
- `tests/contract/migration-characterization-coverage.test.ts`: one-to-one replacement coverage for removed legacy source implementation tests and scripts.
- `tests/contract/provider-legacy-compatibility.contract.test.ts`: fixture-backed provider behavior formerly checked by legacy source implementation.
- `docs/migration/completion-inventory.json`: capability-to-owner/test/gate mapping for M0-M9.
- `docs/migration/final-completion-audit.md`: fresh verification evidence and honest target availability.
- Existing `scripts/run-m*-*.mjs`, `scripts/m*/**`, `.github/workflows/*.yml`, and contract tests remain milestone owners and are modified in place.

---

### Task 1: Add the migration boundary scanner and M0-M9 inventory

**Files:**
- Create: `scripts/migration/self-contained-policy.mjs`
- Create: `scripts/migration/completion-inventory.mjs`
- Create: `tests/contract/migration-self-contained.test.ts`
- Create: `tests/contract/migration-completion-inventory.test.ts`
- Create: `docs/migration/completion-inventory.json`
- Modify: `package.json`

**Interfaces:**
- Consumes: tracked file records `{ path: string; bytes: Buffer }` and inventory JSON.
- Produces: `scanTrackedFiles(files): readonly MigrationViolation[]`, `loadTrackedFiles(repositoryRoot): Promise<readonly TrackedFile[]>`, `validateCompletionInventory(value): CompletionInventory`, and CLI commands `pnpm migration:scan` / `pnpm migration:inventory`.

- [ ] **Step 1: Write scanner unit tests before the scanner exists**

Add exact cases to `tests/contract/migration-self-contained.test.ts`:

```ts
import { describe, expect, it } from "vitest";

// @ts-expect-error Added by this task.
import { scanTrackedFiles } from "../../scripts/migration/self-contained-policy.mjs";

const sourceName = ["Pixelle", "Video"].join("-");
const referenceVariable = ["PIXELLE", "REFERENCE", "ROOT"].join("_");

describe("migration self-contained policy", () => {
  it("allows one README history statement and rejects operational references", () => {
    const violations = scanTrackedFiles([
      { path: "README.md", bytes: Buffer.from(`Migrated from ${sourceName}.\n`) },
      { path: "scripts/gate.mjs", bytes: Buffer.from(`const root = "../${sourceName}";`) },
      { path: ".github/workflows/build.yml", bytes: Buffer.from(`${referenceVariable}: legacy`) },
    ]);
    expect(violations.map(({ code, path }: { code: string; path: string }) => [code, path]))
      .toEqual([
        ["legacy-name", "scripts/gate.mjs"],
        ["sibling-path", "scripts/gate.mjs"],
        ["legacy-environment", ".github/workflows/build.yml"],
      ]);
  });

  it("rejects executable legacy source implementation and committed process artifacts", () => {
    const retiredRuntime = ["py", "thon"].join("");
    expect(scanTrackedFiles([
      { path: ["scripts/check", "py"].join("."), bytes: Buffer.from("print('x')\n") },
      { path: ".superpowers/sdd/report.md", bytes: Buffer.from("report\n") },
      { path: "scripts/check.mjs", bytes: Buffer.from(`spawn('${retiredRuntime}', [])\n`) },
    ]).map(({ code }: { code: string }) => code)).toEqual([
      "python-source",
      "process-artifact",
      "python-execution",
    ]);
  });
});
```

- [ ] **Step 2: Run the scanner test and verify red**

Run: `pnpm vitest run tests/contract/migration-self-contained.test.ts`

Expected: FAIL because `scripts/migration/self-contained-policy.mjs` does not exist.

- [ ] **Step 3: Implement the scanner library and report-only CLI**

Implement these exported shapes in `scripts/migration/self-contained-policy.mjs`:

```js
export function scanTrackedFiles(files) {
  const legacyName = ["Pixelle", "Video"].join("-");
  const legacyEnvironment = ["PIXELLE", "REFERENCE", "ROOT"].join("_");
  const violations = [];
  for (const { path, bytes } of files) {
    const normalized = path.replaceAll("\\", "/");
    const source = Buffer.from(bytes).toString("utf8");
    if (normalized.startsWith(".superpowers/sdd/")) {
      violations.push({ code: "process-artifact", path: normalized });
    }
    if (normalized.endsWith(".py")) {
      violations.push({ code: "python-source", path: normalized });
    }
    if (normalized !== "README.md" && source.includes(legacyName)) {
      violations.push({ code: "legacy-name", path: normalized });
    }
    if (source.includes(legacyEnvironment)) {
      violations.push({ code: "legacy-environment", path: normalized });
    }
    const escapedLegacyName = legacyName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    if (new RegExp(String.raw`\.\.[\\/]${escapedLegacyName}(?:[\\/]|$)`, "u").test(source)) {
      violations.push({ code: "sibling-path", path: normalized });
    }
    const retiredExecutables = [["py", "thon"], ["pyt", "hon3"], ["u", "v"], ["py", "test"], ["ru", "ff"]]
      .map((parts) => parts.join(""));
    if (retiredExecutables.some((name) => source.includes(`spawn("${name}"`))) {
      violations.push({ code: "python-execution", path: normalized });
    }
  }
  return Object.freeze(violations.map((value) => Object.freeze(value)));
}
```

Implement `loadTrackedFiles()` with `git ls-files -z`, bounded file reads, symlink rejection, and deterministic UTF-8 path ordering. The CLI prints canonical JSON and exits nonzero only with `--enforce`; initial `pnpm migration:scan` uses report mode so later tasks can remove the known violations incrementally.

- [ ] **Step 4: Add inventory validation tests**

In `tests/contract/migration-completion-inventory.test.ts`, assert schema version 1, exactly `M0` through `M9`, nonempty `capabilities`, `owners`, `tests`, and `gates`, file existence for every listed path, and uniqueness of every milestone/capability.

```ts
const expectedMilestones = Array.from({ length: 10 }, (_, index) => `M${index}`);
expect(inventory.milestones.map(({ id }: { id: string }) => id)).toEqual(expectedMilestones);
expect(new Set(inventory.milestones.flatMap(({ capabilities }) => capabilities)).size)
  .toBe(inventory.milestones.flatMap(({ capabilities }) => capabilities).length);
```

- [ ] **Step 5: Run the inventory test and verify red**

Run: `pnpm vitest run tests/contract/migration-completion-inventory.test.ts`

Expected: FAIL because the validator and inventory do not exist.

- [ ] **Step 6: Implement the inventory and renderer**

Create schema-1 JSON covering these capability groups without completion claims:

```json
{
  "schema_version": 1,
  "source_task_id": "019fe078-4053-7d01-9f44-0aa8e091a512",
  "milestones": [
    { "id": "M0", "capabilities": ["compatibility-baseline"], "owners": ["tests/fixtures"], "tests": ["tests/contract/m2-golden.contract.test.ts", "tests/unit/semantic-comparator.test.ts"], "gates": ["pnpm test:m2"] },
    { "id": "M1", "capabilities": ["electron-foundation"], "owners": ["apps/desktop/src/main", "apps/desktop/src/preload"], "tests": ["apps/desktop/test/security-policy.test.ts"], "gates": ["pnpm build"] },
    { "id": "M2", "capabilities": ["deterministic-kernel"], "owners": ["packages/domain", "packages/application", "packages/pipelines", "packages/persistence"], "tests": ["tests/contract/m2-golden.contract.test.ts"], "gates": ["pnpm test:m2"] },
    { "id": "M3", "capabilities": ["media-template-rendering"], "owners": ["packages/media", "packages/resources"], "tests": ["tests/contract/m3-media-golden.contract.test.ts"], "gates": ["pnpm test:m3"] },
    { "id": "M4", "capabilities": ["standard-pipeline"], "owners": ["apps/desktop/src/utility/standard"], "tests": ["tests/contract/m4-standard-golden.contract.test.ts"], "gates": ["pnpm test:m4"] },
    { "id": "M5", "capabilities": ["provider-adapters", "speech-runtime"], "owners": ["packages/provider-adapters", "apps/desktop/src/utility/provider", "apps/desktop/src/utility/speech"], "tests": ["packages/provider-adapters/test/dashscope-image.test.ts", "packages/provider-adapters/test/openai-compatible-text.test.ts", "packages/provider-adapters/test/edge-speech-registration.test.ts"], "gates": ["pnpm m5e:gate"] },
    { "id": "M6", "capabilities": ["specialized-pipelines"], "owners": ["apps/desktop/src/utility/asset-based", "apps/desktop/src/utility/digital-human", "apps/desktop/src/utility/image-to-video", "apps/desktop/src/utility/action-transfer"], "tests": ["tests/contract/m6a-characterization.test.ts", "tests/contract/m6b-characterization.test.ts", "tests/contract/m6c-characterization.test.ts", "tests/contract/m6d-characterization.test.ts"], "gates": ["pnpm m6a:gate", "pnpm m6b:gate", "pnpm m6c:gate", "pnpm m6d:gate"] },
    { "id": "M7", "capabilities": ["history-batch-localization"], "owners": ["apps/desktop/src/renderer/src/features/history", "apps/desktop/src/utility/batch", "apps/desktop/src/renderer/src/localization"], "tests": ["tests/e2e/history-workbench.electron.spec.ts", "tests/e2e/batch-create.electron.spec.ts", "tests/e2e/localization-template.electron.spec.ts"], "gates": ["pnpm m7:gate"] },
    { "id": "M8", "capabilities": ["release-hardening"], "owners": ["packages/release", "scripts/release", "scripts/m8"], "tests": ["tests/contract/m8-workflow.test.ts"], "gates": ["pnpm m8:gate"] },
    { "id": "M9", "capabilities": ["agent-assisted-creation"], "owners": ["packages/agent-contracts", "packages/agent-planning", "packages/agent-runtime"], "tests": ["tests/e2e/agent-planning.electron.spec.ts"], "gates": ["pnpm m9:gate"] }
  ]
}
```

Add package scripts:

```json
"migration:inventory": "node scripts/migration/completion-inventory.mjs docs/migration/completion-inventory.json",
"migration:scan": "node scripts/migration/self-contained-policy.mjs"
```

- [ ] **Step 7: Run focused tests and inventory report**

Run: `pnpm vitest run tests/contract/migration-self-contained.test.ts tests/contract/migration-completion-inventory.test.ts && pnpm migration:inventory && pnpm migration:scan`

Expected: tests PASS; inventory prints `MIGRATION_INVENTORY_VALID milestones=10`; scan prints current violations without claiming completion.

- [ ] **Step 8: Commit Task 1**

```bash
git add package.json scripts/migration tests/contract/migration-self-contained.test.ts tests/contract/migration-completion-inventory.test.ts docs/migration/completion-inventory.json
git commit -m "test: inventory migration completion boundaries"
```

---

### Task 2: Relocate frozen compatibility assets and prove characterization coverage

**Files:**
- Create: `scripts/compatibility/frozen-run.mjs`
- Create: `tests/contract/migration-characterization-coverage.test.ts`
- Create: `tests/fixtures/compatibility/manifest.json`
- Create: `tests/fixtures/compatibility/coverage-map.json`
- Move: `<removed-legacy-source>/tests/golden/reference/**` to `tests/fixtures/compatibility/golden/**`
- Move: `<removed-legacy-source>/tests/fixtures/legacy-history/v1/**` to `tests/fixtures/compatibility/history/v1/**`
- Move: `<removed-legacy-source>/tests/fixtures/providers/**` to `tests/fixtures/compatibility/providers/**`
- Move: `<removed-legacy-source>/tests/fixtures/scenarios.json` to `tests/fixtures/compatibility/scenarios.json`
- Move: `<removed-legacy-source>/tests/fixtures/templates/expected-inventory.json` to `tests/fixtures/compatibility/templates/expected-inventory.json`
- Move: `<removed-legacy-source>/tests/fixtures/workflows/expected-inventory.json` to `tests/fixtures/compatibility/workflows/expected-inventory.json`
- Modify: `tests/contract/m2-golden.contract.test.ts`
- Modify: `packages/domain/test/domain-schemas.test.ts`
- Modify: `packages/persistence/test/history-repository.test.ts`
- Modify: `packages/persistence/test/legacy-history-importer.test.ts`
- Modify: `packages/persistence/test/task-store.test.ts`
- Modify: `packages/resources/test/legacy-template-import.test.ts`
- Modify: `tests/contract/persistence-v1.contract.test.ts`
- Modify: `tests/contract/workflow-assets.contract.test.ts`
- Modify: `scripts/import-workflows.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: SHA-256 indexed compatibility fixture files.
- Produces: `readFrozenManifest(root, manifestPath): Promise<FrozenManifest>` and `readFrozenEntry(root, entry): Promise<Readonly<unknown>>`; `pnpm test:compatibility`.

- [ ] **Step 1: Write frozen-reader failure tests**

Add to `tests/contract/migration-characterization-coverage.test.ts` a temporary fixture with one valid file, then assert traversal, duplicate path, symlink, wrong hash, extra manifest keys, and unindexed file rejection.

```ts
await expect(readFrozenManifest(root, join(root, "manifest.json"))).resolves.toMatchObject({
  schema_version: 1,
  entries: [{ path: "sample.json", sha256: expectedHash }],
});
await writeFile(join(root, "sample.json"), "tampered\n");
await expect(readFrozenManifest(root, join(root, "manifest.json"))).rejects.toThrow(/digest/iu);
```

- [ ] **Step 2: Run the focused test and verify red**

Run: `pnpm vitest run tests/contract/migration-characterization-coverage.test.ts`

Expected: FAIL because `scripts/compatibility/frozen-run.mjs` does not exist.

- [ ] **Step 3: Implement strict frozen fixture loading**

Use `lstat`, `realpath`, containment checks, `JSON.parse`, exact-key validation, UTF-8 round-trip validation, and `createHash("sha256")`. Return frozen objects and never write from the verification path.

```js
export async function readFrozenEntry(root, entry) {
  const path = resolve(root, entry.path);
  if (relative(root, path).startsWith("..")) throw new TypeError("Frozen entry escaped root");
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new TypeError("Frozen entry is not a regular file");
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
    throw new TypeError(`Frozen entry digest differs: ${entry.path}`);
  }
  return Object.freeze(JSON.parse(bytes.toString("utf8")));
}
```

- [ ] **Step 4: Move assets and update every consumer path**

Use `git mv` for tracked data. Generate `tests/fixtures/compatibility/manifest.json` with a sorted entry for every retained file except the manifest itself, including exact relative path and SHA-256. Keep existing M6 and `tests/fixtures/media/**` assets in their canonical directories. Compare duplicate media by SHA-256; retain the currently consumed deterministic media set and record distinct legacy bytes only if a TypeScript contract consumes them.

Update all imports to `tests/fixtures/compatibility/**`. Update `scripts/import-workflows.mjs` to read the moved inventory path while leaving write-mode decoupling to Task 6.

- [ ] **Step 5: Add exact characterization replacement coverage**

`coverage-map.json` has schema version 1 and one entry for every removed legacy source implementation test/script. Each entry includes `legacy_artifact`, `replacement_tests`, and `fixtures`. While the legacy source implementation files still exist, the contract obtains their tracked list from `git ls-files <removed-legacy-source>` filtered to `.py`, compares it exactly to the map, and verifies every replacement path exists. Task 7 changes only that first assertion to require every mapped legacy artifact to be absent; it keeps the replacement-path and fixture checks permanently.

Required behavioral mappings (the committed JSON uses these full source paths and exact replacement files):

```json
{
  "<removed-legacy-source>/tests/characterization/test_normalize.py": ["tests/unit/semantic-comparator.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_semantic_comparator.py": ["tests/unit/semantic-comparator.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_storyboard_models.py": ["packages/domain/test/domain-schemas.test.ts", "packages/persistence/test/legacy-history-importer.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_progress_and_media_models.py": ["packages/contracts/test/progress-event.test.ts", "packages/media/test/contracts.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_persistence_contract.py": ["packages/persistence/test/history-repository.test.ts", "tests/contract/persistence-v1.contract.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_resource_inventory.py": ["packages/resources/test/bundle-loader.test.ts", "packages/resources/test/template-bundle.test.ts", "tests/contract/workflow-assets.contract.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_template_contract.py": ["packages/resources/test/legacy-template-import.test.ts", "tests/contract/production-templates.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_linear_pipeline_trace.py": ["packages/pipelines/test/pipeline-runner.test.ts", "packages/pipelines/test/pipeline-recovery.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_standard_pipeline_trace.py": ["apps/desktop/test/standard-services.test.ts", "tests/contract/m4-standard-golden.contract.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_video_service_contract.py": ["packages/media/test/media-executor.test.ts", "packages/media/test/audio-concat.test.ts", "tests/integration/standard-media.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_no_external_io.py": ["tests/contract/m4-network-denial.contract.test.ts", "tests/contract/m5e-production-boundaries.test.ts"],
  "<removed-legacy-source>/tests/characterization/providers/test_image_provider_contract.py": ["packages/provider-adapters/test/dashscope-image.test.ts", "packages/provider-adapters/test/openai-image.test.ts", "packages/provider-adapters/test/seedream-image.test.ts"],
  "<removed-legacy-source>/tests/characterization/providers/test_llm_contract.py": ["packages/provider-adapters/test/openai-compatible-text.test.ts"],
  "<removed-legacy-source>/tests/characterization/providers/test_video_provider_contract.py": ["packages/provider-adapters/test/dashscope-video.test.ts", "packages/provider-adapters/test/kling-video.test.ts", "packages/provider-adapters/test/seedance-video.test.ts"],
  "<removed-legacy-source>/tests/characterization/providers/test_vision_provider_contract.py": ["packages/provider-adapters/test/dashscope-vision.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_asset_based_reference.py": ["tests/contract/m6a-characterization.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_batch_contract.py": ["packages/application/test/batch-create.test.ts", "tests/contract/m7c-batch-contracts.contract.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_reference_manifest.py": ["tests/contract/m2-golden.contract.test.ts"],
  "<removed-legacy-source>/tests/characterization/test_scenario_catalog.py": ["tests/contract/migration-characterization-coverage.test.ts"]
}
```

Map `compare_reference.py`, `normalize.py`, and `trace.py` to `tests/unit/semantic-comparator.test.ts`; `generate_media_fixtures.py` and `probe_media.py` to `tests/unit/media-fixture-generator.test.ts` and `tests/contract/m3-media-golden.contract.test.ts`; `run_reference.py`, `fakes.py`, and `run_asset_reference.py` to `tests/contract/m2-golden.contract.test.ts`, `tests/contract/m4-standard-golden.contract.test.ts`, and `tests/contract/m6a-characterization.test.ts`; `provider_trace.py` and provider `conftest.py` to the exact eight provider adapter tests listed in Task 4. Map all six package-marker `__init__.py` files to `tests/contract/migration-characterization-coverage.test.ts`, because their only behavior is legacy source implementation package discovery and the replacement proves that legacy source implementation discovery is no longer required.

- [ ] **Step 6: Add the compatibility package script and run focused suites**

Add:

```json
"test:compatibility": "vitest run tests/contract/migration-characterization-coverage.test.ts tests/contract/m2-golden.contract.test.ts tests/contract/persistence-v1.contract.test.ts tests/contract/workflow-assets.contract.test.ts tests/unit/semantic-comparator.test.ts"
```

Run: `pnpm test:compatibility && pnpm test:m2 && pnpm test:m3:unit`

Expected: PASS with all moved fixture hashes verified.

- [ ] **Step 7: Commit Task 2**

```bash
git add package.json scripts/compatibility scripts/import-workflows.mjs tests/fixtures/compatibility tests/contract packages/domain/test packages/persistence/test packages/resources/test
git commit -m "test: own frozen migration compatibility assets"
```

---

### Task 3: Replace M3 and M4 live legacy source implementation gates with TypeScript compatibility gates

**Files:**
- Modify: `scripts/m3-audit.mjs`
- Modify: `scripts/run-m3-gate.mjs`
- Modify: `scripts/m4-audit.mjs`
- Modify: `scripts/run-m4-canonical.mjs`
- Modify: `scripts/run-m4-repeat.mjs`
- Modify: `tests/contract/m3-audit.test.ts`
- Modify: `tests/contract/m3-gate-runner.test.ts`
- Modify: `tests/contract/m4-audit.test.ts`
- Modify: `tests/contract/m4-boundaries.contract.test.ts`
- Modify: `tests/contract/m4-gate-runner.test.ts`
- Modify: `docs/development/m4-audit.md`
- Modify: `docs/development/m4-verification.md`

**Interfaces:**
- Consumes: `pnpm test:compatibility` and the moved Golden manifest.
- Produces: M3 gate `compatibility-contracts`; M4 audit identity `compatibility` with `{ manifestSha256, schemaVersion, scenarioCount }`; no legacy source snapshot lifecycle.

- [ ] **Step 1: Change M3 tests to require one self-contained compatibility gate**

Replace expectations for the two legacy source implementation gates with:

```ts
expect(M3_AUDIT_GATES).toContainEqual({
  command: "pnpm test:compatibility",
  dod: "9",
  id: "compatibility-contracts",
  target: "local",
});
expect(M3_AUDIT_GATES.map(({ id }) => id)).toEqual(["compatibility-contracts"]);
```

In the runner test, capture execution and require `{ executable: "pnpm", args: ["test:compatibility"] }`.

- [ ] **Step 2: Run M3 tests and verify red**

Run: `pnpm vitest run tests/contract/m3-audit.test.ts tests/contract/m3-gate-runner.test.ts`

Expected: FAIL because current audit and runner still expose live legacy source implementation phases.

- [ ] **Step 3: Implement the M3 phase replacement**

Replace both old gate definitions and execution plans with `compatibility-contracts`. Preserve evidence schema version 1 because the record shape is unchanged; the fixed gate list and command binding make stale old evidence invalid.

- [ ] **Step 4: Change M4 tests to require a frozen compatibility identity**

Update fixture audit records and boundary assertions to require:

```ts
expect(record.compatibility).toEqual({
  manifestSha256: "a".repeat(64),
  scenarioCount: 17,
  schemaVersion: 1,
});
expect(record).not.toHaveProperty("python");
expect(M4_CANONICAL_COMMANDS.map(({ id }) => id)).toContain("compatibility-contracts");
```

Assert canonical preparation never invokes `git archive`, any retired environment/test/lint executable, or a sibling checkout.

- [ ] **Step 5: Run M4 tests and verify red**

Run: `pnpm vitest run tests/contract/m4-audit.test.ts tests/contract/m4-boundaries.contract.test.ts tests/contract/m4-gate-runner.test.ts`

Expected: FAIL on the current `python` audit field and command list.

- [ ] **Step 6: Implement self-contained M4 canonical identity and repeat flow**

Delete the legacy snapshot-preparation helper, legacy Git identity, legacy environment fields, and cleanup branches from `scripts/run-m4-canonical.mjs`. Add:

```js
async function compatibilityIdentity(repositoryRoot) {
  const manifestPath = join(repositoryRoot, "tests", "fixtures", "compatibility", "golden", "manifest.json");
  const bytes = await readFile(manifestPath);
  const manifest = JSON.parse(bytes.toString("utf8"));
  return Object.freeze({
    manifestSha256: createHash("sha256").update(bytes).digest("hex"),
    scenarioCount: Object.keys(manifest.scenarios).length,
    schemaVersion: manifest.schema_version,
  });
}
```

Run `pnpm test:compatibility` as the canonical compatibility phase. Update repeat required phases and audit parsing to the new identity. Increment the M4 audit record schema only if the serialized record shape is versioned in current code; reject the previous shape explicitly.

- [ ] **Step 7: Run M3/M4 focused and integration suites**

Run: `pnpm vitest run tests/contract/m3-audit.test.ts tests/contract/m3-gate-runner.test.ts tests/contract/m4-audit.test.ts tests/contract/m4-boundaries.contract.test.ts tests/contract/m4-gate-runner.test.ts && pnpm test:m3 && pnpm test:m4`

Expected: PASS without executing legacy source implementation or reading outside the repository.

- [ ] **Step 8: Commit Task 3**

```bash
git add scripts/m3-audit.mjs scripts/run-m3-gate.mjs scripts/m4-audit.mjs scripts/run-m4-canonical.mjs scripts/run-m4-repeat.mjs tests/contract/m3-audit.test.ts tests/contract/m3-gate-runner.test.ts tests/contract/m4-audit.test.ts tests/contract/m4-boundaries.contract.test.ts tests/contract/m4-gate-runner.test.ts docs/development/m4-audit.md docs/development/m4-verification.md
git commit -m "test: make m3 and m4 compatibility gates self contained"
```

---

### Task 4: Replace M5 provider legacy source implementation phases and sibling-name package rules

**Files:**
- Create: `tests/contract/provider-legacy-compatibility.contract.test.ts`
- Modify: `scripts/run-m5c-tests.runtime.mjs`
- Modify: `scripts/run-m5e-check.runtime.mjs`
- Modify: `scripts/run-m5e-tests.runtime.mjs`
- Modify: `scripts/m5c/evidence.mjs`
- Modify: `scripts/m5e/local-evidence.mjs`
- Modify: `scripts/m5b/package-material.mjs`
- Modify: `scripts/m5c/package-material.mjs`
- Modify: `tests/contract/m5c-evidence.test.ts`
- Modify: `tests/contract/m5e-gate.test.ts`
- Modify: `tests/contract/m5e-local-evidence.test.ts`
- Modify: `tests/contract/m5b-package.contract.test.ts`
- Modify: `tests/contract/m5c-production-boundaries.test.ts`
- Modify: `tests/contract/m5d-production-boundaries.test.ts`
- Modify: `tests/contract/m5e-production-boundaries.test.ts`

**Interfaces:**
- Consumes: `tests/fixtures/compatibility/providers/**` and existing provider adapter ports.
- Produces: M5C/M5E `provider-compatibility` phase; package scanners that reject any parent-directory runtime dependency rather than one named sibling.

- [ ] **Step 1: Add fixture-backed provider compatibility tests**

Use existing provider HTTP fixture adapters and moved JSON responses. Cover text success/null content, vision content mapping, image success/empty URLs, video queued/success/failure/expiry, authentication, rate limit, server error, timeout, cancellation, and redaction.

```ts
import { readFile } from "node:fs/promises";

import { parseBoundedProviderJson } from "@onepix/provider-adapters";

const fixtureRoot = new URL("../fixtures/compatibility/providers/", import.meta.url);

describe("frozen provider compatibility", () => {
  it.each([
    "dashscope-video-success.json",
    "image-success.json",
    "kling-video-success.json",
    "llm-success.json",
    "openai-image-success.json",
    "seedream-image-success.json",
    "video-success.json",
    "vision-success.json",
  ])("parses bounded reviewed fixture %s", async (name) => {
    const bytes = await readFile(new URL(name, fixtureRoot));
    expect(parseBoundedProviderJson(bytes)).toEqual(JSON.parse(bytes.toString("utf8")));
  });
});
```

The M5C/M5E `provider-compatibility` execution also runs the exact existing adapter tests `dashscope-image.test.ts`, `dashscope-video.test.ts`, `dashscope-vision.test.ts`, `kling-video.test.ts`, `openai-compatible-text.test.ts`, `openai-image.test.ts`, `seedance-video.test.ts`, and `seedream-image.test.ts`; those tests exercise real exported adapters with fake transports and remain the behavior owner for status/error mapping.

- [ ] **Step 2: Run provider compatibility and verify red where mapping is missing**

Run: `pnpm vitest run tests/contract/provider-legacy-compatibility.contract.test.ts`

Expected: FAIL for any provider behavior not currently reachable from a TypeScript adapter; otherwise temporarily corrupt one expected status, confirm failure, restore it, and record that existing production code already satisfies the new contract.

- [ ] **Step 3: Change M5 phase schema tests**

Replace every retired source-specific gate expectation with `provider-compatibility` and remove the retired lint phase. Require the exact command:

```ts
expect(M5E_GATE_PHASES).toContain("provider-compatibility");
expect(M5E_GATE_PHASES.filter((phase) => phase === "provider-compatibility")).toHaveLength(1);
expect(M5E_PHASE_DEADLINE_MS["provider-compatibility"]).toBe(600_000);
```

The phase must run:

```text
vitest run tests/contract/provider-legacy-compatibility.contract.test.ts
```

- [ ] **Step 4: Run M5 evidence tests and verify red**

Run: `pnpm vitest run tests/contract/m5c-evidence.test.ts tests/contract/m5e-gate.test.ts tests/contract/m5e-local-evidence.test.ts`

Expected: FAIL because old phase names and retired environment-runner execution remain.

- [ ] **Step 5: Implement M5C/M5E provider compatibility execution**

Remove `runUv()` and every legacy source implementation root/environment branch. Use `runM5BNodeCli` with Vitest in the new phase. Update deadline maps, phase arrays, evidence schemas, canonical output, and audit validation together. Old evidence with old phase lists must fail validation.

- [ ] **Step 6: Generalize package boundary scanning**

Replace source-project-name regexes with a generic parent-directory runtime-path rule:

```js
const PARENT_RUNTIME_REFERENCE = /(?:^|["'\x60\s])[.][.][\\/][^\\/"'\x60\s]+/u;
```

Keep explicit rejection of `.py`, legacy-source executables, test fixtures, credentials, and signed URLs. Construct legacy names in tests from string parts so the scanner test can enforce that the literal name appears only in README.

- [ ] **Step 7: Run all M5 component suites**

Run: `pnpm vitest run tests/contract/provider-legacy-compatibility.contract.test.ts tests/contract/m5b-package.contract.test.ts tests/contract/m5c-evidence.test.ts tests/contract/m5c-production-boundaries.test.ts tests/contract/m5d-production-boundaries.test.ts tests/contract/m5e-gate.test.ts tests/contract/m5e-local-evidence.test.ts tests/contract/m5e-production-boundaries.test.ts && pnpm test:m5c && pnpm test:m5e`

Expected: PASS with zero external connections and zero paid operations.

- [ ] **Step 8: Commit Task 4**

```bash
git add scripts/run-m5c-tests.runtime.mjs scripts/run-m5e-check.runtime.mjs scripts/run-m5e-tests.runtime.mjs scripts/m5c scripts/m5e scripts/m5b/package-material.mjs tests/contract/provider-legacy-compatibility.contract.test.ts tests/contract/m5b-package.contract.test.ts tests/contract/m5c-evidence.test.ts tests/contract/m5c-production-boundaries.test.ts tests/contract/m5d-production-boundaries.test.ts tests/contract/m5e-gate.test.ts tests/contract/m5e-local-evidence.test.ts tests/contract/m5e-production-boundaries.test.ts
git commit -m "test: replace provider python evidence with frozen contracts"
```

---

### Task 5: Make M6A-M6D characterization consume frozen baselines only

**Files:**
- Modify: `scripts/m6a/asset-characterization.mjs`
- Modify: `scripts/m6a/asset-characterization.d.mts`
- Modify: `scripts/run-m6a-characterization.mjs`
- Modify: `scripts/m6b/digital-human-characterization.mjs`
- Modify: `scripts/m6b/digital-human-characterization.d.mts`
- Modify: `scripts/run-m6b-characterization.mjs`
- Delete: `scripts/m6b/run-digital-human-python.py`
- Modify: `scripts/m6c/image-to-video-characterization.mjs`
- Modify: `scripts/m6c/image-to-video-characterization.d.mts`
- Modify: `scripts/run-m6c-characterization.mjs`
- Delete: `scripts/m6c/run-image-to-video-python.py`
- Modify: `scripts/m6d/action-transfer-characterization.mjs`
- Modify: `scripts/m6d/action-transfer-characterization.d.mts`
- Modify: `scripts/run-m6d-characterization.mjs`
- Delete: `scripts/m6d/run-action-transfer-python.py`
- Modify: `tests/fixtures/m6a/**`
- Modify: `tests/fixtures/m6b/**`
- Modify: `tests/fixtures/m6c/**`
- Modify: `tests/fixtures/m6d/**`
- Modify: `tests/contract/m6a-characterization.test.ts`
- Modify: `tests/contract/m6b-characterization.test.ts`
- Modify: `tests/contract/m6c-characterization.test.ts`
- Modify: `tests/contract/m6d-characterization.test.ts`

**Interfaces:**
- Consumes: immutable M6 input/output/trace/security fixtures and TypeScript scenario runners.
- Produces: `compare*Characterizations(legacy, typescript)` using `legacy` terminology; runner output with `legacyRepeatSha256` and `typescriptRepeatSha256`; no legacy source implementation subprocess.

- [ ] **Step 1: Change M6 contract tests to legacy/TypeScript terminology**

For each M6 test, replace `python` fields with `legacy` and assert the CLI process plan contains only Node and TypeScript runner entries.

```ts
expect(result).toMatchObject({
  legacyRepeatSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
  typescriptRepeatSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
});
expect(JSON.stringify(result)).not.toContain("pythonRepeatSha256");
```

- [ ] **Step 2: Run all M6 characterization tests and verify red**

Run: `pnpm vitest run tests/contract/m6a-characterization.test.ts tests/contract/m6b-characterization.test.ts tests/contract/m6c-characterization.test.ts tests/contract/m6d-characterization.test.ts`

Expected: FAIL because the current runners spawn `.py` programs and expose legacy source implementation-named fields.

- [ ] **Step 3: Convert fixture schemas from `python` to `legacy`**

For every M6 manifest/security-difference JSON, rename only provenance labels; preserve input, output, trace, operation, security divergence, and SHA-256 values. Update schema parsing to exact keys and reject mixed old/new shapes.

- [ ] **Step 4: Implement frozen legacy run loading**

Use `readFrozenEntry()` from Task 2. Each runner:

1. reads the committed legacy input/output/trace record;
2. runs the TypeScript scenario twice in fresh temporary roots;
3. computes canonical repeat hashes;
4. compares behavior and approved security differences;
5. writes ignored evidence only after both TypeScript runs agree.

Delete `spawnPython`, interpreter discovery, sibling roots, `PYTHONPATH`, and `.py` script selection.

- [ ] **Step 5: Delete legacy source implementation scenario programs and update package scans**

Delete the three `scripts/m6*/run-*-python.py` files. Add a test to each M6 production scan requiring no `.py` file and no legacy source implementation executable token in its gate runner source.

- [ ] **Step 6: Run M6 gates**

Run: `pnpm m6a:characterize && pnpm m6b:characterize && pnpm m6c:characterize && pnpm m6d:characterize && pnpm m6a:gate && pnpm m6b:gate && pnpm m6c:gate && pnpm m6d:gate`

Expected: PASS using only Node/TypeScript and committed fixtures.

- [ ] **Step 7: Commit Task 5**

```bash
git add scripts/m6a scripts/m6b scripts/m6c scripts/m6d scripts/run-m6a-characterization.mjs scripts/run-m6b-characterization.mjs scripts/run-m6c-characterization.mjs scripts/run-m6d-characterization.mjs tests/fixtures/m6a tests/fixtures/m6b tests/fixtures/m6c tests/fixtures/m6d tests/contract/m6a-characterization.test.ts tests/contract/m6b-characterization.test.ts tests/contract/m6c-characterization.test.ts tests/contract/m6d-characterization.test.ts
git commit -m "test: freeze specialized pipeline compatibility baselines"
```

---

### Task 6: Decouple workflow import, M8 performance, and protected CI

**Files:**
- Modify: `scripts/import-workflows.mjs`
- Modify: `scripts/import-workflows.d.mts`
- Modify: `tests/contract/workflow-assets.contract.test.ts`
- Create: `tests/fixtures/m8/legacy-performance-baseline.json`
- Modify: `scripts/m8/paired-performance.mjs`
- Modify: `scripts/m8/performance-report.mjs`
- Modify: `tests/integration/m8-paired-performance.test.ts`
- Modify: `tests/contract/m8-performance-protocol.test.ts`
- Modify: `.github/workflows/desktop-build.yml`
- Modify: `tests/contract/m8-workflow.test.ts`
- Modify: `tests/contract/package-config.test.ts`
- Modify: `resources/workflows/source/selfhost/analyse_video.json`
- Regenerate: `resources/workflows/manifest.json`
- Regenerate: `resources/workflows/compiled/**`

**Interfaces:**
- Consumes: explicit import source path, repository-owned workflow inventory, frozen legacy performance distribution, current TypeScript samples.
- Produces: `writeReviewedSources({ frozen, sourceRoot, upstreamRoot, workflowsRoot })`; current-vs-frozen performance report; protected CI with no extra checkout or symlink.

- [ ] **Step 1: Write workflow import tests that require an explicit upstream root**

```ts
await expect(writeReviewedSources({
  frozen,
  sourceRoot,
  upstreamRoot: undefined,
  workflowsRoot,
})).rejects.toThrow(/explicit upstream root/iu);
expect(await verifyCommittedImport({ inventoryPath, sourceRoot, workflowsRoot }))
  .toHaveLength(frozen.length);
```

Change CLI usage to:

```text
node scripts/import-workflows.mjs --check
node scripts/import-workflows.mjs --write --accept-reviewed-output --source /absolute/reviewed/workflows
```

- [ ] **Step 2: Run workflow tests and verify red**

Run: `pnpm vitest run tests/contract/workflow-assets.contract.test.ts`

Expected: FAIL because write mode still computes a named sibling path.

- [ ] **Step 3: Implement explicit-source workflow import**

Delete `siblingWorkflowsRoot()`. Parse and verify `--source`, require an absolute existing directory, reject repository output paths and symlinks, and pass the verified root into `writeReviewedSources`. Check mode remains fully repository-owned.

- [ ] **Step 4: Capture and validate the one-time performance baseline**

Before deleting the remaining legacy source characterization tree, run the existing paired protocol once on the current supported host with the legacy source implementation read-only. Normalize the measured report into `tests/fixtures/m8/legacy-performance-baseline.json` with this exact type:

```ts
type LegacyPerformanceBaseline = Readonly<{
  schema_version: 1;
  source_commit: "848b054e4fae40dabc62ec58e960b573e83793ac";
  subjects: readonly [
    Readonly<{ id: "offline_pipeline"; median_ms: number; p95_ms: number; output_sha256: string }>,
    Readonly<{ id: "ffmpeg_path"; median_ms: number; p95_ms: number; output_sha256: string }>,
  ];
}>;
```

The capture step writes measured positive `median_ms`/`p95_ms` values and actual lowercase 64-hex output hashes. The fixture validator rejects nonpositive measurements, extra keys, reordered/missing subjects, or a changed source commit.

- [ ] **Step 5: Change M8 tests from live pairing to frozen-baseline comparison**

Require the runner to sample only TypeScript, compare output hashes, and enforce the existing allowed regression budgets against frozen medians/p95 values. Rename the report identity to `legacy_baseline` and sample order from paired alternating implementations to deterministic TypeScript warmup/measured runs.

```ts
expect(report.identities.legacy_baseline).toMatchObject({
  schema_version: 1,
  source_commit: "848b054e4fae40dabc62ec58e960b573e83793ac",
});
expect(calls.every(({ implementation }) => implementation === "typescript")).toBe(true);
```

- [ ] **Step 6: Run M8 performance tests and verify red**

Run: `pnpm vitest run tests/integration/m8-paired-performance.test.ts tests/contract/m8-performance-protocol.test.ts`

Expected: FAIL because the current implementation prepares a legacy source snapshot and starts a legacy source worker.

- [ ] **Step 7: Implement self-contained M8 performance**

Delete legacy source snapshot preparation, runtime resolution, worker source, legacy environment variables, and live paired sampling. Load the frozen baseline through `readFrozenEntry()`, run current TypeScript samples, and preserve candidate binding, host identity, FFmpeg identity, network denial, zero-paid-operation checks, report atomicity, and trusted-deferred semantics.

- [ ] **Step 8: Add CI workflow policy tests before editing YAML**

Require:

- exactly one checkout of the onePix repository per job;
- no checkout `repository` field in `local-audit`;
- no symbolic-link command;
- no legacy environment variable;
- unique YAML mapping keys;
- exactly one `run` property in each step;
- unchanged protected dispatch inputs, three target matrix entries, signing environment, attestations, paid smoke approval, aggregate audit, and publish dependency.

- [ ] **Step 9: Run workflow policy tests and verify red**

Run: `pnpm vitest run tests/contract/m8-workflow.test.ts tests/contract/package-config.test.ts`

Expected: FAIL on the legacy checkout/link/environment and the duplicated `run` key in the FFmpeg provisioning step.

- [ ] **Step 10: Fix the protected workflow and resource identity**

Remove the legacy checkout, environment variable, and link step. Remove the duplicated `run` key. Keep `fetch-depth: 0` for candidate/tag verification. Replace old brand text inside `resources/workflows/source/selfhost/analyse_video.json` with onePix product copy, then run:

```bash
pnpm workflow:compile:write
pnpm workflow:compile:check
```

Update the repository-owned inventory hash through the reviewed workflow write command only if the source inventory contract requires it.

- [ ] **Step 11: Run workflow and M8 suites**

Run: `pnpm vitest run tests/contract/workflow-assets.contract.test.ts tests/integration/m8-paired-performance.test.ts tests/contract/m8-performance-protocol.test.ts tests/contract/m8-workflow.test.ts tests/contract/package-config.test.ts && pnpm workflow:import:check && pnpm workflow:compile:check && pnpm m8:workflow:check`

Expected: PASS with no checkout/link of a second repository.

- [ ] **Step 12: Commit Task 6**

```bash
git add scripts/import-workflows.mjs scripts/import-workflows.d.mts scripts/m8 tests/fixtures/m8 tests/contract/workflow-assets.contract.test.ts tests/integration/m8-paired-performance.test.ts tests/contract/m8-performance-protocol.test.ts .github/workflows/desktop-build.yml tests/contract/m8-workflow.test.ts tests/contract/package-config.test.ts resources/workflows
git commit -m "ci: remove legacy repository from release verification"
```

---

### Task 7: Delete legacy source implementation characterization, scrub direct references, and clean process artifacts

**Files:**
- Delete: `<removed-legacy-source>/**`
- Delete: `.superpowers/sdd/**`
- Modify: `README.md`
- Modify: `AGENTS.md`
- Modify: `.gitignore`
- Modify: all tracked files returned by `pnpm migration:scan`
- Modify: `docs/development/characterization.md`
- Modify: `docs/architecture/migration-context.md`
- Modify: retained `docs/superpowers/specs/**` and `docs/superpowers/plans/**` containing obsolete operational paths
- Modify: migration completion audits containing obsolete direct source names

**Interfaces:**
- Consumes: Task 1 scanner, Task 2 coverage map, completed Task 3-6 gates, `git cherry`/ancestor evidence.
- Produces: enforced `pnpm migration:scan -- --enforce`; README-only historical name; no tracked legacy source implementation or SDD artifacts.

- [ ] **Step 1: Enable the current-tree enforcement contract**

Add to `tests/contract/migration-self-contained.test.ts`:

```ts
it("keeps the tracked repository self contained", async () => {
  const files = await loadTrackedFiles(repositoryRoot);
  expect(scanTrackedFiles(files)).toEqual([]);
});
```

Run: `pnpm vitest run tests/contract/migration-self-contained.test.ts`

Expected: FAIL and list every remaining tracked violation.

- [ ] **Step 2: Verify no unique work exists before cleanup**

Run for every local migration branch:

```bash
git cherry main codex/m5a-evidence-gate-redesign
git cherry main codex/m5b-workflow-providers
git cherry main codex/m5c-task6
git cherry main codex/m5c-task7
git cherry main codex/m5c-task8
git cherry main codex/m5c-task9
git cherry main codex/m5c-task10
git cherry main codex/m5c-task11
git cherry main codex/m5c-task12
git cherry main codex/m5c-task13
git cherry main codex/m5c-task14
git cherry main codex/m5c-task15
git cherry main codex/m5c-task16
git cherry main codex/m5c-task17
git cherry main codex/m5c-task18
```

Expected: no `+` lines. `-` lines are patch-equivalent and safe to remove. Record output in the final audit, not a process directory.

- [ ] **Step 3: Delete legacy source implementation and committed SDD artifacts**

Delete `<removed-legacy-source>/**` only after the coverage-map test passes and all Task 3-6 focused gates pass. Delete the nine tracked `.superpowers/sdd/**` files and ignored residue belonging to earlier plans. Preserve only this plan's ignored SDD ledger/review workspace until the final whole-branch review; the subagent-driven finish step deletes it afterward.

Update `tests/contract/migration-characterization-coverage.test.ts` so every `legacy_artifact` in the frozen coverage map must now be absent while every replacement test and fixture must still exist.

- [ ] **Step 4: Scrub direct source names and obsolete commands**

Keep one historical source statement in README. Change README status to migration complete only after final gates pass; until then use “completion audit in progress.”

Rewrite retained documents to describe “the legacy source implementation” and current onePix commands. Remove absolute user paths, sibling checkout commands, retired environment/test/lint commands, and legacy reference-root environment instructions. Update `AGENTS.md` to preserve the read-only boundary in neutral wording. Remove runtime-specific ignore entries that no longer serve repository-owned files.

Construct forbidden test fixture strings from parts so policy tests still prove rejection without storing the direct source name outside README.

- [ ] **Step 5: Enforce scanner and search invariants**

Run:

```bash
pnpm migration:scan -- --enforce
legacy_project_name=$(printf '%s-%s' Pixelle Video)
git grep -l -e "$legacy_project_name" -- ':!README.md'
git ls-files '*.py'
git ls-files '.superpowers/sdd/**'
```

Expected: scanner PASS and all three Git queries produce no paths.

- [ ] **Step 6: Remove worktrees and local process directories**

After clean status and branch-equivalence evidence:

```bash
git worktree remove .worktrees/m5a-evidence-gate-redesign
git worktree remove .worktrees/m5b-workflow-providers
git worktree prune
```

Delete the now-unregistered old worktree directories, `.cache/`, ignored SDD workspaces from earlier plans, coverage, Playwright reports, test-results, release output, and language caches. Preserve the active `migration-completion-decoupling` worktree and this plan's SDD workspace through final review. Delete only local migration branches that have no `+` result; keep all remote branches. After final review and branch integration, remove the active worktree, delete the empty `.worktrees/` container, and delete this plan's SDD workspace.

- [ ] **Step 7: Verify the legacy repository remained untouched**

Run read-only in the legacy checkout:

```bash
git status --short --branch
git rev-parse HEAD
git diff --stat
```

Expected: same branch, commit, and working-tree state recorded before Task 1.

- [ ] **Step 8: Run boundary and package policy tests**

Run: `pnpm vitest run tests/contract/migration-self-contained.test.ts tests/contract/migration-characterization-coverage.test.ts tests/contract/m5b-package.contract.test.ts tests/contract/m5c-production-boundaries.test.ts tests/contract/m5d-production-boundaries.test.ts tests/contract/m5e-production-boundaries.test.ts tests/contract/m8-production-scan.test.ts tests/contract/m9-production-scan.test.ts`

Expected: PASS with no legacy-source material, sibling path, process artifact, credential, or test-only production grant.

- [ ] **Step 9: Commit Task 7**

```bash
git add -A
git commit -m "chore: complete self contained migration cleanup"
```

---

### Task 8: Run full functional verification and publish the completion audit

**Files:**
- Create: `docs/migration/final-completion-audit.md`
- Modify: `docs/migration/completion-inventory.json`
- Modify: `README.md`

**Interfaces:**
- Consumes: fresh command results, built desktop artifacts, package scan, E2E results, source-repository before/after identity.
- Produces: requirement-by-requirement completion audit with `PASS` / `FAIL` / `NOT_AVAILABLE`; final README status.

- [ ] **Step 1: Start from a clean committed candidate**

Run:

```bash
git status --short --branch
pnpm install --frozen-lockfile
pnpm electron:install
pnpm ffmpeg:provision -- --target darwin-x64
pnpm ffmpeg:verify -- --target darwin-x64
```

Expected: clean candidate before generated ignored assets; dependency and audited media runtime provisioning PASS.

- [ ] **Step 2: Run static and TypeScript verification**

Run:

```bash
pnpm migration:inventory
pnpm migration:scan -- --enforce
pnpm typecheck
pnpm test
pnpm test:renderer-layout
```

Expected: all commands PASS; record exact test counts and durations from command output.

- [ ] **Step 3: Run milestone gates and coverage/repeat checks**

Run:

```bash
pnpm test:m2
pnpm test:m2:coverage
pnpm test:m3
pnpm test:m4
pnpm test:m4:coverage
pnpm test:m4:repeat
pnpm test:m5a
pnpm test:m5a:coverage
pnpm test:m5a:repeat
pnpm test:m5b
pnpm test:m5b:coverage
pnpm test:m5b:repeat
pnpm test:m5c
pnpm test:m5c:coverage
pnpm test:m5c:repeat
pnpm test:m5d
pnpm test:m5d:coverage
pnpm test:m5d:repeat
pnpm test:m5e
pnpm test:m5e:coverage
pnpm test:m5e:repeat
pnpm m6a:gate
pnpm m6b:gate
pnpm m6c:gate
pnpm m6d:gate
pnpm m7:gate
pnpm m8:scan
pnpm m9:gate
```

Expected: every locally applicable command PASS. A gate requiring clean-commit evidence is run after committing any evidence-schema change and before editing the audit document.

- [ ] **Step 4: Build and run representative Electron E2E**

Run:

```bash
pnpm build
pnpm playwright test \
  tests/e2e/quick-create.electron.spec.ts \
  tests/e2e/asset-create.electron.spec.ts \
  tests/e2e/digital-human.electron.spec.ts \
  tests/e2e/image-to-video.electron.spec.ts \
  tests/e2e/action-transfer.electron.spec.ts \
  tests/e2e/history-workbench.electron.spec.ts \
  tests/e2e/batch-create.electron.spec.ts \
  tests/e2e/localization-template.electron.spec.ts \
  tests/e2e/update-settings.electron.spec.ts \
  tests/e2e/agent-planning.electron.spec.ts
```

Expected: all listed workflows PASS offline without external provider calls.

- [ ] **Step 5: Package and verify the current native target**

Run:

```bash
pnpm package:current
node scripts/verify-package.mjs release
node scripts/verify-package.mjs --smoke release
pnpm m8:workflow:check
```

Expected: package and native smoke PASS; production package contains no legacy source implementation, compatibility fixtures, sibling paths, secrets, or test grants; workflow policy still specifies darwin-x64, darwin-arm64, and win32-x64.

- [ ] **Step 6: Write the final evidence audit**

`docs/migration/final-completion-audit.md` includes:

- source task ID and audited commit range;
- all M0-M9 capabilities from the inventory;
- exact fresh command, timestamp, result, and evidence path;
- the duplicate workflow-key defect and its regression test;
- every removed external dependency and replacement test;
- branch/worktree patch-equivalence results;
- process-artifact cleanup results;
- legacy repository before/after commit and status;
- package contents verification;
- native-host limitations;
- `NOT_AVAILABLE` for protected signing, notarization, other-host execution, or trusted attestations not freshly run.

Do not claim trusted cross-platform completion from local policy tests.

- [ ] **Step 7: Update inventory and README status**

Add an `evidence` object to every inventory milestone with the fresh local status and audit anchor. Change README status from “audit in progress” to “migration complete and self-contained” only if every locally applicable requirement is PASS and no direct reference scan violation remains. Keep the single historical source statement.

- [ ] **Step 8: Verify documentation and final tree**

Run:

```bash
pnpm migration:inventory
pnpm migration:scan -- --enforce
git diff --check
git status --short --branch
```

Expected: inventory and scanner PASS; no whitespace errors; only Task 8 documentation changes are present.

- [ ] **Step 9: Commit the completion audit**

```bash
git add README.md docs/migration/completion-inventory.json docs/migration/final-completion-audit.md
git commit -m "docs: record verified migration completion"
```

- [ ] **Step 10: Re-run the final immutable checks after commit**

Run:

```bash
pnpm migration:scan -- --enforce
pnpm typecheck
pnpm vitest run tests/contract/migration-self-contained.test.ts tests/contract/migration-completion-inventory.test.ts tests/contract/m8-workflow.test.ts tests/contract/m9-production-scan.test.ts
git status --short --branch
```

Expected: PASS on the committed candidate and a clean tracked working tree.
