import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeReviewedTemplateSource } from "../../../tests/support/reviewed-template-source.js";

import { describe, expect, it } from "vitest";

import {
  readFrozenEntry,
  readFrozenManifest,
} from "../../../scripts/compatibility/frozen-run.mjs";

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

interface ProjectionCase {
  readonly path: string;
  readonly sha256: string;
  readonly source_gzip_base64: string;
  readonly source_size: number;
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const inventoryPath = resolve(
  repositoryRoot,
  "tests/fixtures/compatibility/templates/expected-inventory.json",
);
const compatibilityRoot = resolve(repositoryRoot, "tests/fixtures/compatibility");
const compatibilityManifestPath = resolve(compatibilityRoot, "manifest.json");
const projectionCasesPath = "templates/projection-cases.json";

async function reviewedInventory(): Promise<ReviewedInventory> {
  return JSON.parse(await readFile(inventoryPath, "utf8")) as ReviewedInventory;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}


async function projectionCases(): Promise<readonly ProjectionCase[]> {
  const manifest = await readFrozenManifest(compatibilityRoot, compatibilityManifestPath);
  const entry = manifest.entries.find(({ path }) => path === projectionCasesPath);
  expect(entry, "positive template projection fixture must be frozen and indexed").toBeDefined();
  if (entry === undefined) {
    throw new Error("Missing positive template projection fixture");
  }
  const value = await readFrozenEntry(compatibilityRoot, entry) as {
    readonly cases: readonly ProjectionCase[];
    readonly schema_version: number;
  };
  expect(value.schema_version).toBe(1);
  return value.cases;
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

  it("imports reviewed frozen bytes into deterministic, digest-bound manifests", async () => {
    const cases = await projectionCases();
    const byStem = new Map(cases.map((fixture) => [fixture.path.split("/").at(-1), fixture]));
    const image = byStem.get("image_minimal_framed.html");
    const asset = byStem.get("asset_default.html");
    const video = byStem.get("video_default.html");
    expect({ asset, image, video }, "reviewed positive projection cases").toMatchObject({
      asset: { path: "templates/1080x1920/asset_default.html" },
      image: { path: "templates/1080x1080/image_minimal_framed.html" },
      video: { path: "templates/1080x1920/video_default.html" },
    });
    if (asset === undefined || image === undefined || video === undefined) {
      throw new Error("Positive projection cases are incomplete");
    }

    const imageBytes = decodeReviewedTemplateSource(image);
    const projected = await projectLegacyManifest({
      path: image.path,
      sha256: image.sha256,
      source: imageBytes,
    });
    const imported = await importLegacyTemplate(image.path, imageBytes);
    const importedAgain = await importLegacyTemplate(image.path, imageBytes);

    expect(sha256(imageBytes)).toBe(image.sha256);
    expect(projected).toEqual(imported);
    expect(importedAgain).toEqual(imported);
    expect(imported.legacySource).toEqual({ path: image.path, sha256: image.sha256 });
    expect(imported.media).toEqual({ height: 1024, width: 1024 });
    expect(imported.manifest).toMatchObject({
      canvas: { dpr: 1, height: 1080, width: 1080 },
      category: "image",
      files: [{
        license: "Apache-2.0",
        mediaType: "text/html",
        path: "index.html",
        sha256: image.sha256,
        size: 2_612,
      }],
      hidden: false,
      id: "onepix.1080x1080.image-minimal-framed",
      parameters: {},
      schemaVersion: 1,
    });
    expect(imported.legacyParameters).toEqual([]);
    expect(imported.manifest.digest).toBe("cabe9f4d683d318c9fa1c0897ebef4d399939334b7967bc5693cc6077cab6e52");
    expect(Object.isFrozen(imported)).toBe(true);
    expect(Object.isFrozen(imported.manifest)).toBe(true);

    const hiddenImport = await importLegacyTemplate(
      asset.path,
      decodeReviewedTemplateSource(asset),
    );
    expect(hiddenImport).toMatchObject({
      legacySource: { path: asset.path, sha256: asset.sha256 },
      manifest: {
        canvas: { dpr: 1, height: 1920, width: 1080 },
        hidden: true,
        id: "onepix.1080x1920.asset-default",
      },
      media: { height: 1024, width: 1024 },
    });

    const videoImport = await importLegacyTemplate(
      video.path,
      decodeReviewedTemplateSource(video),
    );
    expect(videoImport).toMatchObject({
      legacySource: { path: video.path, sha256: video.sha256 },
      manifest: {
        canvas: { dpr: 1, height: 1920, width: 1080 },
        category: "video",
        digest: "0f55fcb9d92cfc1513c24232649f964924274306ae7ff4182297ac4230b4789f",
        files: [{ path: "index.html", sha256: video.sha256, size: 11_235 }],
        hidden: false,
        id: "onepix.1080x1920.video-default",
      },
      media: { height: 288, width: 512 },
    });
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
