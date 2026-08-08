import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  importLegacyTemplate,
  legacyTemplateInventory,
  legacyTemplateMapping,
  parseLegacyCommentDsl,
  projectLegacyManifest,
} from "@onepix/resources";

interface ReviewedInventory {
  readonly expected_count: number;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  readonly schema_version: number;
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const inventoryPath = resolve(
  repositoryRoot,
  "tests/fixtures/compatibility/templates/expected-inventory.json",
);

async function reviewedInventory(): Promise<ReviewedInventory> {
  return JSON.parse(await readFile(inventoryPath, "utf8")) as ReviewedInventory;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("frozen legacy template import", () => {
  it("matches and verifies every reviewed inventory record", async () => {
    const reviewed = await reviewedInventory();

    expect(reviewed).toMatchObject({ schema_version: 1, expected_count: 31 });
    expect(legacyTemplateInventory).toEqual(reviewed.files);
    expect(legacyTemplateInventory).toHaveLength(31);

    expect(reviewed.files.every(({ path, sha256: digest }) =>
      path.startsWith("templates/") && /^[a-f0-9]{64}$/u.test(digest)
    )).toBe(true);
  });

  it("maps all stable IDs, categories, canvases, visibility, and the default alias", async () => {
    const reviewed = await reviewedInventory();
    const mappings = reviewed.files.map(({ path }) => legacyTemplateMapping(path));

    expect(legacyTemplateMapping("templates/1080x1920/image_default.html")).toEqual({
      bundleId: "onepix.1080x1920.image-default",
      category: "image",
      hidden: false,
    });
    expect(legacyTemplateMapping("templates/1080x1920/default.html")).toEqual(
      legacyTemplateMapping("templates/1080x1920/image_default.html"),
    );
    expect(legacyTemplateMapping("templates/1080x1920/asset_default.html")).toMatchObject({
      category: "image",
      hidden: true,
    });
    expect(legacyTemplateMapping("templates/1080x1920/unknown_legacy.html")).toMatchObject({
      category: "image",
      hidden: false,
    });

    expect(new Set(reviewed.files.map(({ path }) => path.split("/")[1]))).toEqual(
      new Set(["1080x1080", "1080x1920", "1920x1080"]),
    );
    expect(mappings.filter(({ hidden }) => hidden).map(({ bundleId }) => bundleId)).toEqual([
      "onepix.1080x1920.asset-default",
    ]);
    expect(new Set(mappings.map(({ bundleId }) => bundleId)).size).toBe(31);
    expect(mappings.map(({ bundleId }) => bundleId)).toEqual(
      reviewed.files.map(({ path }) => {
        const [canvas, fileName] = path.split("/").slice(-2);
        return `onepix.${canvas}.${fileName!.slice(0, -5).replaceAll("_", "-")}`;
      }),
    );
    expect(mappings.filter(({ category }) => category === "static")).toHaveLength(2);
    expect(mappings.filter(({ category }) => category === "video")).toHaveLength(2);
    expect(mappings.filter(({ category }) => category === "image")).toHaveLength(27);
  });

  it("parses characterized declarations and excludes preset names", () => {
    const parsed = parseLegacyCommentDsl(`
      {{title}} {{text}} {{image}} {{index}}
      {{headline:text=Hello world}}
      {{count:number=3}}
      {{ratio:number=1.5}}
      {{accent:color=ff00aa}}
      {{enabled:bool=yes}}
    `);

    expect(parsed.declarations).toEqual([
      { default: "Hello world", name: "headline", type: "text" },
      { default: 3, name: "count", type: "number" },
      { default: 1.5, name: "ratio", type: "number" },
      { default: "#ff00aa", name: "accent", type: "color" },
      { default: true, name: "enabled", type: "bool" },
    ]);
    expect(parsed.diagnostics).toEqual([]);
  });

  it("reports unknown types on preset names before preset exclusion", () => {
    const parsed = parseLegacyCommentDsl("{{title:script=value}}");

    expect(parsed.declarations).toEqual([]);
    expect(parsed.diagnostics).toMatchObject([
      { code: "unknown-parameter-type", directive: "title:script=value" },
    ]);
  });

  it("marks explicit empty defaults malformed", () => {
    const parsed = parseLegacyCommentDsl("{{caption:text=}}");

    expect(parsed.declarations).toEqual([]);
    expect(parsed.diagnostics).toMatchObject([
      { code: "invalid-parameter-directive", directive: "caption:text=" },
    ]);
  });

  it("keeps an unknown non-preset type as text fallback alongside a diagnostic", () => {
    const parsed = parseLegacyCommentDsl("{{fallback:unknown=value}}");

    expect(parsed.declarations).toEqual([{ default: "value", name: "fallback", type: "text" }]);
    expect(parsed.diagnostics).toMatchObject([
      { code: "unknown-parameter-type", directive: "fallback:unknown=value" },
    ]);
  });

  it("rejects arbitrary projection paths even when caller bytes match their claimed digest", async () => {
    const source = new TextEncoder().encode("<html><body>{{caption:text=Hello}}</body></html>");

    await expect(
      projectLegacyManifest({
        path: "templates/1080x1920/image_fixture.html",
        sha256: sha256(source),
        source,
      }),
    ).rejects.toThrow(/reviewed inventory/iu);
  });

  it("rejects unreviewed bytes before parsing or projection", async () => {
    const changed = new TextEncoder().encode("<html>changed</html>");

    await expect(
      importLegacyTemplate("templates/1080x1920/image_default.html", changed),
    ).rejects.toThrow(/digest mismatch/iu);
    await expect(
      importLegacyTemplate("templates/1080x1920/not-reviewed.html", changed),
    ).rejects.toThrow(/reviewed inventory/iu);
  });

  it("requires a reviewed projection digest to match the supplied frozen bytes", async () => {
    const record = legacyTemplateInventory.find(
      ({ path }) => path === "templates/1080x1920/image_default.html",
    );
    if (record === undefined) {
      throw new Error("Missing reviewed default fixture");
    }
    const source = new TextEncoder().encode("<html>changed</html>");

    await expect(
      projectLegacyManifest({
        path: record.path,
        sha256: "0".repeat(64),
        source,
      }),
    ).rejects.toThrow(/reviewed inventory/iu);
  });
});
