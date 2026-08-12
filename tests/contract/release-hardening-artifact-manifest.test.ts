import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { releaseArtifactManifestV1Schema } from "@onepix/release/artifact";

import {
  createReleaseArtifactManifest,
  writeReleaseArtifactManifest,
} from "../../scripts/release/artifact-manifest.mjs";
import { assertReleaseFileSize } from "../../scripts/release/package-policy.mjs";

const roots: string[] = [];
const candidate = {
  candidate_sha: "a".repeat(40),
  channel: "stable" as const,
  created_at: "2026-08-04T08:00:00.000Z",
  schema_version: 1 as const,
  version: "0.1.0",
};
const signature = {
  schema_version: 1 as const,
  state: "trusted_deferred" as const,
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    force: true,
    recursive: true,
  })));
});

async function fixtureRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-release-artifact-"));
  roots.push(root);
  await mkdir(join(root, "artifacts"));
  return root;
}

describe("ReleaseHardening artifact manifest", () => {
  it("hashes existing artifacts and sorts confined paths", async () => {
    const root = await fixtureRoot();
    await writeFile(join(root, "artifacts", "z.zip"), "zip-bytes");
    await writeFile(join(root, "artifacts", "a.dmg"), "dmg-bytes");
    await writeFile(join(root, "latest-mac.yml"), "version: 0.1.0\n");

    const manifest = await createReleaseArtifactManifest({
      artifactPaths: ["artifacts/z.zip", "artifacts/a.dmg"],
      candidateManifest: candidate,
      inventorySha256: "b".repeat(64),
      releaseRoot: root,
      runtimeTarget: "darwin-x64",
      signatures: {
        "artifacts/a.dmg": signature,
        "artifacts/z.zip": signature,
      },
      updateMetadataPaths: ["latest-mac.yml"],
    });

    expect(releaseArtifactManifestV1Schema.parse(manifest)).toEqual(manifest);
    expect(manifest.artifacts.map(({ path }) => path)).toEqual([
      "artifacts/a.dmg",
      "artifacts/z.zip",
    ]);
    expect(manifest.artifacts[0]).toMatchObject({
      bytes: Buffer.byteLength("dmg-bytes"),
      sha256: createHash("sha256").update("dmg-bytes").digest("hex"),
      signature,
    });
    expect(manifest.update_metadata_sha256).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("rejects escaped, symbolic, missing, and unsigned artifact inputs", async () => {
    const root = await fixtureRoot();
    const outside = await mkdtemp(join(tmpdir(), "onepix-release-outside-"));
    roots.push(outside);
    await writeFile(join(outside, "outside.dmg"), "outside");
    await symlink(join(outside, "outside.dmg"), join(root, "artifacts", "linked.dmg"));
    await writeFile(join(root, "latest-mac.yml"), "version: 0.1.0\n");
    const base = {
      candidateManifest: candidate,
      inventorySha256: "b".repeat(64),
      releaseRoot: root,
      runtimeTarget: "darwin-x64" as const,
      signatures: {},
      updateMetadataPaths: ["latest-mac.yml"],
    };

    await expect(createReleaseArtifactManifest({
      ...base,
      artifactPaths: ["../outside.dmg"],
    })).rejects.toThrow("inside release root");
    await expect(createReleaseArtifactManifest({
      ...base,
      artifactPaths: ["artifacts/linked.dmg"],
      signatures: { "artifacts/linked.dmg": signature },
    })).rejects.toThrow("real regular file");
    await expect(createReleaseArtifactManifest({
      ...base,
      artifactPaths: ["artifacts/missing.dmg"],
    })).rejects.toThrow();
    await writeFile(join(root, "artifacts", "present.dmg"), "present");
    await expect(createReleaseArtifactManifest({
      ...base,
      artifactPaths: ["artifacts/present.dmg"],
    })).rejects.toThrow("signature observation");
  });

  it("applies inclusive binary size budgets", () => {
    expect(assertReleaseFileSize("app_asar", 8 * 1024 * 1024).pass).toBe(true);
    expect(() => assertReleaseFileSize("app_asar", 8 * 1024 * 1024 + 1))
      .toThrow("size budget");
    expect(() => assertReleaseFileSize("update_metadata", 256 * 1024 + 1))
      .toThrow("size budget");
    expect(() => assertReleaseFileSize("installed_app", 600 * 1024 * 1024 + 1))
      .toThrow("size budget");
  });

  it("writes canonical mode-0600 manifests atomically", async () => {
    const root = await fixtureRoot();
    await writeFile(join(root, "artifacts", "onepix.dmg"), "artifact");
    await writeFile(join(root, "latest-mac.yml"), "version: 0.1.0\n");
    const manifest = await createReleaseArtifactManifest({
      artifactPaths: ["artifacts/onepix.dmg"],
      candidateManifest: candidate,
      inventorySha256: "b".repeat(64),
      releaseRoot: root,
      runtimeTarget: "darwin-x64",
      signatures: { "artifacts/onepix.dmg": signature },
      updateMetadataPaths: ["latest-mac.yml"],
    });
    const path = join(root, "artifact-manifest.json");

    await writeReleaseArtifactManifest(path, manifest);

    expect(releaseArtifactManifestV1Schema.parse(
      JSON.parse(await readFile(path, "utf8")),
    )).toEqual(manifest);
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  });
});
