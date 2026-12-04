import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { generateSupplyChainArtifacts } from "../../scripts/release/supply-chain.mjs";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const documentPath = join(root, "resources/third-party/release/npm-optional-package-metadata.json");
const darwin = "@napi-rs/canvas-darwin-x64@1.0.9";

interface RecordEntry {
  name: string;
  version: string;
  integrity: string;
  url: string;
  tarballSha256: string;
  os: string[];
  cpu: string[];
  libc: string[] | null;
  ownManifestSha256: string;
  ownManifestText: string;
  license: string;
  reviewStatus: string;
}

interface Document {
  schemaVersion: number;
  parent: string;
  verification: Record<string, string>;
  packages: RecordEntry[];
}

interface Lock {
  packages: Record<string, {
    resolution: { integrity: string };
    os: string[];
    cpu: string[];
    libc?: string[];
  }>;
  snapshots: Record<string, {
    optional?: boolean;
    optionalDependencies?: Record<string, string>;
  }>;
}

function fixture() {
  const document = JSON.parse(readFileSync(documentPath, "utf8")) as Document;
  const lockfile = parseYaml(readFileSync(join(root, "pnpm-lock.yaml"), "utf8")) as Lock;
  const installedMetadata = new Map<string, {
    manifest: Record<string, unknown>;
    packageRoot: string;
  }>([[darwin, {
    manifest: { name: "@napi-rs/canvas-darwin-x64", version: "1.0.9",
      os: ["darwin"], cpu: ["x64"], license: "MIT" },
    packageRoot: "synthetic-installed-darwin-x64",
  }]]);
  return { document, lockfile, installedMetadata };
}

async function resolve(input = fixture()) {
  const { resolveReviewedCanvasOptionalMetadata } = await import(
    "../../scripts/release/canvas-optional-metadata.mjs"
  );
  return resolveReviewedCanvasOptionalMetadata({
    ...input,
    document: input.document as unknown as Record<string, unknown>,
    normalizeInstalledLicense: (manifest) => String(manifest.license ?? "").trim(),
  });
}

function requireFixtureEntry<T>(entry: T | undefined): T {
  if (entry === undefined) throw new Error("Required Canvas test fixture entry is missing");
  return entry;
}

function rehash(record: RecordEntry) {
  record.ownManifestSha256 = createHash("sha256")
    .update(Buffer.from(record.ownManifestText, "utf8")).digest("hex");
}

