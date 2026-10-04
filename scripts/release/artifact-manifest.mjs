import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import {
  releaseArtifactManifestV1Schema,
  releaseRuntimeTargetSchema,
  signatureObservationV1Schema,
} from "@onepix/release/artifact";
import {
  releaseCandidateManifestV1Schema,
  sha256Schema,
} from "@onepix/release/identity";

import { canonicalJson, writeCanonicalJsonAtomic } from "./canonical-json.mjs";
import { assertReleaseFileSize } from "./package-policy.mjs";

function contained(root, path) {
  const child = relative(root, path);
  return child !== "" &&
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child);
}

async function confinedRegularFile(releaseRoot, relativePath) {
  if (
    typeof relativePath !== "string" ||
    relativePath.includes("\\") ||
    isAbsolute(relativePath)
  ) {
    throw new TypeError("Release artifact path must remain inside release root");
  }
  const candidate = resolve(releaseRoot, relativePath);
  if (!contained(releaseRoot, candidate)) {
    throw new TypeError("Release artifact path must remain inside release root");
  }
  const metadata = await lstat(candidate);
  const exact = await realpath(candidate);
  if (!metadata.isFile() || metadata.isSymbolicLink() || !contained(releaseRoot, exact)) {
    throw new TypeError("Release artifact must be a real regular file inside release root");
  }
  return { exact, path: relative(releaseRoot, exact).split(sep).join("/") };
}

async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function artifactSizeSubject(path) {
  if (path.endsWith(".dmg")) return "dmg";
  if (path.endsWith(".zip")) return "zip";
  if (path.endsWith(".exe")) return "nsis";
  if (path.endsWith(".AppImage")) return "installed_app";
  throw new TypeError(`Release artifact extension is unsupported: ${path}`);
}

export async function createReleaseArtifactManifest(input) {
  const releaseRoot = await realpath(resolve(input.releaseRoot));
  const candidate = releaseCandidateManifestV1Schema.parse(input.candidateManifest);
  const runtimeTarget = releaseRuntimeTargetSchema.parse(input.runtimeTarget);
  const inventorySha256 = sha256Schema.parse(input.inventorySha256);
  if (
    !Array.isArray(input.artifactPaths) ||
    input.artifactPaths.length === 0 ||
    !Array.isArray(input.updateMetadataPaths) ||
    input.updateMetadataPaths.length === 0
  ) {
    throw new TypeError("Release artifacts and update metadata are required");
  }

  const artifacts = [];
  const usedSignatures = new Set();
  for (const artifactPath of input.artifactPaths) {
    const file = await confinedRegularFile(releaseRoot, artifactPath);
    const metadata = await stat(file.exact);
    assertReleaseFileSize(artifactSizeSubject(file.path), metadata.size);
    const signature = input.signatures?.[file.path];
    if (signature === undefined) {
      throw new TypeError(`Release artifact signature observation is missing: ${file.path}`);
    }
    usedSignatures.add(file.path);
    artifacts.push({
      bytes: metadata.size,
      path: file.path,
      sha256: await hashFile(file.exact),
      signature: signatureObservationV1Schema.parse(signature),
    });
  }
  for (const path of Object.keys(input.signatures ?? {})) {
    if (!usedSignatures.has(path)) {
      throw new TypeError(`Release artifact signature observation is unused: ${path}`);
    }
  }
  artifacts.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));

  const metadataRecords = [];
  for (const metadataPath of input.updateMetadataPaths) {
    const file = await confinedRegularFile(releaseRoot, metadataPath);
    const metadata = await stat(file.exact);
    assertReleaseFileSize("update_metadata", metadata.size);
    metadataRecords.push({
      bytes: metadata.size,
      path: file.path,
      sha256: await hashFile(file.exact),
    });
  }
  metadataRecords.sort((left, right) =>
    Buffer.compare(Buffer.from(left.path), Buffer.from(right.path))
  );
  if (new Set(metadataRecords.map(({ path }) => path)).size !== metadataRecords.length) {
    throw new TypeError("Release update metadata paths must be unique");
  }
  const updateMetadataSha256 = createHash("sha256")
    .update(canonicalJson(metadataRecords))
    .digest("hex");
  return releaseArtifactManifestV1Schema.parse({
    artifacts,
    candidate_sha: candidate.candidate_sha,
    channel: candidate.channel,
    inventory_sha256: inventorySha256,
    runtime_target: runtimeTarget,
    schema_version: 1,
    update_metadata_sha256: updateMetadataSha256,
    version: candidate.version,
  });
}

export async function writeReleaseArtifactManifest(path, manifest) {
  const parsed = releaseArtifactManifestV1Schema.parse(manifest);
  await writeCanonicalJsonAtomic(path, parsed, {
    prefix: ".onepix-release-artifact-",
  });
}
