import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  legacyTemplateInventory,
  legacyTemplateMapping,
  parseTemplateManifest,
  projectLegacyManifest,
} from "@onepix/resources";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const referenceRoot = resolve(
  process.env.PIXELLE_REFERENCE_ROOT ?? resolve(repositoryRoot, "../Pixelle-Video"),
);

async function filesBelow(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const path = resolve(root, entry.name);
      return entry.isDirectory() ? filesBelow(path) : [path];
    }),
  );
  return files.flat();
}

describe("M3 legacy template compatibility boundary", () => {
  it("keeps category fallback in the importer and production manifests strict", () => {
    expect(legacyTemplateMapping("templates/1080x1920/future_template.html").category).toBe("image");
    expect(() =>
      parseTemplateManifest({
        category: "future",
        legacySource: { path: "templates/1080x1920/future_template.html" },
      }),
    ).toThrow();
  });

  it("keeps legacySource outside the strict production manifest", async () => {
    const record = legacyTemplateInventory.find(
      ({ path }) => path === "templates/1080x1920/image_default.html",
    );
    if (record === undefined) {
      throw new Error("Missing reviewed default fixture");
    }
    const source = await readFile(resolve(referenceRoot, record.path));
    const imported = await projectLegacyManifest({
      path: record.path,
      sha256: record.sha256,
      source,
    });

    expect(parseTemplateManifest(imported.manifest)).toEqual(imported.manifest);
    expect(() => parseTemplateManifest(imported)).toThrow();
    expect(imported.legacySource).toEqual({
      path: record.path,
      sha256: record.sha256,
    });
  });

  it("does not copy frozen HTML bytes into onePix resources or package sources", async () => {
    const roots = [resolve(repositoryRoot, "packages/resources"), resolve(repositoryRoot, "resources")];
    const existingRoots = await Promise.all(
      roots.map(async (root) => {
        try {
          await readdir(root);
          return root;
        } catch {
          return undefined;
        }
      }),
    );
    const files = (await Promise.all(existingRoots.filter((root): root is string => root !== undefined).map(filesBelow))).flat();

    const frozenDigests = new Set(legacyTemplateInventory.map(({ sha256 }) => sha256));
    for (const path of files.filter((candidate) => extname(candidate) === ".html")) {
      const digest = createHash("sha256").update(await readFile(path)).digest("hex");
      expect(frozenDigests.has(digest), path).toBe(false);
    }
    for (const path of files.filter((candidate) => extname(candidate) === ".ts")) {
      expect(await readFile(path, "utf8"), path).not.toContain("<!DOCTYPE html>");
    }
  });
});
