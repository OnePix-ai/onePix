import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable package verifier intentionally has no declaration file.
import { validateProviderCoreExternalPackageFiles } from "../../scripts/verify-package.runtime.mjs";

const roots: string[] = [];

async function fixture(path: string, bytes: Buffer) {
  const root = await mkdtemp(join(tmpdir(), "onepix-package-external-text-"));
  roots.push(root);
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return { root, file };
}

function licenseBytes(size: number, suffix = "</p>") {
  const bytes = Buffer.alloc(size, 0x20);
  bytes.write("<!doctype html><p>Chromium third-party licenses");
  bytes.write(suffix, size - Buffer.byteLength(suffix));
  return bytes;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe("package external text scan bounds", () => {
  it("fully scans a root Chromium license larger than 16 MiB", async () => {
    const { root } = await fixture("LICENSES.chromium.html", licenseBytes(20 * 1024 * 1024));
    await expect(validateProviderCoreExternalPackageFiles(root)).resolves.toBeUndefined();
  });

  it("accepts the root Chromium license at its 32 MiB hard limit", async () => {
    const { root } = await fixture("LICENSES.chromium.html", licenseBytes(32 * 1024 * 1024));
    await expect(validateProviderCoreExternalPackageFiles(root)).resolves.toBeUndefined();
  });

  it("rejects the root Chromium license beyond 32 MiB", async () => {
    const { root } = await fixture("LICENSES.chromium.html", licenseBytes(32 * 1024 * 1024 + 1));
    await expect(validateProviderCoreExternalPackageFiles(root)).rejects.toThrow(/ordinary text file exceeds package scan bound/u);
  });

  it.each([
    ["provider key", "sk-abcdefghijklmnopqrstuvwx", /provider key value/u],
    ["Authorization credential", '"authorization: bearer packaged-secret"', /Authorization credential value/u],
    ["provider fixture", "ONEPIX_PROVIDER_CORE_FIXTURE", /forbidden provider test material/u],
    ["signed URL", "https://example.invalid/media?X-Amz-Signature=abcdefgh", /forbidden signed URL material/u],
    ["provider key after a binary control", "\0sk-abcdefghijklmnopqrstuvwx", /provider key value/u],
  ] as const)("rejects %s at the end of the large Chromium license", async (_name, suffix, error) => {
    const { root } = await fixture("LICENSES.chromium.html", licenseBytes(20 * 1024 * 1024, suffix));
    await expect(validateProviderCoreExternalPackageFiles(root)).rejects.toThrow(error);
  });

  it("rejects a provider key spanning a read chunk boundary beyond 19 MiB", async () => {
    const bytes = licenseBytes(20 * 1024 * 1024);
    bytes.write("sk-abcdefghijklmnopqrstuvwx", 19 * 1024 * 1024 + 64 * 1024 - 10);
    const { root } = await fixture("LICENSES.chromium.html", bytes);
    await expect(validateProviderCoreExternalPackageFiles(root)).rejects.toThrow(/provider key value/u);
  });

  it.each([
    "README.txt",
    "ordinary.data",
    "resources/LICENSES.chromium.html",
    "licenses.chromium.html",
    "LICENSES.chromium.html.txt",
    "other-LICENSES.chromium.html",
  ])("keeps the ordinary 4 MiB limit for %s", async path => {
    const { root } = await fixture(path, licenseBytes(4 * 1024 * 1024 + 1));
    await expect(validateProviderCoreExternalPackageFiles(root)).rejects.toThrow(/ordinary text file exceeds package scan bound/u);
  });

  it("continues auditing credentials in ordinary text with an unknown extension", async () => {
    const { root } = await fixture("ordinary.data", Buffer.from("sk-abcdefghijklmnopqrstuvwx"));
    await expect(validateProviderCoreExternalPackageFiles(root)).rejects.toThrow(/provider key value/u);
  });

  it.skipIf(process.platform === "win32")("rejects a symlink at the root Chromium license path", async () => {
    const { root, file } = await fixture("actual-license.txt", Buffer.from("license text"));
    await symlink(file, join(root, "LICENSES.chromium.html"));
    await expect(validateProviderCoreExternalPackageFiles(root)).rejects.toThrow(/LICENSES\.chromium\.html: forbidden symbolic link/u);
  });
});
