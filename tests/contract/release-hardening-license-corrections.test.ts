import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateSupplyChainArtifacts, reviewedLicenseOverrides } from "../../scripts/release/supply-chain.mjs";

const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
let root: string;
let packageRoot: string;
let licenseBytes: Buffer;
let manifest: Record<string, unknown>;
let correction: Record<string, unknown>;
const identity = "duck@0.1.12";
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const resolve = async () => {
  await writeFile(join(root, "resources/third-party/release/npm-license-overrides.json"), JSON.stringify({ schemaVersion: 1, overrides: [correction] }));
  return reviewedLicenseOverrides(root, new Map([[identity, { manifest, packageRoot }]]));
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-license-correction-"));
  packageRoot = join(root, "duck");
  await mkdir(packageRoot);
  await mkdir(join(root, "resources/third-party/release"), { recursive: true });
  licenseBytes = await readFile(join(repositoryRoot, "node_modules/.pnpm/duck@0.1.12/node_modules/duck/LICENSE"));
});
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });
beforeEach(async () => {
  manifest = { name: "duck", version: "0.1.12", license: "BSD" };
  correction = { package: "duck", version: "0.1.12", declaredLicense: "BSD", license: "BSD-2-Clause", licenseFile: "LICENSE", licenseSha256: digest(licenseBytes) };
  await writeFile(join(packageRoot, "LICENSE"), licenseBytes);
});

describe("reviewed source license corrections", () => {
  it("uses the exact reviewed duck source text to retain a valid SPDX component", async () => {
    expect(digest(licenseBytes)).toBe("6663bbd049205d38a496ccacb412a151980b444627d38de218b3b809aef330f1");
    expect((await resolve()).get(identity)).toBe("BSD-2-Clause");
    const generated = await generateSupplyChainArtifacts(repositoryRoot);
    expect(generated.components.find(({ name, version }) => name === "duck" && version === "0.1.12")?.license).toBe("BSD-2-Clause");
  });
  it.each(["MIT", "BSD-3-Clause", "", undefined])("rejects drift of the original own license declaration: %s", async declaration => {
    manifest.license = declaration;
    await expect(resolve()).rejects.toThrow(/correction declaration contradicts installed metadata/u);
  });
  it("rejects a competing licenses field even with the expected declaration", async () => {
    manifest.licenses = ["MIT"];
    await expect(resolve()).rejects.toThrow(/correction declaration contradicts installed metadata/u);
  });
  it("rejects altered physical license text", async () => {
    await writeFile(join(packageRoot, "LICENSE"), "Different unreviewed text");
    await expect(resolve()).rejects.toThrow(/license override digest is invalid/u);
  });
  it("requires a valid SPDX replacement", async () => {
    correction.license = "UNKNOWN";
    await expect(resolve()).rejects.toThrow(/SPDX license/u);
  });
  it("retains the existing missing-license override rule", async () => {
    delete correction.declaredLicense;
    await expect(resolve()).rejects.toThrow(/license override is unnecessary/u);
    delete manifest.license;
    correction.license = "MIT";
    expect((await resolve()).get(identity)).toBe("MIT");
  });
  it("rejects an uninstalled identity instead of applying a general BSD translation", async () => {
    correction.version = "0.1.13";
    await expect(resolve()).rejects.toThrow(/license override is invalid/u);
  });
});
