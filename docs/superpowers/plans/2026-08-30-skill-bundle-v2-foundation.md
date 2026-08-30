# Skill Bundle V2 Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add deterministic, versioned Skill Bundle V2 contracts, compilation, storage, registry resolution, and packaging while preserving every V1 Skill.

**Architecture:** `@onepix/skills` owns pure source and compiled bundle contracts plus validation; Node-facing scripts read bundle directories and inject SHA-256. Library Management persists immutable compiled bundles and projects V1 manifests into the same runtime view. Runtime and packaging consume compiled JSON inventories, never editable directories directly.

**Tech Stack:** TypeScript, Zod 4.4.3, YAML 2.9.0, pnpm workspaces, Vitest, Node.js ESM compiler scripts.

**Spec:** `docs/superpowers/specs/2026-08-30-planning-agent-skill-bundle-research-design.md`

## Global Constraints

- Product-facing copy uses `onePix` and `一素` only.
- V1 Skill identity and behavior remain unchanged for at least one compatibility interval.
- JSON remains the authority for permissions, schemas, versions, digests, approvals, and task artifacts.
- Bundles reject absolute paths, traversal, links, devices, duplicate normalized paths, undeclared files, secret-bearing content, and size/count overflow.
- Renderer receives no Node.js, filesystem path, credential, compiler, or arbitrary IPC authority.
- No code change may modify the read-only legacy implementation or frozen compatibility artifacts.

---

## File Structure

- Create `packages/skills/src/bundle.ts`: V2 source/compiled contracts and strict schemas.
- Create `packages/skills/src/frontmatter.ts`: bounded `SKILL.md` frontmatter parser.
- Create `packages/skills/src/compiler.ts`: pure inventory validation and digest-driven compilation.
- Create `packages/skills/src/compatibility.ts`: V1-to-V2 source projection used by the compiler.
- Modify `packages/skills/src/registry.ts`: resolve a unified immutable runtime Skill.
- Modify `packages/skills/src/dynamic-catalog.ts`: expose unified resolution.
- Modify `packages/skills/src/index.ts`: narrow V2 exports.
- Create `packages/skills/test/bundle.test.ts` and `packages/skills/test/compiler.test.ts`.
- Modify `packages/library-management/src/records.ts`: store V1 manifest or V2 compiled bundle.
- Modify `packages/library-management/src/service.ts` and ports only where bundle validation/materialization needs the compiled shape.
- Modify `packages/library-management/test/records.test.ts` and `service.test.ts`.
- Modify `scripts/compile-agent-skills.mjs` and `.d.mts`: compile V1 files and V2 directories into one reviewed inventory.
- Create `resources/skills-v2/.gitkeep`: stable source root until built-in bundles land in later plans.
- Modify `electron-builder.yml`, package verification, and Agent Skill production scans to admit only compiled reviewed V2 output.

### Task 1: Define bounded Skill Bundle V2 contracts

**Files:**
- Create: `packages/skills/src/bundle.ts`
- Create: `packages/skills/src/frontmatter.ts`
- Modify: `packages/skills/src/index.ts`
- Modify: `packages/skills/package.json`
- Test: `packages/skills/test/bundle.test.ts`

**Interfaces:**
- Consumes: existing `toolReferenceSchema`, `portableJsonSchemaSchema`, and secret-bearing value checks.
- Produces: `SkillBundleSourceV2`, `CompiledSkillBundleV2`, `skillBundleSourceV2Schema`, `compiledSkillBundleV2Schema`, and `parseSkillMarkdownV1(markdown)`.

- [ ] **Step 1: Write failing schema and frontmatter tests**

