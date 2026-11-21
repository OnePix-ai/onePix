import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, open, readdir, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const previewVersions = new Set(["0.1.0-rc.4", "0.1.0-rc.5"]);
const targets = [
  { target: "darwin-arm64", platform: "mac-arm64", extensions: ["dmg", "zip"] },
  { target: "darwin-x64", platform: "mac-x64", extensions: ["dmg", "zip"] },
  { target: "win32-x64", platform: "win-x64", extensions: ["exe"] },
];
const buildInfoName = "BUILD-INFO.json";
const checksumsName = "SHA256SUMS.txt";
const metadataLimit = 64 * 1024;
const installerLimit = 1024 * 1024 * 1024;
const sha256Pattern = /^[0-9a-f]{64}$/u;

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function artifactName(version, target, revision) {
  return `onepix-${version}-${target}-unsigned-${revision}`;
}

function inside(parent, path) {
  const child = relative(parent, path);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

async function physicalDirectory(path, label) {
  invariant((await lstat(path)).isDirectory(), `${label} must be a physical directory`);
  return realpath(path);
}

async function exactEntries(path, expected, label) {
  const actual = (await readdir(path)).sort();
  invariant(actual.join("\n") === [...expected].sort().join("\n"), `${label} contains an unexpected file inventory`);
}

function sameFile(expected, actual) {
  return ["dev", "ino", "mode", "size", "mtimeNs", "ctimeNs", "nlink"]
    .every(key => expected[key] === actual[key]);
}

async function hashFile(path, limit, { collect = false } = {}) {
  const metadata = await lstat(path, { bigint: true });
  invariant(metadata.isFile() && metadata.nlink === 1n && metadata.size > 0n &&
    metadata.size <= BigInt(limit) && await realpath(path) === path,
    `${path} must be a bounded, single-link file within its physical directory`);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    invariant(sameFile(metadata, await handle.stat({ bigint: true })), `${path} changed while opening`);
    const hash = createHash("sha256");
    const body = [];
    let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false, end: Number(metadata.size) - 1 })) {
      bytes += chunk.length;
      hash.update(chunk);
      if (collect) body.push(chunk);
    }
    invariant(bytes === Number(metadata.size) &&
      sameFile(metadata, await handle.stat({ bigint: true })) &&
      sameFile(metadata, await lstat(path, { bigint: true })) &&
      await realpath(path) === path, `${path} changed while hashing`);
    return { bytes, sha256: hash.digest("hex"), body: collect ? Buffer.concat(body) : undefined, metadata };
  } finally {
    await handle.close();
  }
}

async function verifyTarget(root, version, revision, { target, platform, extensions }) {
  const directory = join(root, artifactName(version, target, revision));
  invariant(await physicalDirectory(directory, target) === directory, `${target} artifact leaves the download root`);
  const names = extensions.map(extension => `onePix-${version}-${platform}-unsigned.${extension}`);
  await exactEntries(directory, [...names, buildInfoName, checksumsName], target);

  const infoPath = join(directory, buildInfoName);
  const info = await hashFile(infoPath, metadataLimit, { collect: true });
  const build = JSON.parse(info.body.toString("utf8"));
  invariant(Array.isArray(build?.assets) && build.assets.length === names.length, `${target} has unexpected assets`);
  const assets = names.map((name, index) => {
    const declared = build.assets[index];
    invariant(declared?.name === name && Number.isSafeInteger(declared.bytes) && declared.bytes > 0 &&
      declared.bytes <= installerLimit && typeof declared.sha256 === "string" && sha256Pattern.test(declared.sha256),
      `${target} has invalid metadata for ${name}`);
    return { name, bytes: declared.bytes, sha256: declared.sha256 };
  });
  const expectedBuildInfo = {
    schema_version: 1,
    unsigned_test_package: true,
    developer_signed: false,
    notarized: false,
    source_commit: revision,
    version,
    target,
    assets,
  };
  invariant(info.body.equals(Buffer.from(`${JSON.stringify(expectedBuildInfo, null, 2)}\n`)),
    `${target} build information differs from the expected schema, candidate or platform`);
  const checksums = await hashFile(join(directory, checksumsName), metadataLimit, { collect: true });
  const expectedChecksums = [...assets, { name: buildInfoName, sha256: info.sha256 }]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(({ name, sha256 }) => `${sha256}  ${name}\n`)
    .join("");
  invariant(checksums.body.equals(Buffer.from(expectedChecksums)), `${target} has invalid checksums`);

  const verifiedAssets = [];
  for (const asset of assets) {
    const source = join(directory, asset.name);
    const observed = await hashFile(source, installerLimit);
    invariant(observed.bytes === asset.bytes && observed.sha256 === asset.sha256, `${target} hash or size mismatch for ${asset.name}`);
    verifiedAssets.push({ ...asset, source });
  }
  return {
    target,
    verifiedAssets,
    releaseFiles: [
      verifiedAssets[0],
      { name: `BUILD-INFO.${target}.json`, bytes: info.bytes, sha256: info.sha256, source: infoPath },
    ],
  };
}

