import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { readReleaseVersionState } from "./version.mjs";

const execFileAsync = promisify(execFile);
const targets = new Set(["darwin-x64", "darwin-arm64", "win32-x64"]);

function fail(message) {
  throw new TypeError(`Unsigned TEST artifacts ${message}`);
}

async function readHead(repositoryRoot) {
  const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 4096,
    timeout: 10_000,
  });
  const head = stdout.trim();
  if (!/^[a-f0-9]{40}$/u.test(head)) fail("git HEAD is not a full commit SHA");
  return head;
}

function sameFile(before, after) {
  return ["dev", "ino", "size", "mtimeNs", "ctimeNs", "nlink"].every(key => before[key] === after[key]);
}

async function regularFile(path) {
  const metadata = await lstat(path, { bigint: true });
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1n || metadata.size <= 0n) {
    fail("installer must be a nonempty single-link regular file without a symlink");
  }
  if (metadata.size > BigInt(Number.MAX_SAFE_INTEGER)) fail("installer size is unsafe");
  return metadata;
}

async function hashRegularFile(path, expected) {
  const before = await regularFile(path);
  if (expected !== undefined && !sameFile(expected, before)) fail("installer changed before hashing");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!sameFile(before, await handle.stat({ bigint: true }))) fail("installer changed while opening");
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      bytes += chunk.length;
      if (bytes > Number(before.size)) fail("installer changed while hashing");
      hash.update(chunk);
    }
    if (bytes !== Number(before.size) || !sameFile(before, await handle.stat({ bigint: true })) ||
        !sameFile(before, await regularFile(path))) fail("installer changed while hashing");
    return { bytes, sha256: hash.digest("hex") };
  } finally {
    await handle.close();
  }
}

async function assertPhysicalReleaseRoot(repositoryRoot) {
  let path = repositoryRoot;
  for (const component of ["release", "rc-test"]) {
    path = join(path, component);
    const metadata = await lstat(path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) fail("release path must be a physical directory without a symlink");
  }
  return path;
}

async function assertInstallerInventory(releaseRoot, expectedNames) {
  const names = (await readdir(releaseRoot)).filter(name => /\.(?:dmg|zip|exe)$/iu.test(name)).sort();
  if (names.join("\n") !== expectedNames.join("\n")) fail("installer inventory differs from this native target and version");
}

/** Stages development TEST artifacts only; this does not create trusted release evidence. */
export async function collectRcTestArtifacts(input) {
  const hostTarget = `${process.platform}-${process.arch}`;
  if (!targets.has(hostTarget) || input.target !== hostTarget) fail("target must match a supported native host");
  const repositoryRoot = await realpath(resolve(input.repositoryRoot));
  const channel = input.channel ?? "rc";
  const { version } = await readReleaseVersionState({ repositoryRoot, version: input.version, channel });
  const sourceCommit = await readHead(repositoryRoot);
  const releaseRoot = await assertPhysicalReleaseRoot(repositoryRoot);
  const platform = input.target.startsWith("darwin-") ? "mac" : "win";
  const arch = input.target === "darwin-arm64" ? "arm64" : "x64";
  const extensions = platform === "mac" ? ["dmg", "zip"] : ["exe"];
  const expectedNames = extensions.map(ext => `onePix-${version}-${platform}-${arch}-unsigned.${ext}`).sort();
  await assertInstallerInventory(releaseRoot, expectedNames);
  const sources = await Promise.all(expectedNames.map(async name => ({
    name,
    path: join(releaseRoot, name),
    metadata: await regularFile(join(releaseRoot, name)),
  })));
  const outputDirectory = join(releaseRoot, "installers");
  // Exclusive creation preserves every preexisting output, including symlinks.
  await mkdir(outputDirectory);
  const assets = [];
  for (const source of sources) {
    const original = await hashRegularFile(source.path, source.metadata);
    const destination = join(outputDirectory, source.name);
    await copyFile(source.path, destination, constants.COPYFILE_EXCL);
    const copied = await hashRegularFile(destination);
    if (!sameFile(source.metadata, await regularFile(source.path)) ||
        original.bytes !== copied.bytes || original.sha256 !== copied.sha256) {
      fail("installer changed during copy or destination digest differs");
    }
    assets.push({ name: source.name, ...copied });
  }
  await assertInstallerInventory(releaseRoot, expectedNames);
  await readReleaseVersionState({ repositoryRoot, version, channel });
  if (sourceCommit !== await readHead(repositoryRoot)) fail("git HEAD changed while staging");
  const info = {
    schema_version: 1,
    unsigned_test_package: true,
    developer_signed: false,
    notarized: false,
    source_commit: sourceCommit,
    version,
    target: input.target,
    assets,
  };
  const infoBytes = `${JSON.stringify(info, null, 2)}\n`;
  await writeFile(join(outputDirectory, "BUILD-INFO.json"), infoBytes, { flag: "wx" });
  const checksums = [
    ...assets,
    { name: "BUILD-INFO.json", sha256: createHash("sha256").update(infoBytes).digest("hex") },
  ].sort((left, right) => left.name.localeCompare(right.name));
  await writeFile(join(outputDirectory, "SHA256SUMS.txt"),
    `${checksums.map(asset => `${asset.sha256}  ${asset.name}`).join("\n")}\n`, { flag: "wx" });
  return Object.freeze({ outputDirectory, info });
}

function parseArguments(args) {
  const hasChannel = args.length === 6 && args[4] === "--channel";
  if ((!hasChannel && args.length !== 4) || args[0] !== "--target" || args[2] !== "--version") {
    fail("usage: node scripts/release/rc-test-artifacts.mjs --target <native-target> --version <version> [--channel rc|stable]");
  }
  return { repositoryRoot: process.cwd(), target: args[1], version: args[3], channel: args[5] ?? "rc" };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = parseArguments(process.argv.slice(2));
  collectRcTestArtifacts(input).then(({ info }) => {
    const marker = input.channel === "stable" ? "STABLE_TEST_ARTIFACTS_PASS" : "RC_TEST_ARTIFACTS_PASS";
    process.stdout.write(`${marker} target=${info.target} version=${info.version} assets=${info.assets.length}\n`);
  }).catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
