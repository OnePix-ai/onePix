import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeReviewedTemplateSource } from "../support/reviewed-template-source.js";

import { describe, expect, it } from "vitest";

import {
  importLegacyTemplate,
  legacyTemplateInventory,
  legacyTemplateMapping,
  parseTemplateManifest,
  projectLegacyManifest,
} from "@onepix/resources";

import {
  readFrozenEntry,
  readFrozenManifest,
} from "../../scripts/compatibility/frozen-run.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const compatibilityRoot = resolve(repositoryRoot, "tests/fixtures/compatibility");
const compatibilityManifestPath = resolve(compatibilityRoot, "manifest.json");
const projectionCasesPath = "templates/projection-cases.json";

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

describe("Media resources legacy template compatibility boundary", () => {
  it("projects reviewed repository-owned bytes through the strict manifest boundary", async () => {
    const frozenManifest = await readFrozenManifest(compatibilityRoot, compatibilityManifestPath);
    const entry = frozenManifest.entries.find(({ path }) => path === projectionCasesPath);
    expect(entry, "positive template projection fixture must be frozen and indexed").toBeDefined();
    if (entry === undefined) {
      throw new Error("Missing positive template projection fixture");
    }
    const fixture = await readFrozenEntry(compatibilityRoot, entry) as {
      readonly cases: readonly {
        readonly path: string;
        readonly sha256: string;
        readonly source_gzip_base64: string;
        readonly source_size: number;
      }[];
    };
    const reviewed = fixture.cases.find(({ path }) => path.endsWith("/video_default.html"));
    expect(reviewed).toBeDefined();
    if (reviewed === undefined) {
      throw new Error("Missing reviewed positive template case");
    }
    const source = decodeReviewedTemplateSource(reviewed);

    const projected = await projectLegacyManifest({
      path: reviewed.path,
      sha256: reviewed.sha256,
      source,
    });
    const imported = await importLegacyTemplate(reviewed.path, source);

    expect(parseTemplateManifest(projected.manifest)).toEqual(projected.manifest);
    expect(imported).toEqual(projected);
    expect(projected).toMatchObject({
      legacySource: { path: reviewed.path, sha256: reviewed.sha256 },
      manifest: {
        canvas: { dpr: 1, height: 1920, width: 1080 },
        category: "video",
        files: [{ path: "index.html", sha256: reviewed.sha256, size: 11_235 }],
        hidden: false,
        id: "onepix.1080x1920.video-default",
        schemaVersion: 1,
      },
      media: { height: 288, width: 512 },
    });
  });

  it("keeps category fallback in the importer and production manifests strict", () => {
    expect(legacyTemplateMapping("templates/1080x1920/future_template.html").category).toBe("image");
    expect(() =>
      parseTemplateManifest({
        category: "future",
        legacySource: { path: "templates/1080x1920/future_template.html" },
      }),
    ).toThrow();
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
