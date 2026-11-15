import { productionTemplateReferences } from "../support/production-template-reference.js";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import {
  computeTemplateBundleDigest,
} from "@onepix/resources";
import {
  ImmutableTemplateBundleLoader,
  ImmutableTemplateCatalog,
} from "@onepix/resources/node";

import {
  productionTemplateCatalog,
  productionTemplateDefinitions,
} from "../../resources/template-sources/catalog.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const resourcesRoot = join(repositoryRoot, "resources");
const sourceRoot = join(resourcesRoot, "template-sources");
const legacyProjectName = ["Pixelle", "Video"].join("-");
const removedCharacterizationRoot = ["reference", "python"].join("/");

const expectedCatalog = [
  ["onepix.1080x1080.image-minimal-framed", "minimal-framed"],
  ["onepix.1080x1920.asset-default", "asset-default"],
  ["onepix.1080x1920.image-blur-card", "glass-editorial"],
  ["onepix.1080x1920.image-book", "book-notes"],
  ["onepix.1080x1920.image-cartoon", "graphic-story"],
  ["onepix.1080x1920.image-default", "editorial-default"],
  ["onepix.1080x1920.image-elegant", "gallery-elegant"],
  ["onepix.1080x1920.image-excerpt", "excerpt-focus"],
  ["onepix.1080x1920.image-fashion-vintage", "fashion-archive"],
  ["onepix.1080x1920.image-full", "full-bleed-caption"],
  ["onepix.1080x1920.image-healing", "wellness-light"],
  ["onepix.1080x1920.image-health-preservation", "health-column"],
  ["onepix.1080x1920.image-life-insights", "insight-dark"],
  ["onepix.1080x1920.image-life-insights-light", "insight-light"],
  ["onepix.1080x1920.image-long-text", "long-read"],
  ["onepix.1080x1920.image-modern", "modern-grid"],
  ["onepix.1080x1920.image-neon", "neon-poster"],
  ["onepix.1080x1920.image-psychology-card", "psychology-card"],
  ["onepix.1080x1920.image-purple", "violet-accent"],
  ["onepix.1080x1920.image-satirical-cartoon", "satirical-panel"],
  ["onepix.1080x1920.image-simple-black", "black-type"],
  ["onepix.1080x1920.image-simple-line-drawing", "line-drawing"],
  ["onepix.1080x1920.static-default", "static-quote"],
  ["onepix.1080x1920.static-excerpt", "static-excerpt"],
  ["onepix.1080x1920.video-default", "video-caption"],
  ["onepix.1080x1920.video-healing", "video-wellness"],
  ["onepix.1920x1080.image-book", "landscape-book"],
  ["onepix.1920x1080.image-film", "film-still"],
  ["onepix.1920x1080.image-full", "landscape-full"],
  ["onepix.1920x1080.image-ultrawide-minimal", "ultrawide-minimal"],
  ["onepix.1920x1080.image-wide-darktech", "wide-technology"],
] as const;

const expectedImageThemes = [
  "botanical-close-up",
  "cinema-still-composition",
  "coastal-wellness",
  "contemporary-chinese-city-detail",
  "daylight-portrait",
  "fashion-textile-detail",
  "hand-drawn-social-satire",
  "healthy-food-preparation",
  "modern-technology-workspace",
  "monochrome-line-art",
  "psychology-desk-objects",
  "quiet-home-reading",
] as const;

const expectedParameterNames = [
  "author",
  "brand",
  "describe",
  "index",
  "text",
  "title",
] as const;

interface ImageLicenseManifest {
  readonly assets: readonly {
    readonly aspectRatio: "16:9" | "4:5";
    readonly file: string;
    readonly height: number;
    readonly license: "Project-owned";
    readonly prompt: string;
    readonly sha256: string;
    readonly theme: string;
    readonly tool: string;
    readonly width: number;
  }[];
  readonly provenance: string;
  readonly schemaVersion: 1;
}