```ts
import { describe, expect, it } from "vitest";
import {
  parseSkillMarkdownV1,
  skillBundleSourceV2Schema,
} from "../src/index.js";

describe("Skill Bundle V2 ingress", () => {
  it("accepts one strict text bundle and freezes it", () => {
    const source = skillBundleSourceV2Schema.parse({
      files: [{ content: "# Research\n", encoding: "utf8", media_type: "text/markdown", path: "SKILL.md" }],
      manifest: {
        capabilities: ["research.web"],
        dependencies: { commands: [{ id: "web.search", version: "1.0.0" }], skills: [] },
        description: "Research public sources.",
        execution: { completion_artifact_kinds: ["research-dossier"], max_retries: 1, max_turns: 8, worker_role: "web-research-worker" },
        id: "web-research",
        permissions: { browser: false, credential_slots: [], network_hosts: [], scripts: false, workspace_prefixes: ["research/"] },
        schema_version: 2,
        version: "1.0.0",
      },
      schema_version: 2,
    });
    expect(Object.isFrozen(source)).toBe(true);
  });

  it.each(["../SKILL.md", "/tmp/SKILL.md", "references\\a.md"])("rejects unsafe path %s", (path) => {
    expect(() => skillBundleSourceV2Schema.parse({
      files: [{ content: "x", encoding: "utf8", media_type: "text/plain", path }],
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
  });

  it("parses only name and description frontmatter", () => {
    expect(parseSkillMarkdownV1("---\nname: research\ndescription: Find sources.\n---\n# Steps\n")).toEqual({
      body: "# Steps\n",
      description: "Find sources.",
      name: "research",
    });
  });
});
```

- [ ] **Step 2: Run the focused test and confirm it fails on missing exports**

Run: `pnpm vitest run packages/skills/test/bundle.test.ts`

Expected: FAIL because `bundle.ts`, `frontmatter.ts`, and their exports do not exist.

- [ ] **Step 3: Implement the strict source and compiled schemas**

```ts
export interface SkillBundleFileV2 {
  readonly content: string;
  readonly encoding: "base64" | "utf8";
  readonly media_type: string;
  readonly path: string;
}

export interface SkillBundleManifestV2 {
  readonly capabilities: readonly string[];
  readonly dependencies: {
    readonly commands: readonly SkillToolReference[];
    readonly skills: readonly SkillToolReference[];
  };
  readonly description: string;
  readonly execution: SkillExecutionPolicyV1;
  readonly id: string;
  readonly permissions: {
    readonly browser: boolean;
    readonly credential_slots: readonly string[];
    readonly network_hosts: readonly string[];
    readonly scripts: boolean;
    readonly workspace_prefixes: readonly string[];
  };
  readonly schema_version: 2;
  readonly version: ContractVersion;
}

export interface CompiledSkillBundleV2 {
  readonly bundle_digest: string;
  readonly files: readonly (SkillBundleFileV2 & { readonly digest: string; readonly size_bytes: number })[];
  readonly manifest: SkillBundleManifestV2;
  readonly schema_version: 2;
}
```

Use `yaml.parseDocument` with `maxAliasCount: 0`; reject directives, aliases, tags, duplicate keys, non-string values, and frontmatter keys other than `name` and `description`. Add `yaml: "2.9.0"` to `@onepix/skills` dependencies.

- [ ] **Step 4: Run the focused tests and typecheck the package surface**

Run: `pnpm vitest run packages/skills/test/bundle.test.ts packages/skills/test/skill-registry.test.ts`

Expected: PASS.

Run: `pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit the contract increment**

```bash
git add packages/skills package.json pnpm-lock.yaml
git commit -m "feat: define Skill Bundle V2 contracts"
```

### Task 2: Compile deterministic immutable bundles

**Files:**
- Create: `packages/skills/src/compiler.ts`
- Modify: `packages/skills/src/index.ts`
- Test: `packages/skills/test/compiler.test.ts`

**Interfaces:**
- Consumes: `SkillBundleSourceV2`, `parseSkillMarkdownV1`, and injected `SkillBundleDigestPort`.
- Produces: `compileSkillBundleV2(source, digests): Promise<CompiledSkillBundleV2>`.

- [ ] **Step 1: Write failing compiler tests**

```ts
const digests = { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };

