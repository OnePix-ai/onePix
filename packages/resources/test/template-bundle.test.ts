import { describe, expect, it, vi } from "vitest";

import {
  computeTemplateBundleDigest,
  parseTemplateManifest,
  validateTemplateParameters,
} from "@onepix/resources";

import { minimalBundleManifest } from "./fixtures/minimal-bundle.js";

function withPath(path: string) {
  const manifest = minimalBundleManifest();
  return {
    ...manifest,
    files: manifest.files.map((file, index) => (index === 0 ? { ...file, path } : file)),
  };
}

describe("Template Bundle manifests", () => {
  it("parses and deeply freezes the complete strict semantic manifest", () => {
    const manifest = parseTemplateManifest(minimalBundleManifest());

    expect(manifest).toMatchObject({
      id: "onepix.1080x1920.image-default",
      schemaVersion: 1,
      version: "1.0.0",
    });
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.files)).toBe(true);
    expect(Object.isFrozen(manifest.files[0])).toBe(true);
    expect(Object.isFrozen(manifest.parameters.title)).toBe(true);
    expect(() => {
      (manifest.files as Array<unknown>).push({});
    }).toThrow();
  });

  it.each([
    ["unknown manifest key", { extra: true }],
    ["wrong schema version", { schemaVersion: 2 }],
    ["non-semantic version", { version: "1" }],
    ["unsupported category", { category: "interactive" }],
    ["non-unit DPR", { canvas: { dpr: 2, height: 1920, width: 1080 } }],
    ["missing capability declaration", { capabilities: undefined }],
  ])("rejects %s", (_reason, override) => {
    expect(() => parseTemplateManifest(minimalBundleManifest(override))).toThrow();
  });

  it.each([
    "/index.html",
    "C:\\index.html",
    "assets\\cover.png",
    "./index.html",
    "assets/../cover.png",
    "assets//cover.png",
    "assets/%2fcover.png",
    "assets/%5Ccover.png",
    "assets/%2Fcover.png",
    "assets/a\0b.png",
    "assets/e\u0301.png",
  ])("rejects unsafe logical path %j", (path) => {
    expect(() => parseTemplateManifest(withPath(path))).toThrow();
  });

  it("rejects case-folded file path collisions and records that are not exhaustive", () => {
    const manifest = minimalBundleManifest();
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        files: [...manifest.files, { ...manifest.files[0], path: "ASSETS/COVER.PNG" }],
      }),
    ).toThrow();
    expect(() => parseTemplateManifest({ ...manifest, files: manifest.files.slice(1) })).toThrow();
  });

  it("uses locale-independent NFC case folding for ASCII and Unicode collisions", () => {
    const manifest = minimalBundleManifest();
    const localeUpper = vi.spyOn(String.prototype, "toLocaleUpperCase");
    const localeLower = vi.spyOn(String.prototype, "toLocaleLowerCase");

    try {
      expect(() =>
        parseTemplateManifest({
          ...manifest,
          files: [...manifest.files, { ...manifest.files[0], path: "ASSETS/COVER.PNG" }],
        }),
      ).toThrow(/case-folded/u);
      expect(() =>
        parseTemplateManifest({
          ...manifest,
          files: [
            ...manifest.files,
            { ...manifest.files[0], path: "assets/\u00c9.png" },
            { ...manifest.files[0], path: "assets/\u00e9.png" },
          ],
        }),
      ).toThrow(/case-folded/u);
      expect(localeUpper).not.toHaveBeenCalled();
      expect(localeLower).not.toHaveBeenCalled();
    } finally {
      localeUpper.mockRestore();
      localeLower.mockRestore();
    }
  });

  it("requires local asset/font references to point at compatible declared records", () => {
    const manifest = minimalBundleManifest();
    expect(() =>
      parseTemplateManifest({ ...manifest, assets: [{ path: "assets/missing.png", role: "decoration" }] }),
    ).toThrow();
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        fonts: [{ ...manifest.fonts[0], path: "assets/cover.png" }],
      }),
    ).toThrow();
  });

  it("requires exact-case entry, asset, and font references", () => {
    const manifest = minimalBundleManifest();

    expect(() => parseTemplateManifest({ ...manifest, entry: "INDEX.HTML" })).toThrow();
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        assets: [{ ...manifest.assets[0], path: "ASSETS/COVER.PNG" }],
      }),
    ).toThrow();
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        fonts: [{ ...manifest.fonts[0], path: "FONTS/NOTOSANSSC.WOFF2" }],
      }),
    ).toThrow();
  });

  it("rejects duplicate assets and contradictory roles without limiting distinct decorations", () => {
    const manifest = minimalBundleManifest();
    const secondDecoration = {
      ...manifest.files[0],
      path: "assets/frame.png",
      sha256: "e".repeat(64),
    };

    expect(() =>
      parseTemplateManifest({
        ...manifest,
        assets: [manifest.assets[0], { ...manifest.assets[0] }],
      }),
    ).toThrow(/duplicate asset/iu);
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        assets: [manifest.assets[0], { ...manifest.assets[0], role: "input" }],
      }),
    ).toThrow(/contradictory asset roles/iu);
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        assets: [...manifest.assets, { path: secondDecoration.path, role: "decoration" }],
        files: [...manifest.files, secondDecoration],
      }),
    ).not.toThrow();
  });

  it("rejects duplicate font descriptors while allowing distinct variable-font descriptors", () => {
    const manifest = minimalBundleManifest();

    expect(() =>
      parseTemplateManifest({
        ...manifest,
        fonts: [manifest.fonts[0], { ...manifest.fonts[0] }],
      }),
    ).toThrow(/duplicate font/iu);
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        fonts: [...manifest.fonts, { ...manifest.fonts[0], weight: 700 }],
      }),
    ).not.toThrow();
  });

  it.each([
    ["capability inputs", { capabilities: { ...minimalBundleManifest().capabilities, inputs: ["image", "image"] } }],
    ["capability media", { capabilities: { ...minimalBundleManifest().capabilities, media: ["image", "image"] } }],
    [
      "compatible inputs",
      {
        agentMetadata: {
          ...minimalBundleManifest().agentMetadata,
          compatibleInputs: ["image", "image"],
        },
      },
    ],
    ["tags", { agentMetadata: { ...minimalBundleManifest().agentMetadata, tags: ["portrait", "portrait"] } }],
    [
      "visual traits",
      {
        agentMetadata: {
          ...minimalBundleManifest().agentMetadata,
          visualTraits: ["clean", "clean"],
        },
      },
    ],
  ])("rejects duplicate %s", (_label, override) => {
    expect(() => parseTemplateManifest(minimalBundleManifest(override))).toThrow(/duplicate/iu);
  });

  it("accepts only the supported parameter-schema subset and validates defaults", () => {
    const manifest = minimalBundleManifest();
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        parameters: { title: { default: "Hello", format: "uri", type: "string" } },
      }),
    ).toThrow();
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        parameters: { enabled: { default: "true", type: "boolean" } },
      }),
    ).toThrow();
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        parameters: { title: { default: "Hello", enum: ["Other"], type: "string" } },
      }),
    ).toThrow();
    expect(() =>
      parseTemplateManifest({
        ...manifest,
        parameters: { count: { default: 1.5, type: "integer" } },
      }),
    ).toThrow();
  });

  it.each([
    ["string", { type: "string", minimum: 1 }],
    ["string", { type: "string", maximum: 10 }],
    ["boolean", { type: "boolean", minimum: 0 }],
    ["boolean", { type: "boolean", maximum: 1 }],
  ] as const)("rejects %s parameter bounds", (_type, descriptor) => {
    expect(() =>
      parseTemplateManifest({
        ...minimalBundleManifest(),
        parameters: { bounded: descriptor },
      }),
    ).toThrow();
  });

  it("validates runtime parameters without coercion, mutation, getters, or unsafe prototypes", () => {
    const manifest = parseTemplateManifest(minimalBundleManifest());
    const values = { alignment: "left", enabled: false, opacity: 0.5, title: "World", variant: 2 };

    expect(validateTemplateParameters(manifest.parameters, values)).toEqual(values);
    expect(values).toEqual({ alignment: "left", enabled: false, opacity: 0.5, title: "World", variant: 2 });
    expect(() => validateTemplateParameters(manifest.parameters, { ...values, unknown: true })).toThrow();
    expect(() => validateTemplateParameters(manifest.parameters, { ...values, opacity: "0.5" })).toThrow();
    expect(() => validateTemplateParameters(manifest.parameters, Object.create({ title: "World" }))).toThrow();
    expect(() =>
      validateTemplateParameters(
        manifest.parameters,
        Object.defineProperty({ ...values }, "title", { get: () => "getter", enumerable: true }),
      ),
    ).toThrow();
  });

  it("fills validated parameter defaults into a frozen result without changing the input", () => {
    const manifest = parseTemplateManifest(minimalBundleManifest());
    const values = { title: "World" };

    expect(validateTemplateParameters(manifest.parameters, values)).toEqual({
      alignment: "center",
      enabled: true,
      opacity: 0.75,
      title: "World",
      variant: 1,
    });
    expect(values).toEqual({ title: "World" });
  });

  it("computes the domain-separated digest independent of file array order", async () => {
    const manifest = minimalBundleManifest({ digest: "0".repeat(64) });
    const digest = await computeTemplateBundleDigest({
      ...manifest,
      digest: undefined,
    });
    expect(digest).toBe("097b3109c57486c03a8b2ecfe8111a46616daeadfde06decb536a8708fd06063");
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    await expect(
      computeTemplateBundleDigest({ ...manifest, files: [...manifest.files].reverse(), digest: undefined }),
    ).resolves.toBe(digest);
  });

  it("rejects non-canonical digest input values without invoking accessors", async () => {
    await expect(computeTemplateBundleDigest({ number: Number.NaN })).rejects.toThrow();
    await expect(computeTemplateBundleDigest({ unsupported: new Date() })).rejects.toThrow();
    await expect(
      computeTemplateBundleDigest(
        Object.defineProperty({}, "value", { get: () => "getter", enumerable: true }),
      ),
    ).rejects.toThrow();
  });

  it("rejects custom array prototypes before inherited map or iteration can run", async () => {
    const manifest = minimalBundleManifest();
    let sideEffects = 0;
    const mapPrototype = Object.create(Array.prototype, {
      map: {
        get() {
          sideEffects += 1;
          return Array.prototype.map;
        },
      },
    });
    const iteratorPrototype = Object.create(Array.prototype, {
      [Symbol.iterator]: {
        get() {
          sideEffects += 1;
          return Array.prototype[Symbol.iterator];
        },
      },
    });
    const customAssets = manifest.assets.slice();
    const customFiles = manifest.files.slice();
    Object.setPrototypeOf(customAssets, mapPrototype);
    Object.setPrototypeOf(customFiles, iteratorPrototype);

    await expect(computeTemplateBundleDigest({ ...manifest, assets: customAssets })).rejects.toThrow();
    await expect(computeTemplateBundleDigest({ ...manifest, files: customFiles })).rejects.toThrow();
    expect(sideEffects).toBe(0);
  });

  it("rejects array symbols and own iterator getters before side effects", async () => {
    const manifest = minimalBundleManifest();
    let sideEffects = 0;
    const filesWithIterator = manifest.files.slice();
    const assetsWithSymbol = manifest.assets.slice();
    Object.defineProperty(filesWithIterator, Symbol.iterator, {
      get() {
        sideEffects += 1;
        return Array.prototype[Symbol.iterator];
      },
    });
    Object.defineProperty(assetsWithSymbol, Symbol("metadata"), { value: true });

    await expect(computeTemplateBundleDigest({ ...manifest, files: filesWithIterator })).rejects.toThrow();
    await expect(computeTemplateBundleDigest({ ...manifest, assets: assetsWithSymbol })).rejects.toThrow();
    expect(sideEffects).toBe(0);
  });

  it("rejects accessor, non-index, sparse, and cyclic arrays without invoking getters", async () => {
    const manifest = minimalBundleManifest();
    let sideEffects = 0;
    const accessor = Object.defineProperty([], "0", {
      enumerable: true,
      get() {
        sideEffects += 1;
        return "unsafe";
      },
    });
    const nonIndex: unknown[] = [];
    Object.defineProperty(nonIndex, "4294967295", { value: "unsafe" });
    const sparse = new Array(1);
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);

    for (const payload of [accessor, nonIndex, sparse, cyclic]) {
      await expect(computeTemplateBundleDigest({ ...manifest, payload })).rejects.toThrow();
    }
    expect(sideEffects).toBe(0);
  });
});