async function stageRelease(stage, releaseFiles) {
  const created = [];
  try {
    for (const { source, name, sha256, bytes } of releaseFiles) {
      const destination = join(stage, name);
      await copyFile(source, destination, constants.COPYFILE_EXCL);
      const metadata = await lstat(destination, { bigint: true });
      created.push({ destination, metadata });
      const observed = await hashFile(destination, bytes);
      invariant(observed.bytes === bytes && observed.sha256 === sha256, `staged bytes differ for ${name}`);
    }
    await exactEntries(stage, releaseFiles.map(({ name }) => name), "staging directory");
  } catch (error) {
    const cleanup = await Promise.allSettled(created.map(async ({ destination, metadata }) => {
      if (sameFile(metadata, await lstat(destination, { bigint: true }))) await unlink(destination);
    }));
    if (cleanup.some(result => result.status === "rejected")) {
      throw new Error("staging did not finish and cleanup needs inspection", { cause: error });
    }
    throw error;
  }
}

async function main(args) {
  invariant(args.length === 5, "Usage: node scripts/release/verify-private-preview-assets.mjs <version> <run-id> <full-source-sha> <run-download-root> <empty-stage>");
  const [version, runIdText, revision, downloadPath, stagePath] = args;
  invariant(previewVersions.has(version), "private preview version must be 0.1.0-rc.4 or 0.1.0-rc.5");
  const runId = Number(runIdText);
  invariant(/^[1-9][0-9]*$/u.test(runIdText) && Number.isSafeInteger(runId), "run ID must be a valid GitHub run number");
  invariant(/^[0-9a-f]{40}$/u.test(revision), "source SHA must be a full lowercase Git commit SHA");
  const downloads = await physicalDirectory(resolve(downloadPath), "download root");
  const stage = await physicalDirectory(resolve(stagePath), "staging directory");
  invariant(!inside(downloads, stage) && !inside(stage, downloads), "downloads and stage must be separate directories");
  await exactEntries(stage, [], "staging directory");
  await exactEntries(downloads, targets.map(({ target }) => artifactName(version, target, revision)), "artifact root");
  const verified = [];
  for (const target of targets) verified.push(await verifyTarget(downloads, version, revision, target));
  const releaseFiles = verified.flatMap(result => result.releaseFiles);
  await stageRelease(stage, releaseFiles);
  const describe = ({ name, bytes, sha256 }) => ({ name, bytes, sha256 });
  console.log(JSON.stringify({
    expected_run_id: runId,
    source_commit: revision,
    version,
    verified: verified.map(({ target, verifiedAssets }) => ({
      target,
      files: verifiedAssets.map(describe),
    })),
    staged: releaseFiles.map(describe),
  }, null, 2));
}

main(process.argv.slice(2)).catch(error => {
  console.error(`onePix RC verification failed: ${error.message}`);
  process.exitCode = 1;
});