it("sorts files and binds every byte into one bundle digest", async () => {
  const compiled = await compileSkillBundleV2(sourceWithFiles([
    textFile("references/z.md", "z"),
    textFile("SKILL.md", skillMarkdown("web-research")),
    textFile("references/a.md", "a"),
  ]), digests);
  expect(compiled.files.map((file) => file.path)).toEqual([
    "SKILL.md",
    "references/a.md",
    "references/z.md",
  ]);
  expect(compiled.bundle_digest).toMatch(/^[a-f0-9]{64}$/u);
  expect(Object.isFrozen(compiled.files)).toBe(true);
});

it("rejects duplicate normalized paths and undeclared script authority", async () => {
  await expect(compileSkillBundleV2(sourceWithFiles([
    textFile("SKILL.md", skillMarkdown("web-research")),
    textFile("scripts/run.mjs", "export default () => ({ ok: true });"),
  ]), digests)).rejects.toThrow("script");
});
```

- [ ] **Step 2: Run the compiler tests and verify the missing implementation failure**

Run: `pnpm vitest run packages/skills/test/compiler.test.ts`

Expected: FAIL because `compileSkillBundleV2` is not exported.

- [ ] **Step 3: Implement canonical compilation**

```ts
export interface SkillBundleDigestPort {
  digest(bytes: Uint8Array): Promise<string>;
}

export async function compileSkillBundleV2(
  rawSource: unknown,
  digests: SkillBundleDigestPort,
): Promise<CompiledSkillBundleV2> {
  const source = skillBundleSourceV2Schema.parse(rawSource);
  const files = await Promise.all([...source.files]
    .sort((left, right) => left.path.localeCompare(right.path))
    .map(async (file) => {
      const bytes = decodeBundleFile(file);
      return Object.freeze({ ...file, digest: await digests.digest(bytes), size_bytes: bytes.byteLength });
    }));
  validateSkillMarkdownIdentity(source.manifest, files);
  validateBundleInventory(source.manifest, files);
  const canonical = canonicalSkillBundleBytes(source.manifest, files);
  return compiledSkillBundleV2Schema.parse({
    bundle_digest: await digests.digest(canonical),
    files,
    manifest: source.manifest,
    schema_version: 2,
  });
}
```

Set exact limits in the module: 256 files, 4 MiB total decoded bytes, 256 KiB per text file, 1 MiB per asset, 64 KiB `SKILL.md`, and 32 path segments.

- [ ] **Step 4: Run compiler, schema, and V1 regression tests**

Run: `pnpm vitest run packages/skills/test/bundle.test.ts packages/skills/test/compiler.test.ts packages/skills/test/skill-registry.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit deterministic compilation**

```bash
git add packages/skills/src packages/skills/test
git commit -m "feat: compile immutable Skill bundles"
```

### Task 3: Resolve V1 and V2 Skills through one registry view

**Files:**
- Create: `packages/skills/src/compatibility.ts`
- Modify: `packages/skills/src/registry.ts`
- Modify: `packages/skills/src/dynamic-catalog.ts`
- Modify: `packages/skills/src/index.ts`
- Test: `packages/skills/test/skill-registry.test.ts`
- Test: `packages/skills/test/dynamic-catalog.test.ts`

**Interfaces:**
- Consumes: `SkillManifestV1` and `CompiledSkillBundleV2`.
- Produces: `ResolvedSkillV2`, `projectSkillManifestV1(manifest)` returning a V2 source bundle, and registry `resolveRuntime()` returning a compiled runtime Skill.

- [ ] **Step 1: Add failing mixed-registry tests**

