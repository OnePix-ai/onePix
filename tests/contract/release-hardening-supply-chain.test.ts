import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  assertSupplyChainComponents,
  type NormalizedSupplyChainComponent,
} from "../../scripts/release/supply-chain-policy.mjs";
import {
  generateSupplyChainArtifacts,
} from "../../scripts/release/supply-chain.mjs";

const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

const baseComponent = (
  overrides: Partial<NormalizedSupplyChainComponent> = {},
): NormalizedSupplyChainComponent => ({
  bom_ref: "pkg:npm/example@1.0.0",
  hashes: [{
    algorithm: "SHA-512",
    value: Buffer.from("a".repeat(64)).toString("hex"),
  }],
  integrity: `sha512-${Buffer.from("a".repeat(64)).toString("base64")}`,
  kind: "npm",
  license: "MIT",
  name: "example",
  reviewed: true,
  source: "https://registry.npmjs.org/example/-/example-1.0.0.tgz",
  version: "1.0.0",
  ...overrides,
});

describe("ReleaseHardening supply-chain policy", () => {
  it.each([
    {
      components: [baseComponent(), baseComponent()],
      message: "duplicate component identity",
    },
    {
      components: [baseComponent({ license: "UNKNOWN" })],
      message: "SPDX license",
    },
    {
      components: [baseComponent({ integrity: null })],
      message: "lockfile integrity",
    },
    {
      components: [baseComponent({
        source: "https://example.invalid/downloads/latest/example.tgz",
      })],
      message: "immutable source",
    },
    {
      components: [baseComponent({
        bom_ref: "file:font.woff2",
        hashes: [{ algorithm: "SHA-256", value: "b".repeat(64) }],
        integrity: null,
        kind: "font",
        license: "OFL-1.1",
        reviewed: false,
        source: "https://example.invalid/font-1.0.0.woff2",
      })],
      message: "reviewed binary",
    },
  ])("rejects $message", ({ components, message }) => {
    expect(() => assertSupplyChainComponents(components)).toThrow(message);
  });

  it("accepts compound SPDX expressions and sorts by UTF-8 identity", () => {
    const result = assertSupplyChainComponents([
      baseComponent({
        bom_ref: "pkg:generic/zlib@1.3.1",
        integrity: null,
        kind: "ffmpeg-source",
        license: "Zlib",
        name: "zlib",
        source: "https://zlib.net/fossils/zlib-1.3.1.tar.gz",
        version: "1.3.1",
      }),
      baseComponent({
        bom_ref: "pkg:generic/cairo@1.18.5",
        integrity: null,
        kind: "ffmpeg-source",
        license: "LGPL-2.1-only OR MPL-1.1",
        name: "cairo",
        source: "https://example.invalid/cairo-1.18.5.tar.gz",
        version: "1.18.5",
      }),
    ]);

    expect(result.map(({ bom_ref }) => bom_ref)).toEqual([
      "pkg:generic/cairo@1.18.5",
      "pkg:generic/zlib@1.3.1",
    ]);
  });
});

