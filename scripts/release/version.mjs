import { execFile } from "node:child_process";
import {
  chmod,
  lstat,
  readFile,
  rename as renameFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

import {
  releaseChannelSchema,
  releaseVersionMatchesChannel,
  releaseVersionSchema,
} from "@onepix/release/identity";

const execFileAsync = promisify(execFile);

function packagePaths(repositoryRoot) {
  return [
    join(repositoryRoot, "package.json"),
    join(repositoryRoot, "apps", "desktop", "package.json"),
  ];
}

async function readPackage(path, expectedName) {
  const bytes = await readFile(path, "utf8");
  let manifest;
  try {
    manifest = JSON.parse(bytes);
  } catch {
    throw new TypeError(`Release package JSON is invalid: ${path}`);
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    manifest.name !== expectedName
  ) {
    throw new TypeError(`Release package identity is invalid: ${path}`);
  }
  const version = releaseVersionSchema.parse(manifest.version);
  return { bytes, manifest, path, version };
}

function validateRequestedVersion(version, channel) {
  const parsedChannel = releaseChannelSchema.parse(channel);
  const parsedVersion = releaseVersionSchema.parse(version);
  if (!releaseVersionMatchesChannel(parsedVersion, parsedChannel)) {
    throw new TypeError(
      `Release version ${parsedVersion} does not belong to the ${parsedChannel} channel`,
    );
  }
  return { channel: parsedChannel, version: parsedVersion };
}

async function readPackages(repositoryRoot) {
  const root = resolve(repositoryRoot);
  const [rootPath, desktopPath] = packagePaths(root);
  const [rootPackage, desktopPackage] = await Promise.all([
    readPackage(rootPath, "onepix"),
    readPackage(desktopPath, "@onepix/desktop"),
  ]);
  if (rootPackage.version !== desktopPackage.version) {
    throw new TypeError("Release root and desktop versions differ");
  }
  return { desktopPackage, rootPackage };
}

export async function inspectReleaseWorktree(repositoryRoot) {
  const { stdout } = await execFileAsync(
    "git",
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    { cwd: repositoryRoot, encoding: "buffer", maxBuffer: 1024 * 1024 },
  );
  return stdout.length === 0;
}

export async function readCurrentReleaseVersionState(input) {
  const { channel } = validateRequestedVersion(
    input.channel === "rc" ? "0.0.0-rc.1" : "0.0.0",
    input.channel,
  );
  const { rootPackage } = await readPackages(input.repositoryRoot);
  if (!releaseVersionMatchesChannel(rootPackage.version, channel)) {
    throw new TypeError(
      `Current release version ${rootPackage.version} does not belong to the ${channel} channel`,
    );
  }
  return Object.freeze({ channel, version: rootPackage.version });
}

export async function readReleaseVersionState(input) {
  const requested = validateRequestedVersion(input.version, input.channel);
  const current = await readCurrentReleaseVersionState({
    channel: requested.channel,
    repositoryRoot: input.repositoryRoot,
  });
  if (current.version !== requested.version) {
    throw new TypeError(
      `Release package version ${current.version} does not match requested ${requested.version}`,
    );
  }
  return current;
}

async function stagePackageVersion(record, version) {
  const updated = { ...record.manifest, version };
  const temporary = join(
    dirname(record.path),
    `.onepix-release-version-${basename(record.path)}-${process.pid}-${randomUUID()}.tmp`,
  );
  const mode = (await lstat(record.path)).mode & 0o777;
  await writeFile(temporary, `${JSON.stringify(updated, null, 2)}\n`, {
    flag: "wx",
    mode,
  });
  await chmod(temporary, mode);
  return temporary;
}

async function restorePackage(path, bytes, rename) {
  const temporary = join(
    dirname(path),
    `.onepix-release-version-restore-${basename(path)}-${process.pid}-${randomUUID()}.tmp`,
  );
  const mode = (await lstat(path).catch(() => ({ mode: 0o644 }))).mode & 0o777;
  await writeFile(temporary, bytes, { flag: "wx", mode });
  await rename(temporary, path);
}

export async function writeReleaseVersion(input, dependencies = {}) {
  const requested = validateRequestedVersion(input.version, input.channel);
  const root = resolve(input.repositoryRoot);
  const inspectClean = dependencies.inspectClean ?? inspectReleaseWorktree;
  if (!await inspectClean(root)) {
    throw new TypeError("Release version write requires a clean worktree");
  }
  const { desktopPackage, rootPackage } = await readPackages(root);
  const rename = dependencies.rename ?? renameFile;
  const rootTemporary = await stagePackageVersion(rootPackage, requested.version);
  let desktopTemporary;
  let rootReplaced = false;
  let desktopReplaced = false;
  try {
    desktopTemporary = await stagePackageVersion(desktopPackage, requested.version);
    await rename(rootTemporary, rootPackage.path);
    rootReplaced = true;
    await rename(desktopTemporary, desktopPackage.path);
    desktopReplaced = true;
  } catch (error) {
    if (rootReplaced) {
      await restorePackage(rootPackage.path, rootPackage.bytes, rename);
    }
    if (desktopReplaced) {
      await restorePackage(desktopPackage.path, desktopPackage.bytes, rename);
    }
    throw error;
  } finally {
    await Promise.all([
      rm(rootTemporary, { force: true }),
      desktopTemporary === undefined
        ? Promise.resolve()
        : rm(desktopTemporary, { force: true }),
    ]);
  }
  return Object.freeze(requested);
}

export function parseVersionArgs(args) {
  const values = args[0] === "--" ? args.slice(1) : args;
  if (
    values.length !== 3 ||
    (values[2] !== "--check" && values[2] !== "--write")
  ) {
    throw new TypeError(
      "Usage: pnpm release:version -- <version> <rc|stable> <--check|--write>",
    );
  }
  return {
    channel: values[1],
    mode: values[2],
    version: values[0],
  };
}

export async function runVersionCli(args, options = {}) {
  const parsed = parseVersionArgs(args);
  const input = {
    channel: parsed.channel,
    repositoryRoot: options.repositoryRoot ?? process.cwd(),
    version: parsed.version,
  };
  return parsed.mode === "--check"
    ? readReleaseVersionState(input)
    : writeReleaseVersion(input);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runVersionCli(process.argv.slice(2)).then((state) => {
    process.stdout.write(`RELEASE_VERSION_OK version=${state.version} channel=${state.channel}\n`);
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