```ts
it("resolves compiled V1 projections and native V2 entries as immutable runtime Skills", () => {
  const registry = new SkillRegistry(tools, [v1Manifest], commands, [compiledV1, compiledV2]);
  expect(registry.resolveRuntime({ id: "script-to-video", version: "1.0.0" })?.source).toBe("v1-projected");
  expect(registry.resolveRuntime({ id: "web-research", version: "1.0.0" })?.source).toBe("v2-bundle");
  expect(registry.keys()).toEqual(["script-to-video@1.0.0", "web-research@1.0.0"]);
});
```

- [ ] **Step 2: Run focused registry tests and confirm the constructor mismatch**

Run: `pnpm vitest run packages/skills/test/skill-registry.test.ts packages/skills/test/dynamic-catalog.test.ts`

Expected: FAIL because the registry accepts only V1 manifests.

- [ ] **Step 3: Implement the unified view without changing V1 semantics**

```ts
export interface ResolvedSkillV2 {
  readonly bundle_digest: string;
  readonly files: CompiledSkillBundleV2["files"];
  readonly manifest: SkillBundleManifestV2;
  readonly source: "v1-projected" | "v2-bundle";
}

export function projectSkillManifestV1(manifest: SkillManifestV1): SkillBundleSourceV2 {
  const instructions = `---\nname: ${manifest.id}\ndescription: ${manifest.instructions.slice(0, 256)}\n---\n${manifest.instructions}\n`;
  return skillBundleSourceV2Schema.parse(buildDeterministicV1Projection(manifest, instructions));
}
```

The Node compiler passes the projected source through `compileSkillBundleV2`, so its SHA-256 digest is produced by the same injected digest port as native V2 bundles. Keep the public V1 `resolve()` method for current callers; add `resolveRuntime()` for compiled V2 consumers and migrate callers in later tasks.

- [ ] **Step 4: Run the complete Skills package regression set**

Run: `pnpm vitest run packages/skills/test`

Expected: PASS.

- [ ] **Step 5: Commit unified resolution**

```bash
git add packages/skills
git commit -m "feat: resolve V1 and V2 Skills together"
```

### Task 4: Persist and validate V2 bundles in Library Management

**Files:**
- Modify: `packages/library-management/src/records.ts`
- Modify: `packages/library-management/src/ports.ts`
- Modify: `packages/library-management/src/service.ts`
- Test: `packages/library-management/test/records.test.ts`
- Test: `packages/library-management/test/service.test.ts`
- Modify: `packages/persistence/src/library-record-store.ts`
- Test: `packages/persistence/test/library-record-store.test.ts`

**Interfaces:**
- Consumes: `CompiledSkillBundleV2` and current V1 `SkillManifestV1`.
- Produces: a discriminated `ManagedSkillRecordV2` whose `definition` is either `{ kind: "manifest-v1"; manifest }` or `{ bundle; kind: "bundle-v2" }`.

- [ ] **Step 1: Write failing storage and immutability tests**

```ts
it("stores a V2 Skill definition without losing bundle bytes", () => {
  const record = managedSkillRecordSchema.parse({
    ...managedFields("skill.web-research"),
    definition: { bundle: compiledWebResearchBundle(), kind: "bundle-v2" },
    kind: "skill",
    status: "draft",
  });
  expect(record.definition.kind).toBe("bundle-v2");
  expect(record.definition.bundle.bundle_digest).toMatch(/^[a-f0-9]{64}$/u);
});
```

- [ ] **Step 2: Run Library and persistence tests and verify schema rejection**

Run: `pnpm vitest run packages/library-management/test/records.test.ts packages/library-management/test/service.test.ts packages/persistence/test/library-record-store.test.ts`

Expected: FAIL because `definition` is not accepted.

- [ ] **Step 3: Add the versioned record definition and compatibility parse**

```ts
const skillDefinitionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manifest-v1"), manifest: skillManifestSchema }).strict(),
  z.object({ bundle: compiledSkillBundleV2Schema, kind: z.literal("bundle-v2") }).strict(),
]);

export const managedSkillRecordSchema = z.object({
  ...managedFields,
  definition: skillDefinitionSchema,
  kind: z.literal("skill"),
  packaged_ref: z.object({ id: z.string(), version: contractVersionSchema }).strict().optional(),
  status: z.enum(["active", "disabled", "draft", "invalid"]),
}).strict();
```

