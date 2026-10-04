import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  projectSkillManifestV1,
  skillManifestSchema,
  verifyCompiledSkillBundleV2,
  type SkillManifestV1,
  type VerifiedCompiledSkillBundleV2,
} from "@onepix/skills";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

const maximumInventoryFileBytes = 8 * 1_024 * 1_024;
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const indexEntrySchema = z.object({
  bundle_digest: digestSchema,
  id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  path: z.string().regex(/^[a-f0-9]{64}\.v2\.json$/u),
  source: z.enum(["bundle-v2", "manifest-v1"]),
  version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/u),
}).strict();
const inventorySchema = z.object({
  entries: z.array(indexEntrySchema).min(1).max(256),
  inventory_digest: digestSchema,
  schema_version: z.literal(2),
}).strict();

export interface CompiledAgentSkillInventory {
  readonly bundles: readonly VerifiedCompiledSkillBundleV2[];
  readonly manifests: readonly SkillManifestV1[];
}

export async function loadCompiledAgentSkills(
  resourcesRoot: string,
): Promise<CompiledAgentSkillInventory> {
  try {
    const root = join(resourcesRoot, "compiled-skills");
    const entries = await readdir(root, { withFileTypes: true });
    if (entries.some((entry) => entry.isSymbolicLink() || !entry.isFile())) {
      throw new Error("invalid entry");
    }
    const index = inventorySchema.parse(await readPinnedJson(join(root, "index.v2.json")));
    const expectedNames = ["index.v2.json", ...index.entries.map(({ path }) => path)].sort();
    const actualNames = entries.map(({ name }) => name).sort();
    if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
      throw new Error("invalid file set");
    }
    if (
      index.inventory_digest !== sha256(canonicalJson({
        entries: index.entries,
        schema_version: 2,
      })) ||
      new Set(index.entries.map(({ id, version }) => `${id}@${version}`)).size !== index.entries.length
    ) {
      throw new Error("invalid inventory digest");
    }

    const manifests: SkillManifestV1[] = [];
    const bundles: VerifiedCompiledSkillBundleV2[] = [];
    for (const entry of index.entries) {
      if (entry.path !== `${entry.bundle_digest}.v2.json`) {
        throw new Error("invalid bundle path");
      }
      const bundle = await verifyCompiledSkillBundleV2(
        await readPinnedJson(join(root, entry.path)),
        { digest: async (bytes) => createHash("sha256").update(bytes).digest("hex") },
      );
      if (
        bundle.bundle_digest !== entry.bundle_digest ||
        bundle.manifest.id !== entry.id ||
        bundle.manifest.version !== entry.version
      ) {
        throw new Error("invalid bundle identity");
      }
      bundles.push(bundle);
      if (entry.source === "manifest-v1") {
        const manifestFile = bundle.files.find(({ path }) => path === "references/manifest-v1.json");
        if (
          manifestFile === undefined ||
          manifestFile.encoding !== "utf8" ||
          manifestFile.media_type !== "application/json"
        ) {
          throw new Error("invalid V1 compatibility reference");
        }
        const manifest = skillManifestSchema.parse(
          parseWithoutDuplicateKeys(manifestFile.content, false),
        );
        const projected = projectSkillManifestV1(manifest);
        if (
          canonicalJson(projected.manifest) !== canonicalJson(bundle.manifest) ||
          canonicalJson(projected.files) !== canonicalJson(bundle.files.map((file) => ({
            content: file.content,
            encoding: file.encoding,
            media_type: file.media_type,
            path: file.path,
          })))
        ) {
          throw new Error("invalid V1 projection");
        }
        manifests.push(manifest);
      }
    }
    return Object.freeze({
      bundles: Object.freeze(bundles),
      manifests: Object.freeze(manifests),
    });
  } catch {
    throw new Error("Compiled Agent Skill inventory is invalid");
  }
}

async function readPinnedJson(path: string): Promise<unknown> {
  const before = await lstat(path);
  if (
    before.isSymbolicLink() ||
    !before.isFile() ||
    before.nlink !== 1 ||
    before.size > maximumInventoryFileBytes
  ) {
    throw new Error("invalid file");
  }
  const handle = await open(
    path,
    constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0),
  );
  try {
    const source = await handle.readFile({ encoding: "utf8" });
    const [opened, current] = await Promise.all([handle.stat(), lstat(path)]);
    if (
      Buffer.byteLength(source, "utf8") > maximumInventoryFileBytes ||
      !opened.isFile() ||
      !current.isFile() ||
      current.isSymbolicLink() ||
      opened.nlink !== 1 ||
      current.nlink !== 1 ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      current.dev !== before.dev ||
      current.ino !== before.ino
    ) {
      throw new Error("invalid file identity");
    }
    const value = parseWithoutDuplicateKeys(source, false);
    if (source !== `${canonicalJson(value)}\n`) {
      throw new Error("invalid canonical bytes");
    }
    return value;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value as Record<string, unknown>).sort().map((key) =>
    `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`
  ).join(",")}}`;
}