async function discoverFromActualStoreFixture(options: {
  readonly manifestText?: string;
  readonly manifestAsDirectory?: boolean;
  readonly presentWithoutManifest?: boolean;
  readonly duplicateStoreEntry?: boolean;
  readonly storeSuffix?: string;
}) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-canvas-installed-fixture-"));
  try {
    const storeRoot = join(temporaryRoot, "node_modules", ".pnpm");
    await mkdir(storeRoot, { recursive: true });
    if (options.manifestText !== undefined || options.manifestAsDirectory ||
        options.presentWithoutManifest) {
      const packageRoot = join(storeRoot,
        `@napi-rs+canvas-darwin-x64@1.0.9${options.storeSuffix ?? ""}`,
        "node_modules", "@napi-rs", "canvas-darwin-x64");
      await mkdir(packageRoot, { recursive: true });
      if (options.manifestAsDirectory) {
        await mkdir(join(packageRoot, "package.json"));
      } else if (!options.presentWithoutManifest) {
        await writeFile(join(packageRoot, "package.json"), options.manifestText!, "utf8");
      }
      if (options.duplicateStoreEntry) {
        const duplicateRoot = join(storeRoot, "@napi-rs+canvas-darwin-x64@1.0.9_peer",
          "node_modules", "@napi-rs", "canvas-darwin-x64");
        await mkdir(duplicateRoot, { recursive: true });
        await writeFile(join(duplicateRoot, "package.json"), darwinManifest(), "utf8");
      }
    }
    const { readInstalledCanvasOptionalMetadata } = await import(
      "../../scripts/release/supply-chain.mjs"
    );
    return await readInstalledCanvasOptionalMetadata(temporaryRoot, fixture().lockfile);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

function darwinManifest(change: Record<string, unknown> = {}) {
  return JSON.stringify({ name: "@napi-rs/canvas-darwin-x64", version: "1.0.9",
    os: ["darwin"], cpu: ["x64"], license: "MIT", ...change });
}

async function generateWithCanvasInstallations(installations: readonly (readonly string[])[]) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-canvas-supply-chain-fixture-"));
  try {
    for (const path of ["pnpm-lock.yaml", "package.json"]) {
      await copyFile(join(root, path), join(temporaryRoot, path));
    }
    for (const path of ["packages", "apps", "resources", "native"]) {
      await symlink(join(root, path), join(temporaryRoot, path), "junction");
    }
    const { document } = fixture();
    const canvasStoreNames = document.packages.map(({ name, version }) =>
      `${name.replace("/", "+")}@${version}`);
    const storeRoot = join(temporaryRoot, "node_modules", ".pnpm");
    await mkdir(storeRoot, { recursive: true });
    for (const entry of await readdir(join(root, "node_modules", ".pnpm"), { withFileTypes: true })) {
      if (!entry.isDirectory() || canvasStoreNames.some((name) =>
        entry.name === name || entry.name.startsWith(`${name}_`))) continue;
      const storeEntry = join(storeRoot, entry.name);
      await mkdir(storeEntry);
      await symlink(join(root, "node_modules", ".pnpm", entry.name, "node_modules"),
        join(storeEntry, "node_modules"), "junction");
    }
    const artifacts = [];
    for (const installedNames of installations) {
      const installedRoots: string[] = [];
      for (const name of installedNames) {
        const record = requireFixtureEntry(document.packages.find((entry) => entry.name === name));
        const storeEntry = join(storeRoot, `${name.replace("/", "+")}@${record.version}`);
        const packageRoot = join(storeEntry, "node_modules", ...name.split("/"));
        await mkdir(packageRoot, { recursive: true });
        await writeFile(join(packageRoot, "package.json"), record.ownManifestText, "utf8");
        installedRoots.push(storeEntry);
      }
      artifacts.push(await generateSupplyChainArtifacts(temporaryRoot));
      // Preserve the common dependencies and clear the Canvas variant before the next scan.
      for (const installedRoot of installedRoots) {
        await rm(installedRoot, { recursive: true, force: true });
      }
    }
    return artifacts;
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

describe("ReleaseHardening reviewed Canvas optional metadata", () => {
  it("generates identical reviewed artifacts across host-specific Canvas installations", async () => {
    const [first, ...others] = await generateWithCanvasInstallations([
      ["@napi-rs/canvas-darwin-x64"],
      ["@napi-rs/canvas-darwin-arm64"],
      ["@napi-rs/canvas-win32-x64-msvc"],
      [],
      fixture().document.packages.map(({ name }) => name),
    ]);
    const x64 = requireFixtureEntry(first);
    const digest = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
    for (const actual of others) {
      expect(actual.components).toEqual(x64.components);
      expect(digest(actual.sbom_bytes)).toBe(digest(x64.sbom_bytes));
      expect(digest(actual.notices_bytes)).toBe(digest(x64.notices_bytes));
    }
    const optional = x64.components.filter(({ name }) => name.startsWith("@napi-rs/canvas-"));
    expect(optional).toHaveLength(11);
    expect(optional.every(({ metadata_origin }) => metadata_origin === "reviewed-source-manifest"))
      .toBe(true);
    expect(x64.notices_bytes).not.toContain("(not installed)");
  }, 75_000);

  // Run this exact test first, after adding only the reviewed JSON and this
  // test file. The current generator must fail on absent Android metadata.
  it("generates reviewed Canvas source metadata without dropping lock closure", async () => {
    const generated = await generateSupplyChainArtifacts(root);
    const { document } = fixture();
    const expected = new Set([
      "@napi-rs/canvas@1.0.9", darwin,
      ...document.packages.map(({ name, version }) => `${name}@${version}`),
    ]);
    const canvas = generated.components.filter(({ name }) => name === "@napi-rs/canvas" ||
      name.startsWith("@napi-rs/canvas-"));
    expect(canvas).toHaveLength(12);
    expect(new Set(canvas.map(({ name, version }) => `${name}@${version}`))).toEqual(expected);
    const foreign = canvas.find(({ name }) => name === "@napi-rs/canvas-android-arm64");
    expect(foreign?.metadata_origin).toBe("reviewed-source-manifest");
    expect(foreign).not.toHaveProperty("packageRoot");
    const sbom = generated.sbom.components.find((component) =>
      component["bom-ref"] === "pkg:npm/%40napi-rs/canvas-android-arm64@1.0.9"
    ) as { properties?: readonly { name: string; value: string }[] } | undefined;
    expect(sbom?.properties).toContainEqual({
      name: "onepix:metadata-origin", value: "reviewed-source-manifest",
    });
    expect(generated.notices_bytes).toContain(
      "Metadata: Reviewed own manifest from lock-SRI-verified tarball",
    );
  });

  it("uses eleven reviewed source records after validating installed Darwin x64", async () => {
    const reviewed = await resolve();
    const { document } = fixture();
    expect(reviewed.size).toBe(11);
    expect(new Set(reviewed.keys())).toEqual(new Set(document.packages
      .map(({ name, version }) => `${name}@${version}`)));
    for (const value of reviewed.values()) {
      expect(value.metadataOrigin).toBe("reviewed-source-manifest");
      expect(value).not.toHaveProperty("packageRoot");
      expect(value).not.toHaveProperty("installed");
    }
  });

  it("uses the independently SRI-verified Darwin x64 source manifest on another host", async () => {
    const input = fixture();
    input.installedMetadata.delete(darwin);
    const fallback = await resolve(input);
    expect(fallback.size).toBe(11);
    expect(fallback.get(darwin)).toEqual({
      license: "MIT",
      source: "https://registry.npmjs.org/@napi-rs/canvas-darwin-x64/-/canvas-darwin-x64-1.0.9.tgz",
      metadataOrigin: "reviewed-source-manifest",
    });
  });

  it("uses the production store-key scanner for valid installed and genuinely absent Canvas", async () => {
    const present = await discoverFromActualStoreFixture({ manifestText: darwinManifest() });
    expect([...present.keys()]).toEqual([darwin]);
    const withInstalled = fixture();
    withInstalled.installedMetadata = present;
    expect((await resolve(withInstalled)).get(darwin)?.metadataOrigin)
      .toBe("reviewed-source-manifest");

    const absent = await discoverFromActualStoreFixture({});
    expect(absent.size).toBe(0);
    const withoutInstalled = fixture();
    withoutInstalled.installedMetadata = absent;
    expect((await resolve(withoutInstalled)).get(darwin)?.metadataOrigin)
      .toBe("reviewed-source-manifest");
  });

  it.each([
    ["wrong own name", { manifestText: darwinManifest({ name: "@napi-rs/canvas-wrong" }) }],
    ["wrong own version", { manifestText: darwinManifest({ version: "1.0.8" }) }],
    ["malformed JSON", { manifestText: "{" }],
    ["unreadable manifest path", { manifestAsDirectory: true }],
    ["missing manifest at present store location", { presentWithoutManifest: true }],
    ["wrong platform", { manifestText: darwinManifest({ cpu: ["arm64"] }) }],
    ["empty license", { manifestText: darwinManifest({ license: "" }) }],
    ["present package with peer suffix", { manifestText: darwinManifest({ name: "wrong" }), storeSuffix: "_peer" }],
    ["duplicate exact store candidate", { manifestText: darwinManifest(), duplicateStoreEntry: true }],
  ] as const)("rejects %s at the actual installed-store seam", async (_name, options) => {
    await expect(discoverFromActualStoreFixture(options)).rejects.toThrow(
      /Supply chain installed Canvas/u,
    );
  });

  it("rejects a present but source-contradictory own license before fallback", async () => {
    const installedMetadata = await discoverFromActualStoreFixture({
      manifestText: darwinManifest({ license: "Apache-2.0" }),
    });
    const input = fixture();
    input.installedMetadata = installedMetadata;
    await expect(resolve(input)).rejects.toThrow(/installed manifest license contradicts reviewed source/u);
  });

  it("rejects absent Darwin x64 review even when installed metadata is present", async () => {
    const input = fixture();
    input.document.packages.splice(input.document.packages.findIndex(
      ({ name }) => name === "@napi-rs/canvas-darwin-x64"), 1);
    await expect(resolve(input)).rejects.toThrow(/source document.*invalid/u);
  });

  it("refuses fallback for required and unrelated optional packages", async () => {
    const fallback = await resolve();
    const { requireReviewedCanvasFallback } = await import(
      "../../scripts/release/canvas-optional-metadata.mjs"
    );
    expect(() => requireReviewedCanvasFallback(fallback, "ws@8.21.0")).toThrow(/no reviewed fallback/u);
    expect(() => requireReviewedCanvasFallback(fallback, "@napi-rs/other-optional@1.0.9"))
      .toThrow(/no reviewed fallback/u);
  });

  it.each([
    ["lock SRI", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.lockfile.packages[`${requireFixtureEntry(input.document.packages[0]).name}@1.0.9`]).resolution.integrity =
        requireFixtureEntry(input.document.packages[1]).integrity;
    }],
    ["snapshot SRI", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.document.packages[0]).integrity = requireFixtureEntry(input.document.packages[1]).integrity;
    }],
    ["paired lock and snapshot SRI", (input: ReturnType<typeof fixture>) => {
      const identity = `${requireFixtureEntry(input.document.packages[0]).name}@1.0.9`;
      requireFixtureEntry(input.lockfile.packages[identity]).resolution.integrity = requireFixtureEntry(input.document.packages[1]).integrity;
      requireFixtureEntry(input.document.packages[0]).integrity = requireFixtureEntry(input.document.packages[1]).integrity;
    }],
    ["record name", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.document.packages[0]).name = "@napi-rs/canvas-other";
    }],
    ["record version", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.document.packages[0]).version = "1.0.8";
    }],
    ["record selector", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.document.packages[0]).cpu = ["x64"];
    }],
    ["lock selector", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.lockfile.packages[`${requireFixtureEntry(input.document.packages[0]).name}@1.0.9`]).cpu = ["x64"];
    }],
    ["immutable URL", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.document.packages[0]).url += "?mutable=1";
    }],
    ["review status", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.document.packages[0]).reviewStatus = "unreviewed";
    }],
    ["verifier receipt", (input: ReturnType<typeof fixture>) => {
      input.document.verification.darwinX64SupplementAuthSha256 = "0".repeat(64);
    }],
    ["raw manifest digest", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.document.packages[0]).ownManifestText += " ";
    }],
    ["own license contradiction", (input: ReturnType<typeof fixture>) => {
      const record = requireFixtureEntry(input.document.packages[0]);
      const own = JSON.parse(record.ownManifestText) as Record<string, unknown>;
      own.license = "Apache-2.0";
      record.ownManifestText = `${JSON.stringify(own)}\n`;
      rehash(record);
    }],
    ["paired own license and digest tamper", (input: ReturnType<typeof fixture>) => {
      const record = requireFixtureEntry(input.document.packages[0]);
      const own = JSON.parse(record.ownManifestText) as Record<string, unknown>;
      own.license = "Apache-2.0";
      record.license = "Apache-2.0";
      record.ownManifestText = `${JSON.stringify(own)}\n`;
      rehash(record);
    }],
    ["empty own license", (input: ReturnType<typeof fixture>) => {
      const record = requireFixtureEntry(input.document.packages[0]);
      const own = JSON.parse(record.ownManifestText) as Record<string, unknown>;
      own.license = "";
      record.license = "";
      record.ownManifestText = `${JSON.stringify(own)}\n`;
      rehash(record);
    }],
    ["missing record", (input: ReturnType<typeof fixture>) => {
      input.document.packages.pop();
    }],
    ["extra record", (input: ReturnType<typeof fixture>) => {
      input.document.packages.push({ ...requireFixtureEntry(input.document.packages[0]), name: "@napi-rs/canvas-extra" });
    }],
    ["duplicate record", (input: ReturnType<typeof fixture>) => {
      input.document.packages[9] = { ...requireFixtureEntry(input.document.packages[0]) };
    }],
    ["nonoptional lock member", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.lockfile.snapshots[`${requireFixtureEntry(input.document.packages[0]).name}@1.0.9`]).optional = false;
    }],
    ["installed license conflict", (input: ReturnType<typeof fixture>) => {
      const record = requireFixtureEntry(input.document.packages[0]);
      input.installedMetadata.set(`${record.name}@${record.version}`, {
        manifest: { name: record.name, version: record.version, os: record.os,
          cpu: record.cpu, license: "Apache-2.0" }, packageRoot: "synthetic-conflict",
      });
    }],
    ["installed Darwin x64 license conflict", (input: ReturnType<typeof fixture>) => {
      requireFixtureEntry(input.installedMetadata.get(darwin)).manifest.license = "Apache-2.0";
    }],
    ["installed identity conflict", (input: ReturnType<typeof fixture>) => {
      const record = requireFixtureEntry(input.document.packages[0]);
      input.installedMetadata.set(`${record.name}@${record.version}`, {
        manifest: { name: "@napi-rs/canvas-wrong", version: record.version,
          os: record.os, cpu: record.cpu, license: record.license }, packageRoot: "synthetic-conflict",
      });
    }],
  ] as const)("rejects %s tampering", async (_name, mutate) => {
    const input = fixture();
    mutate(input);
    await expect(resolve(input)).rejects.toThrow(/Supply chain reviewed Canvas metadata/u);
  });
});
