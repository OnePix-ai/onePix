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
  "reference/python/tests/fixtures/templates/expected-inventory.json",
);
const referenceRoot = resolve(
  process.env.PIXELLE_REFERENCE_ROOT ?? resolve(repositoryRoot, "../Pixelle-Video"),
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

    for (const record of reviewed.files) {
      const bytes = await readFile(resolve(referenceRoot, record.path));
      expect(sha256(bytes), record.path).toBe(record.sha256);

      const imported = await importLegacyTemplate(record.path, bytes);
      expect(imported.legacySource).toEqual({ path: record.path, sha256: record.sha256 });
      expect(imported.manifest.files).toEqual([
        {
          license: "Apache-2.0",
          mediaType: "text/html",
          path: "index.html",
          sha256: record.sha256,
          size: bytes.byteLength,
        },
      ]);
      expect(Object.isFrozen(imported)).toBe(true);
      expect(Object.isFrozen(imported.manifest)).toBe(true);
    }
  });

  it("maps all stable IDs, categories, canvases, visibility, and the default alias", async () => {
    const reviewed = await reviewedInventory();
    const imported = await Promise.all(
      reviewed.files.map(async (record) =>
        importLegacyTemplate(record.path, await readFile(resolve(referenceRoot, record.path))),
      ),
    );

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

    expect(new Set(imported.map(({ manifest }) => `${manifest.canvas.width}x${manifest.canvas.height}`))).toEqual(
      new Set(["1080x1080", "1080x1920", "1920x1080"]),
    );
    expect(imported.filter(({ manifest }) => manifest.hidden).map(({ manifest }) => manifest.id)).toEqual([
      "onepix.1080x1920.asset-default",
    ]);
    expect(new Set(imported.map(({ manifest }) => manifest.id)).size).toBe(31);
    expect(imported.map(({ manifest }) => manifest.id)).toEqual(
      reviewed.files.map(({ path }) => {
        const [canvas, fileName] = path.split("/").slice(-2);
        return `onepix.${canvas}.${fileName!.slice(0, -5).replaceAll("_", "-")}`;
      }),
    );
    expect(imported.filter(({ manifest }) => manifest.category === "static")).toHaveLength(2);
    expect(imported.filter(({ manifest }) => manifest.category === "video")).toHaveLength(2);
    expect(imported.filter(({ manifest }) => manifest.category === "image")).toHaveLength(27);
    expect(imported.find(({ legacySource }) => legacySource.path.endsWith("video_default.html"))?.media).toEqual({
      height: 288,
      width: 512,
    });
    expect(
      imported.find(({ legacySource }) => legacySource.path.endsWith("image_health_preservation.html"))?.media,
    ).toEqual({ height: 1024, width: 1024 });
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

  it("uses the characterized square media fallback for reviewed frozen bytes", async () => {
    const record = legacyTemplateInventory.find(
      ({ path }) => path === "templates/1080x1920/image_health_preservation.html",
    );
    if (record === undefined) {
      throw new Error("Missing reviewed fallback fixture");
    }
    const source = await readFile(resolve(referenceRoot, record.path));
    const projected = await projectLegacyManifest({
      path: record.path,
      sha256: record.sha256,
      source,
    });

    expect(projected.media).toEqual({ height: 1024, width: 1024 });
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

  it("projects reviewed frozen bytes when path and digest match the reviewed record", async () => {
    const record = legacyTemplateInventory.find(
      ({ path }) => path === "templates/1080x1920/image_default.html",
    );
    if (record === undefined) {
      throw new Error("Missing reviewed default fixture");
    }
    const source = await readFile(resolve(referenceRoot, record.path));

    const projected = await projectLegacyManifest({ path: record.path, sha256: record.sha256, source });

    expect(projected.legacySource).toEqual({ path: record.path, sha256: record.sha256 });
    expect(projected.manifest.files[0]?.sha256).toBe(record.sha256);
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
    const source = await readFile(resolve(referenceRoot, record.path));

    await expect(
      projectLegacyManifest({
        path: record.path,
        sha256: "0".repeat(64),
        source,
      }),
    ).rejects.toThrow(/reviewed inventory/iu);
  });
});
