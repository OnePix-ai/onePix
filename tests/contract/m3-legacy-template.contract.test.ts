import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  legacyTemplateMapping,
  parseTemplateManifest,
  projectLegacyManifest,
} from "@onepix/resources";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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
    const source = new TextEncoder().encode("<html><body>{{caption:text=Hello}}</body></html>");
    const digest = await globalThis.crypto.subtle.digest("SHA-256", source);
    const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const imported = await projectLegacyManifest({
      path: "templates/1080x1920/image_fixture.html",
      sha256,
      source,
    });

    expect(parseTemplateManifest(imported.manifest)).toEqual(imported.manifest);
    expect(() => parseTemplateManifest(imported)).toThrow();
    expect(imported.legacySource).toEqual({
      path: "templates/1080x1920/image_fixture.html",
      sha256,
    });
  });

  it("does not copy frozen HTML into onePix resources or package sources", async () => {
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

    expect(files.filter((path) => extname(path) === ".html")).toEqual([]);
    for (const path of files.filter((candidate) => extname(candidate) === ".ts")) {
      expect(await readFile(path, "utf8"), path).not.toContain("<!DOCTYPE html>");
    }
  });
});