interface FontLicenseManifest {
  readonly fonts: readonly {
    readonly conversion?: {
      readonly tool: string;
      readonly version: string;
    };
    readonly file: string;
    readonly license: "OFL-1.1";
    readonly licenseFile?: string;
    readonly package: string;
    readonly sha256: string;
    readonly source: string;
    readonly sourceGitBlob?: string;
    readonly sourceSha256?: string;
    readonly unicodeCoverage: string;
    readonly version: string;
  }[];
  readonly reviewedPackageMismatch: {
    readonly package: "@fontsource-variable/noto-sans-sc";
    readonly reason: string;
    readonly version: "5.2.8";
  };
  readonly schemaVersion: 1;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function webpDimensions(bytes: Buffer): { readonly height: number; readonly width: number } {
  expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
  expect(bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
  const chunk = bytes.subarray(12, 16).toString("ascii");
  if (chunk === "VP8X") {
    return {
      height: bytes.readUIntLE(27, 3) + 1,
      width: bytes.readUIntLE(24, 3) + 1,
    };
  }
  if (chunk === "VP8 ") {
    expect(bytes.subarray(23, 26)).toEqual(Buffer.from([0x9d, 0x01, 0x2a]));
    return {
      height: bytes.readUInt16LE(28) & 0x3fff,
      width: bytes.readUInt16LE(26) & 0x3fff,
    };
  }
  if (chunk === "VP8L") {
    expect(bytes[20]).toBe(0x2f);
    const packed = bytes.readUInt32LE(21);
    return {
      height: ((packed >>> 14) & 0x3fff) + 1,
      width: (packed & 0x3fff) + 1,
    };
  }
  throw new TypeError(`Unsupported WebP chunk: ${chunk}`);
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

describe("onePix production templates", () => {
  it("keeps the exact 31-record legacy mapping and reviewed production identities", () => {
    expect(productionTemplateCatalog).toEqual(expectedCatalog);
    expect(Object.isFrozen(productionTemplateCatalog)).toBe(true);
    expect(new Set(productionTemplateCatalog.map(([id]) => id)).size).toBe(31);
    expect(new Set(productionTemplateCatalog.map(([, variant]) => variant)).size).toBe(31);


  });

  it("defines localized, agent-readable, compositionally distinct source records", () => {
    expect(productionTemplateDefinitions).toHaveLength(31);
    expect(Object.isFrozen(productionTemplateDefinitions)).toBe(true);
    expect(productionTemplateDefinitions.map(({ id, variant }) => [id, variant])).toEqual(
      expectedCatalog,
    );
    expect(productionTemplateDefinitions.filter(({ hidden }) => hidden)).toEqual([
      expect.objectContaining({ id: "onepix.1080x1920.asset-default" }),
    ]);
    expect(new Set(productionTemplateDefinitions.map(({ category }) => category))).toEqual(
      new Set(["image", "static", "video"]),
    );
    expect(
      new Set(
        productionTemplateDefinitions.map(
          ({ canvas }) => `${canvas.width}x${canvas.height}`,
        ),
      ),
    ).toEqual(new Set(["1080x1080", "1080x1920", "1920x1080"]));

    const compositions = new Set<string>();
    for (const definition of productionTemplateDefinitions) {
      expect(definition.displayNames["en-US"]).toMatch(/[A-Za-z]/u);
      expect(definition.displayNames["zh-CN"]).toMatch(/[\u3400-\u9fff]/u);
      expect(definition.summary).toMatch(/[\u3400-\u9fff].*[A-Za-z]|[A-Za-z].*[\u3400-\u9fff]/u);
      expect(definition.visualTraits.length).toBeGreaterThanOrEqual(3);
      expect(definition.visualTraits).toContain(`composition:${definition.composition}`);
      expect(definition.compatibleInputs).toEqual(
        definition.category === "image" ? ["image"] : [],
      );
      expect(Object.keys(definition.parameters).sort(compareUtf8)).toEqual(
        expectedParameterNames,
      );
      expect(compositions.has(definition.composition)).toBe(false);
      compositions.add(definition.composition);
    }
  });

  it("exposes exactly the scalar fields rendered by the shared frame", async () => {
    const frame = await readFile(
      join(sourceRoot, "shared", "frame.html"),
      "utf8",
    );
    const renderedFields = [...frame.matchAll(/data-onepix-field="([^"]+)"/gu)]
      .map((match) => match[1]!)
      .sort(compareUtf8);
    expect(renderedFields).toEqual([...expectedParameterNames, "visual"].sort(compareUtf8));
    expect(new Set(renderedFields).size).toBe(renderedFields.length);
  });

  it("vendors twelve inspectable, project-owned WebP sources in both reviewed aspect ratios", async () => {
    const manifest = await readJson<ImageLicenseManifest>(
      join(sourceRoot, "images", "LICENSE.json"),
    );
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.provenance).toMatch(/generated.*onePix|onePix.*generated/iu);
    expect(manifest.assets).toHaveLength(12);
    expect([...manifest.assets.map(({ theme }) => theme)].sort()).toEqual(expectedImageThemes);
    expect(manifest.assets.filter(({ aspectRatio }) => aspectRatio === "16:9")).toHaveLength(6);
    expect(manifest.assets.filter(({ aspectRatio }) => aspectRatio === "4:5")).toHaveLength(6);

    const directoryFiles = (await readdir(join(sourceRoot, "images")))
      .filter((name) => name.endsWith(".webp"))
      .sort(compareUtf8);
    expect(directoryFiles).toEqual(manifest.assets.map(({ file }) => file).sort(compareUtf8));
    for (const asset of manifest.assets) {
      expect(asset.license).toBe("Project-owned");
      expect(asset.tool).toMatch(/image generation/iu);
      expect(asset.prompt.length).toBeGreaterThan(80);
      expect(asset.prompt).toMatch(/no text|without text/iu);
      expect(asset.prompt).toMatch(/no logo|without logo/iu);
      expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/u);
      const bytes = await readFile(join(sourceRoot, "images", asset.file));
      expect(bytes.byteLength).toBeGreaterThan(8_000);
      expect(sha256(bytes)).toBe(asset.sha256);
      const dimensions = webpDimensions(bytes);
      expect(dimensions).toEqual({ height: asset.height, width: asset.width });
      expect(asset.aspectRatio === "16:9" ? asset.width / asset.height : asset.height / asset.width)
        .toBeCloseTo(asset.aspectRatio === "16:9" ? 16 / 9 : 5 / 4, 2);
    }
  });

  it("vendors the reviewed body and title fonts with matching hashes, coverage and OFL notices", async () => {
    const manifest = await readJson<FontLicenseManifest>(
      join(resourcesRoot, "fonts", "LICENSE.json"),
    );
    expect(manifest).toMatchObject({
      fonts: [
        {
          file: "noto-sans-variable.woff2",
          package: "@fontsource-variable/noto-sans",
          sha256: "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add",
          version: "5.2.8",
        },
        {
          file: "noto-sans-sc-variable.woff2",
          package: "notofonts/noto-cjk",
          sha256: "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547",
          sourceGitBlob: "5371a543be5fc670c7cdee9760c03554ee3e9b8e",
          sourceSha256: "d68bafcb48a2707749396aa12bbbd833cb70401f3a9a689fd2902c7e0d295964",
          version: "f8d157532fbfaeda587e826d4cd5b21a49186f7c",
        },
        { file: "smiley-sans.woff2", package: "atelier-anchor/smiley-sans", licenseFile: "smiley-sans-OFL.txt", version: "v2.0.1" },
        { file: "zcool-kuaile.woff2", package: "google/fonts", licenseFile: "zcool-kuaile-OFL.txt", version: "a606d6f3181c62b792c8c1463d309c6a8abb8a12" },
        { file: "lxgw-marker-gothic.woff2", package: "lxgw/LxgwMarkerGothic", licenseFile: "lxgw-marker-gothic-OFL.txt", version: "v1.012" },
        { file: "zhuque-fangsong.woff2", package: "TrionesType/zhuque", licenseFile: "zhuque-fangsong-OFL.txt", version: "v0.212" },
        { file: "ma-shan-zheng.woff2", package: "google/fonts", licenseFile: "ma-shan-zheng-OFL.txt", version: "406197b91ff39a93061c2c2eeaee67ddf2ae1f0d" },
      ],
      reviewedPackageMismatch: {
        package: "@fontsource-variable/noto-sans-sc",
        version: "5.2.8",
      },
      schemaVersion: 1,
    });
    expect(manifest.reviewedPackageMismatch.reason).toMatch(/no.*CJK|only.*Latin/iu);
    expect((await readdir(join(resourcesRoot, "fonts"))).sort(compareUtf8)).toEqual([
      "LICENSE.json",
      "OFL.txt",
      "lxgw-marker-gothic-OFL.txt",
      "lxgw-marker-gothic.woff2",
      "ma-shan-zheng-OFL.txt",
      "ma-shan-zheng.woff2",
      "noto-sans-sc-variable.woff2",
      "noto-sans-variable.woff2",
      "smiley-sans-OFL.txt",
      "smiley-sans.woff2",
      "zcool-kuaile-OFL.txt",
      "zcool-kuaile.woff2",
      "zhuque-fangsong-OFL.txt",
      "zhuque-fangsong.woff2",
    ]);
    expect(await readFile(join(resourcesRoot, "fonts", "OFL.txt"), "utf8")).toMatch(
      /SIL OPEN FONT LICENSE Version 1\.1/u,
    );
    for (const font of manifest.fonts) {
      const bytes = await readFile(join(resourcesRoot, "fonts", font.file));
      expect(bytes.subarray(0, 4).toString("ascii")).toBe("wOF2");
      expect(sha256(bytes)).toBe(font.sha256);
      expect(font.source.length).toBeGreaterThan(20);
      expect(font.unicodeCoverage.length).toBeGreaterThan(10);
      if (font.licenseFile) {
        expect(font.license).toBe("OFL-1.1");
        const notice = await readFile(join(resourcesRoot, "fonts", font.licenseFile), "utf8");
        expect(notice).toMatch(/copyright/iu);
        expect(notice).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/u);
      }
    }
    expect(manifest.fonts[0]?.source).toContain(
      "node_modules/.pnpm/@fontsource-variable+noto-sans@5.2.8/",
    );
    expect(manifest.fonts[1]?.source).toContain(
      "notofonts/noto-cjk/f8d157532fbfaeda587e826d4cd5b21a49186f7c/",
    );
    expect(manifest.fonts[1]?.conversion).toEqual({
      tool: "fonttools ttLib.woff2 compress",
      version: "4.59.2",
    });
    expect(manifest.fonts[1]?.unicodeCoverage).toMatch(/CJK|Han|Chinese/iu);
  });

  it("loads all immutable bundles from exhaustive sorted records and deduplicated blobs", async () => {
    const catalog = await new ImmutableTemplateCatalog(resourcesRoot).list();
    expect(catalog).toHaveLength(31);
    expect(catalog.map(({ id }) => id)).toEqual(
      [...expectedCatalog.map(([id]) => id)].sort(compareUtf8),
    );
    expect(catalog.filter(({ hidden }) => hidden)).toHaveLength(1);

    const loader = new ImmutableTemplateBundleLoader(resourcesRoot);
    const referencedBlobs = new Set<string>();
    let logicalFileCount = 0;
    for (const entry of catalog) {
      const bundle = await loader.load(entry.id, entry.version, entry.digest);
      expect(await computeTemplateBundleDigest(bundle.manifest)).toBe(entry.digest);
      expect(bundle.manifest.displayName).toMatch(/[\u3400-\u9fff]/u);
      const expectedInputs = bundle.manifest.category === "image" ? ["image"] : [];
      expect(bundle.manifest.agentMetadata.compatibleInputs).toEqual(expectedInputs);
      expect(bundle.manifest.capabilities).toEqual({
        inputs: expectedInputs,
        media: expectedInputs,
      });
      expect(bundle.manifest.assets).toEqual([
        { path: "assets/editorial.webp", role: "decoration" },
      ]);
      expect(Object.keys(bundle.manifest.parameters).sort(compareUtf8)).toEqual(
        expectedParameterNames,
      );
      expect(bundle.manifest.files.map(({ path }) => path)).toEqual(
        [...bundle.manifest.files.map(({ path }) => path)].sort(compareUtf8),
      );
      expect(bundle.dependencies.length).toBeGreaterThanOrEqual(4);
      logicalFileCount += bundle.files.length;
      for (const file of bundle.files) {
        referencedBlobs.add(file.sha256);
        const bytes = Buffer.from(file.readBytes());
        expect(bytes.byteLength).toBe(file.size);
        expect(sha256(bytes)).toBe(file.sha256);
        if (file.mediaType === "text/css" || file.mediaType === "text/html") {
          const source = bytes.toString("utf8");
          expect(source).not.toMatch(/https?:|@import|<script|onload\s*=|legacy/iu);
          expect(source).toContain("onepix");
        }
      }
    }
    expect(referencedBlobs.size).toBeLessThan(logicalFileCount / 2);
  }, 30_000);

  it("does not copy any frozen legacy template bytes into production blobs", async () => {
    const legacyHashes = new Set(productionTemplateReferences.map(({ sha256: digest }) => digest));
    const prefixDirectories = await readdir(
      join(resourcesRoot, "templates", "blobs", "sha256"),
    );
    for (const prefix of prefixDirectories) {
      for (const digest of await readdir(
        join(resourcesRoot, "templates", "blobs", "sha256", prefix),
      )) {
        expect(legacyHashes.has(digest), digest).toBe(false);
      }
    }
  });

  it("rebuilds deterministically and byte-compares committed output twice", () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = spawnSync(
        process.execPath,
        ["scripts/compile-templates.mjs", "--check"],
        {
          cwd: repositoryRoot,
          encoding: "utf8",
          env: { ...process.env, ONEPIX_ACCEPT_TEMPLATES: "" },
        },
      );
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(result.stdout).toContain("31 production template bundles verified");
    }
  }, 20_000);

  it("deduplicates an identical immutable blob reference without copying it", async () => {
    const compilerPath = join(repositoryRoot, "scripts", "compile-templates.mjs");
    const compiler = (await import(
      `${pathToFileURL(compilerPath).href}?blob-identity=${Date.now()}`
    )) as {
      assertMatchingTemplateBlob(
        existing: Uint8Array,
        candidate: Uint8Array,
        digest: string,
      ): void;
    };
    const shared = new Proxy(Buffer.from("shared immutable template blob"), {
      get() {
        throw new TypeError("Identical blob reference was inspected or copied");
      },
    });
    expect(() =>
      compiler.assertMatchingTemplateBlob(shared, shared, "shared-digest")
    ).not.toThrow();

    expect(() =>
      compiler.assertMatchingTemplateBlob(
        Buffer.from("same bytes"),
        Buffer.from("same bytes"),
        "same-digest",
      )
    ).not.toThrow();
    expect(() =>
      compiler.assertMatchingTemplateBlob(
        Buffer.from("first bytes"),
        Buffer.from("different bytes"),
        "collision-digest",
      )
    ).toThrow("SHA-256 collision while compiling blob collision-digest");
  });

  it("recovers interrupted template replacements without losing the committed tree", async () => {
    const compilerPath = join(repositoryRoot, "scripts", "compile-templates.mjs");
    const compiler = (await import(
      `${pathToFileURL(compilerPath).href}?recovery=${Date.now()}`
    )) as {
      recoverTemplateTransaction(
        committedRoot: string,
        backupRoot: string,
      ): Promise<void>;
      replaceTemplateTransaction(
        builtRoot: string,
        committedRoot: string,
        backupRoot: string,
      ): Promise<void>;
    };
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-template-recovery-"));
    try {
      const backupOnly = join(fixtureRoot, "backup-only");
      const backupOnlyCommitted = join(backupOnly, "templates");
      const backupOnlyBackup = join(backupOnly, ".templates-backup");
      await mkdir(backupOnlyBackup, { recursive: true });
      await writeFile(join(backupOnlyBackup, "marker"), "old", "utf8");
      await compiler.recoverTemplateTransaction(
        backupOnlyCommitted,
        backupOnlyBackup,
      );
      expect(await readFile(join(backupOnlyCommitted, "marker"), "utf8")).toBe("old");
      await expect(stat(backupOnlyBackup)).rejects.toMatchObject({ code: "ENOENT" });

      const both = join(fixtureRoot, "both");
      const bothCommitted = join(both, "templates");
      const bothBackup = join(both, ".templates-backup");
      await Promise.all([
        mkdir(bothCommitted, { recursive: true }),
        mkdir(bothBackup, { recursive: true }),
      ]);
      await Promise.all([
        writeFile(join(bothCommitted, "marker"), "new", "utf8"),
        writeFile(join(bothBackup, "marker"), "old", "utf8"),
      ]);
      await compiler.recoverTemplateTransaction(bothCommitted, bothBackup);
      expect(await readFile(join(bothCommitted, "marker"), "utf8")).toBe("new");
      await expect(stat(bothBackup)).rejects.toMatchObject({ code: "ENOENT" });

      const rollback = join(fixtureRoot, "rollback");
      const rollbackCommitted = join(rollback, "templates");
      const rollbackBackup = join(rollback, ".templates-backup");
      await mkdir(rollbackCommitted, { recursive: true });
      await writeFile(join(rollbackCommitted, "marker"), "stable", "utf8");
      await expect(
        compiler.replaceTemplateTransaction(
          join(rollback, "missing-build"),
          rollbackCommitted,
          rollbackBackup,
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(join(rollbackCommitted, "marker"), "utf8")).toBe(
        "stable",
      );
      await expect(stat(rollbackBackup)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(fixtureRoot, { force: true, recursive: true });
    }
  });

  it("keeps the compiler and committed output within reviewed filesystem boundaries", async () => {
    const compiler = await readFile(
      join(repositoryRoot, "scripts", "compile-templates.mjs"),
      "utf8",
    );
    expect(compiler).not.toMatch(
      new RegExp(`${legacyProjectName}|${removedCharacterizationRoot}|templates/1080x`, "iu"),
    );
    expect(compiler).not.toContain('from "node:os"');
    expect(compiler).toContain(
      'mkdtemp(join(resourcesRoot, ".templates-build-"))',
    );
    expect(compiler).toContain("recoverCommittedTemplates");
    const templates = await stat(join(resourcesRoot, "templates"));
    expect(templates.isDirectory()).toBe(true);
  });
});