describe("ReleaseHardening deterministic release inventory", () => {
  it("generates byte-identical CycloneDX 1.6 and notices", async () => {
    const first = await generateSupplyChainArtifacts(repositoryRoot);
    const second = await generateSupplyChainArtifacts(repositoryRoot);

    expect(first.sbom_bytes).toBe(second.sbom_bytes);
    expect(first.notices_bytes).toBe(second.notices_bytes);
    expect(first.sbom).toMatchObject({
      bomFormat: "CycloneDX",
      specVersion: "1.6",
      version: 1,
    });
    const references = first.sbom.components.map(
      (component: { "bom-ref": string }) => component["bom-ref"],
    );
    expect(references).toEqual([...references].sort());
    expect(new Set(references).size).toBe(references.length);
  });

  it("covers runtime packages and all reviewed binary sources", async () => {
    const { components } = await generateSupplyChainArtifacts(repositoryRoot);
    const identities = new Set(components.map(({ bom_ref }) => bom_ref));
    const rootPackage = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8"));
    const desktopPackage = JSON.parse(await readFile(join(repositoryRoot, "apps/desktop/package.json"), "utf8"));

    expect(identities).toContain(`pkg:npm/onepix@${rootPackage.version}`);
    expect(identities).toContain(`pkg:npm/%40onepix/desktop@${desktopPackage.version}`);
    expect(identities).toContain("pkg:npm/%40onepix/application@0.1.0");
    expect(identities).toContain("pkg:npm/electron@43.8.13");
    expect(identities).toContain("pkg:npm/ws@8.23.1");
    expect(identities).toContain("pkg:generic/ffmpeg@8.0.1");
    expect([...identities].some((identity) => identity.startsWith("file:font/")))
      .toBe(true);
    expect([...identities].some((identity) => identity.startsWith("file:template/")))
      .toBe(true);
    expect([...identities].some((identity) =>
      identity.startsWith("pkg:generic/ffmpeg-component/")
    )).toBe(true);
    expect(components.filter(({ kind }) => kind === "npm").every(
      ({ integrity }) => typeof integrity === "string" && integrity.startsWith("sha"),
    )).toBe(true);
  });

  it("inventories the shipped Playwright bundle's dependencies with their bundle provenance", async () => {
    const { sbom, notices_bytes } = await generateSupplyChainArtifacts(repositoryRoot);
    const bundledIn = {
      name: "onepix:bundled-in",
      value: "pkg:npm/playwright-core@1.65.2#lib/utilsBundle.js",
    };
    const vendors = sbom.components.filter((component) =>
      Array.isArray(component.properties) && component.properties.some(({ name, value }) =>
        name === bundledIn.name && value === bundledIn.value
      )
    );
    expect(vendors).toHaveLength(80);
    expect(vendors.filter(({ name }) => name === "cross-spawn").map(({ version }) => version))
      .toEqual(["7.1.2"]);
    expect(vendors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        "bom-ref": "pkg:npm/%40modelcontextprotocol/sdk@1.32.0",
        hashes: [],
      }),
    ]));
    const websocketComponents = sbom.components.filter(({ name }) => name === "ws");
    expect(websocketComponents).toHaveLength(2);
    expect(websocketComponents).toEqual(expect.arrayContaining([
      expect.objectContaining({
        "bom-ref": "pkg:npm/ws@8.21.0",
        hashes: [],
        properties: [{ name: "onepix:kind", value: "npm-vendored" }, bundledIn],
      }),
      expect.objectContaining({
        "bom-ref": "pkg:npm/ws@8.23.1",
        properties: [{ name: "onepix:kind", value: "npm" }],
      }),
    ]));
    expect(notices_bytes).toContain(`- Bundled in: ${bundledIn.value}`);
  });

  it("excludes workspaces outside the desktop production dependency closure", async () => {
    const { components } = await generateSupplyChainArtifacts(repositoryRoot);
    const identities = new Set(components.map(({ bom_ref }) => bom_ref));

    expect(identities).toContain("pkg:npm/%40onepix/application@0.1.0");
    expect(identities).not.toContain("pkg:npm/%40onepix/testing@0.1.0");
  });

  it("keeps every workspace package explicitly Apache-2.0 licensed", async () => {
    const packageDirectories = (await readdir(join(repositoryRoot, "packages"), {
      withFileTypes: true,
    })).filter((entry) => entry.isDirectory());
    for (const directory of packageDirectories) {
      const manifest = JSON.parse(await readFile(
        join(repositoryRoot, "packages", directory.name, "package.json"),
        "utf8",
      ));
      expect(manifest.license, directory.name).toBe("Apache-2.0");
    }
  });

  it("matches the checked-in reviewed artifacts and package resource policy", async () => {
    const generated = await generateSupplyChainArtifacts(repositoryRoot);
    expect(await readFile(
      join(repositoryRoot, "resources", "third-party", "release", "third-party.cdx.json"),
      "utf8",
    )).toBe(generated.sbom_bytes);
    expect(await readFile(
      join(repositoryRoot, "resources", "third-party", "release", "THIRD_PARTY_NOTICES.md"),
      "utf8",
    )).toBe(generated.notices_bytes);

    const builder = parseYaml(await readFile(
      join(repositoryRoot, "electron-builder.yml"),
      "utf8",
    ));
    expect(builder.extraResources).toContainEqual({
      filter: ["THIRD_PARTY_NOTICES.md", "third-party.cdx.json"],
      from: "../../resources/third-party/release",
      to: "licenses",
    });
  });
});