At ingress, project stored legacy `{ manifest }` records to `definition.kind === "manifest-v1"`; continue writing current records in the new shape. Bind approvals and audit digests to the complete compiled bundle.

- [ ] **Step 4: Run Library, persistence, and desktop Library service regressions**

Run: `pnpm vitest run packages/library-management/test packages/persistence/test/library-record-store.test.ts apps/desktop/test/utility/library-service.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit V2 Library persistence**

```bash
git add packages/library-management packages/persistence apps/desktop/test/utility/library-service.test.ts
git commit -m "feat: persist versioned Skill bundles"
```

### Task 5: Compile and package an exact reviewed Skill inventory

**Files:**
- Modify: `scripts/compile-agent-skills.mjs`
- Modify: `scripts/compile-agent-skills.d.mts`
- Modify: `scripts/test/compile-agent-skills.test.mjs`
- Create: `resources/skills-v2/.gitkeep`
- Modify: `electron-builder.yml`
- Modify: `scripts/verify-package.runtime.mjs`
- Modify: `scripts/quality/agent-creation/production-scan.mjs`

**Interfaces:**
- Consumes: flat V1 manifests and V2 source directories.
- Produces: deterministic `resources/compiled-skills/index.v2.json` plus content-addressed bundle JSON files.

- [ ] **Step 1: Write failing compiler and packaged-inventory tests**

```js
test("compiles V1 and V2 sources into one exact inventory", async () => {
  const result = await runCompiler(fixtureRepository());
  assert.deepEqual(result.index.entries.map(({ id, source }) => [id, source]), [
    ["script-to-video", "manifest-v1"],
    ["web-research", "bundle-v2"],
  ]);
  assert.match(result.index.inventory_digest, /^[a-f0-9]{64}$/u);
});
```

- [ ] **Step 2: Run the compiler check and confirm V2 directories are rejected**

Run: `node --test scripts/test/compile-agent-skills.test.mjs`

Expected: FAIL because the current compiler accepts an exact flat V1 file list only.

- [ ] **Step 3: Implement source discovery and reviewed compiled output**

```js
const sourceKinds = Object.freeze({
  manifestV1: "resources/skills",
  bundleV2: "resources/skills-v2",
});

export async function compileReviewedSkills(options) {
  const v1 = await compileV1Manifests(options.repositoryRoot);
  const v2 = await compileV2Directories(options.repositoryRoot);
  return writeCompiledInventory([...v1, ...v2], options);
}
```

The write mode remains gated by `--write --accept-reviewed-output`; check mode compares every path, byte, digest, and unexpected entry. Package only `resources/compiled-skills`, never editable source bundles.

- [ ] **Step 4: Run targeted compiler, package-policy, and Skill tests**

Run: `node --test scripts/test/compile-agent-skills.test.mjs`

Expected: PASS.

Run: `pnpm agent-skills:check`

Expected: PASS.

Run: `pnpm vitest run packages/skills/test packages/library-management/test`

Expected: PASS.

- [ ] **Step 5: Commit the packaging foundation**

```bash
git add scripts resources/skills-v2 electron-builder.yml
git commit -m "build: package compiled Skill bundles"
```

## Plan Completion Check

- [ ] Run `pnpm typecheck` and confirm PASS.
- [ ] Run `pnpm agent-skills:check` and confirm PASS.
- [ ] Run `pnpm vitest run packages/skills/test packages/library-management/test packages/persistence/test/library-record-store.test.ts` and confirm PASS.
- [ ] Confirm `git diff --check` is empty.
- [ ] Do not run `pnpm verify:task` yet; the repository requires it once after the final code change across the complete feature.
