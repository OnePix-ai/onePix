import { createHash } from "node:crypto";
import { mkdir, lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { expect, test as originalTest } from "vitest";
import * as resourceNode from "@onepix/resources/node";
import { FileLibraryRecordRepository, FsRenderStyleRepository } from "@onepix/persistence";
import { canonicalAgentJson, recordFileName } from "../../packages/persistence/src/agent-record-file.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../support/configuration-cleanup-native-evidence.js";

function test(name: string, body: (root: string) => Promise<void>) {
  originalTest(name, async () => {
    const evidence = await installCleanupNativeEvidence("source-only-resource-recovery");
    await runCleanupOwnerOperation(evidence, () => body(evidence.path), { deadline_ms: 30_000 });
  }, 90_000);
}
const at = "2026-08-20T00:00:00.000Z";
const bundle = { digest: "a".repeat(64), id: "onepix.1080x1920.editorial", version: "1.0.0" };

test("retired writers and managed discovery are absent from the current public source facets", async root => {
  expect(Object.hasOwn(resourceNode, "CompositeTemplateCatalog")).toBe(false);
  expect(Object.hasOwn(resourceNode, "ManagedRenderStyleBundleCompiler")).toBe(false);
  const library = new FileLibraryRecordRepository(root);
  const styles = new FsRenderStyleRepository(root);
  for (const method of ["commit", "delete"]) expect(method in library).toBe(false);
  for (const method of ["create", "update", "remove"]) expect(method in styles).toBe(false);
  for (const path of ["apps/desktop/src/main/index.ts", "apps/desktop/src/utility/index.ts"]) {
    const source = await readFile(resolve(path), "utf8");
    expect(source).not.toContain("CompositeTemplateCatalog");
    expect(source).toContain("new ImmutableTemplateCatalog(resourcesRoot)");
  }
});

test("missing recovery roots remain absent after source list and get", async root => {
  const missing = join(root, "missing-library-root");
  const library = new FileLibraryRecordRepository(missing);
  expect(await library.list()).toEqual([]);
  expect(await library.get("memory.preference")).toBeUndefined();
  expect(await lstat(missing).catch(() => null)).toBeNull();
  const missingStyles = join(root, "missing-style-root");
  const styles = new FsRenderStyleRepository(missingStyles);
  expect(await styles.list()).toEqual([]);
  expect(await styles.get(`render_style_${"b".repeat(26)}`)).toBeUndefined();
  expect(await lstat(missingStyles).catch(() => null)).toBeNull();
});

test("invalid original library and style bytes are refused without quarantine or rewrite", async root => {
  const directory = join(root, "managed-libraries");
  await mkdir(directory);
  const name = recordFileName("memory.preference");
  const bytes = Buffer.from('{"schema_version":1,"digest":"bad","record":{}}\n');
  await writeFile(join(directory, name), bytes);
  const library = new FileLibraryRecordRepository(root);
  await expect(library.get("memory.preference")).rejects.toThrow();
  await expect(library.list()).rejects.toThrow();
  expect(await readFile(join(directory, name))).toEqual(bytes);
  expect(await readdir(directory)).toEqual([name]);
  const styleRoot = join(root, "old-styles");
  await mkdir(styleRoot);
  const invalidStyle = Buffer.from('{"version":"1.0","styles":[{"schema_version":1}]}\n');
  await writeFile(join(styleRoot, "render-styles.json"), invalidStyle);
  await expect(new FsRenderStyleRepository(styleRoot).list()).rejects.toThrow();
  expect(await readFile(join(styleRoot, "render-styles.json"))).toEqual(invalidStyle);
  expect(await readdir(styleRoot)).toEqual(["render-styles.json"]);
});

test("V1 Skill and Style recovery decode source views while preserving the serialized originals", async root => {
  const manifest = JSON.parse(await readFile(resolve("resources/skills/script-to-video.v1.json"), "utf8"));
  const record = {
    created_at: at, updated_at: at, id: "skill.original", kind: "skill", origin: "human-created",
    revision: 3, schema_version: 1, scope: { kind: "global" }, status: "draft", validation_issues: [], manifest,
  };
  const directory = join(root, "managed-libraries");
  await mkdir(directory);
  const bytes = Buffer.from(JSON.stringify({ schema_version: 1, digest: createHash("sha256").update(canonicalAgentJson(record)).digest("hex"), record }) + "\n");
  const path = join(directory, recordFileName(record.id));
  await writeFile(path, bytes);
  const library = new FileLibraryRecordRepository(root);
  expect(await library.get(record.id)).toMatchObject({ revision: 3, definition: { kind: "manifest-v1", manifest } });
  expect(await library.list()).toHaveLength(1);
  expect(await readFile(path)).toEqual(bytes);
  const styleRoot = join(root, "old-styles");
  await mkdir(styleRoot);
  const legacy = {
    base_bundle: bundle, bundle: { ...bundle, id: `onepix.1080x1920.user-${"b".repeat(26)}`, digest: "c".repeat(64) },
    created_at: at, updated_at: at, description: "旧样式", display_name: "旧暖阳", render_style_id: `render_style_${"b".repeat(26)}`,
    revision: 3, schema_version: 1, tokens: { accent: "#AABBCC", ink: "#112233", muted: "#445566", surface: "#F0F0F0", title_size_px: 88 },
  };
  const original = Buffer.from(JSON.stringify({ styles: [legacy], version: "1.0" }) + "\n");
  const stylePath = join(styleRoot, "render-styles.json");
  await writeFile(stylePath, original);
  const styles = new FsRenderStyleRepository(styleRoot);
  expect(await styles.get(legacy.render_style_id)).toMatchObject({ schema_version: 2, revision: 3, spec: { colors: { accent: legacy.tokens.accent, ink: legacy.tokens.ink, muted: legacy.tokens.muted, surface: legacy.tokens.surface }, typography: { title_size_px: 88 } } });
  expect(await styles.list()).toHaveLength(1);
  expect(await readFile(stylePath)).toEqual(original);
});
