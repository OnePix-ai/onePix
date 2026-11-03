import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  NATIVE_FS_GUARD_CACHE_RELATIVE_PATH,
  NATIVE_FS_GUARD_MANIFEST_NAME,
  canonicalNativeFsGuardManifest,
  createNativeFsGuardTargetManifest,
  loadNativeFsGuardPolicy,
  nativeFsGuardRepositoryRoot,
  nativeFsGuardSourceSha256,
  nativeFsGuardTargetConfiguration,
} from "./manifest.mjs";

const maximumOutputBytes = 1024 * 1024;
const supportedRuntimeTargets = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "win32-x64",
]);

function fail(message) {
  throw new TypeError(`Native filesystem guard build ${message}`);
}

function minimalPath(toolPath) {
  return [dirname(toolPath), "/usr/local/bin", "/usr/bin", "/bin"].filter((value, index, all) =>
    all.indexOf(value) === index
  ).join(delimiter);
}

function nativeBuildEnvironment(target, rustcPath, environment = process.env) {
  const result = {
    CARGO_NET_OFFLINE: "true",
    CARGO_TERM_COLOR: "never",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PATH: minimalPath(rustcPath),
    RUSTC: rustcPath,
  };
  if (target !== "win32-x64") return Object.freeze(result);
  const required = ["PATH", "SystemRoot"];
  for (const name of required) {
    if (typeof environment[name] !== "string" || environment[name].length === 0) {
      fail(`reviewed Windows build environment ${name} is unavailable`);
    }
  }
  const windows = { ...result };
  for (const name of [
    "INCLUDE",
    "LIB",
    "LIBPATH",
    "PATH",
    "SystemRoot",
    "TEMP",
    "TMP",
    "VCToolsInstallDir",
    "WindowsSdkDir",
    "WindowsSDKVersion",
  ]) {
    if (typeof environment[name] === "string" && environment[name].length > 0) {
      windows[name] = environment[name];
    }
  }
  windows.PATH = `${dirname(rustcPath)}${delimiter}${windows.PATH}`;
  return Object.freeze(windows);
}

function reviewedToolBasename(tool, windows) {
  return windows ? `${tool}.exe` : tool;
}

export function nativeFsGuardBuildInvocation(policy, target, toolchain) {
  const configuration = nativeFsGuardTargetConfiguration(policy, target);
  const windows = target === "win32-x64";
  if (
    !isAbsolute(toolchain.cargoPath) ||
    basename(toolchain.cargoPath) !== reviewedToolBasename("cargo", windows) ||
    !isAbsolute(toolchain.rustcPath) ||
    basename(toolchain.rustcPath) !== reviewedToolBasename("rustc", windows)
  ) fail("toolchain path is invalid");
  return Object.freeze({
    args: Object.freeze([
      "build",
      "--locked",
      "--release",
      "--target",
      configuration.rust_triple,
    ]),
    command: toolchain.cargoPath,
    maximumOutputBytes,
    options: Object.freeze({
      cwd: join(nativeFsGuardRepositoryRoot(), "native/onepix-fs-guard"),
      env: Object.freeze({
        ...nativeBuildEnvironment(target, toolchain.rustcPath, toolchain.environment),
      }),
      shell: false,
      stdio: Object.freeze(["ignore", "pipe", "pipe"]),
    }),
  });
}

function runBounded(command, args, options, limit = maximumOutputBytes) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, options);
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let overflow = false;
    const collect = (chunks) => (chunk) => {
      bytes += chunk.byteLength;
      if (bytes > limit) {
        overflow = true;
        child.kill("SIGKILL");
      } else {
        chunks.push(Buffer.from(chunk));
      }
    };
    child.stdout?.on("data", collect(stdout));
    child.stderr?.on("data", collect(stderr));
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (overflow) reject(new TypeError("Native filesystem guard command output exceeded its bound"));
      else resolveRun({
        code: code ?? 1,
        signal,
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdout: Buffer.concat(stdout).toString("utf8"),
      });
    });
  });
}

async function rustupWhich(tool) {
  const result = await runBounded("rustup", ["which", "--toolchain", "1.85.1", tool], {
    env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8", PATH: process.env.PATH ?? "" },
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  }, 64 * 1024);
  const path = result.stdout.trim();
  const expectedName = reviewedToolBasename(tool, process.platform === "win32");
  if (result.code !== 0 || result.signal !== null || !isAbsolute(path) ||
      basename(path) !== expectedName) {
    fail(`pinned ${tool} is unavailable`);
  }
  const exact = await realpath(path);
  const metadata = await lstat(exact);
  if (!metadata.isFile()) fail(`pinned ${tool} is invalid`);
  return exact;
}

export async function resolvePinnedNativeFsGuardToolchain() {
  const [cargoPath, rustcPath] = await Promise.all([rustupWhich("cargo"), rustupWhich("rustc")]);
  const environment = {
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PATH: minimalPath(rustcPath),
    RUSTC: rustcPath,
  };
  const [cargo, rustc] = await Promise.all([
    runBounded(cargoPath, ["--version"], { env: environment, shell: false, stdio: ["ignore", "pipe", "pipe"] }, 4096),
    runBounded(rustcPath, ["--version"], { env: environment, shell: false, stdio: ["ignore", "pipe", "pipe"] }, 4096),
  ]);
  if (cargo.code !== 0 || !/^cargo 1\.85\.1\b/u.test(cargo.stdout) ||
      rustc.code !== 0 || !/^rustc 1\.85\.1\b/u.test(rustc.stdout)) {
    fail("toolchain is not exact Rust 1.85.1");
  }
  return Object.freeze({ cargoPath, rustcPath });
}

export function isSafeNativeFsGuardCacheDirectory(metadata, platform = process.platform) {
  // Windows exposes synthetic POSIX mode bits; verify-self checks the helper's ACL.
  return metadata.isDirectory() && !metadata.isSymbolicLink() &&
    (platform === "win32" || (metadata.mode & 0o022) === 0);
}

async function ensureSafeDirectoryChain(root, path) {
  const child = relative(root, path);
  if (child === "" || child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) {
    fail("cache path escapes repository");
  }
  let current = root;
  for (const segment of child.split(sep)) {
    current = join(current, segment);
    await mkdir(current, { mode: 0o700 }).catch((error) => {
      if (error?.code !== "EEXIST") throw error;
    });
    const metadata = await lstat(current);
    if (!isSafeNativeFsGuardCacheDirectory(metadata)) {
      fail("cache path contains an unsafe link or writable directory");
    }
  }
}

async function assertSafeExistingLeaf(path, label) {
  let metadata;
  try {
    metadata = await lstat(path, { bigint: true });
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1n) {
    fail(`${label} is linked or not a regular file`);
  }
}

async function readExactBuildFile(path, maximumBytes, label, { allowHardlinks = false } = {}) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink()) {
    fail(`${label} is not a regular file without a symlink`);
  }
  if (before.nlink < 1n || (!allowHardlinks && before.nlink !== 1n)) {
    fail(`${label} link count is invalid: ${before.nlink}`);
  }
  if (before.size <= 0n || before.size > BigInt(maximumBytes)) {
    fail(`${label} size is invalid: bytes=${before.size} maximum=${maximumBytes}`);
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
        opened.mode !== before.mode || opened.size !== before.size || opened.nlink !== before.nlink) {
      fail(`${label} identity changed while opening`);
    }
    const bytes = Buffer.allocUnsafe(Number(opened.size));
    let offset = 0;
    while (offset < bytes.byteLength) {
      const result = await handle.read(bytes, offset, bytes.byteLength - offset, offset);
      if (result.bytesRead <= 0) fail(`${label} read was truncated`);
      offset += result.bytesRead;
    }
    if ((await handle.read(Buffer.allocUnsafe(1), 0, 1, offset)).bytesRead !== 0) {
      fail(`${label} grew during read`);
    }
    const after = await handle.stat({ bigint: true });
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.mode !== opened.mode ||
        after.size !== opened.size || after.nlink !== opened.nlink) {
      fail(`${label} identity changed while reading`);
    }
    return bytes;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function writeAtomic(path, bytes, mode) {
  const temporary = join(dirname(path), `.onepix-native-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(
      temporary,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      mode,
    );
    await handle.writeFile(bytes);
    await handle.chmod(mode);
    const metadata = await handle.stat({ bigint: true });
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1n ||
        metadata.size !== BigInt(Buffer.byteLength(bytes))) {
      fail("temporary publication file is invalid");
    }
    await handle.close();
    handle = undefined;
    await rename(temporary, path);
  } finally {
    await handle?.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
}

export async function buildNativeFsGuard(input) {
  const repositoryRoot = resolve(input.repositoryRoot ?? nativeFsGuardRepositoryRoot());
  const policy = await loadNativeFsGuardPolicy(repositoryRoot);
  if (await nativeFsGuardSourceSha256(repositoryRoot, policy) !== policy.reviewed_source_sha256) {
    fail("reviewed source digest changed");
  }
  const configuration = nativeFsGuardTargetConfiguration(policy, input.target);
  const cache = join(repositoryRoot, NATIVE_FS_GUARD_CACHE_RELATIVE_PATH, input.target);
  await ensureSafeDirectoryChain(repositoryRoot, cache);
  const allowed = new Set([configuration.binary_name, NATIVE_FS_GUARD_MANIFEST_NAME]);
  const unexpected = (await readdir(cache)).filter((name) => !allowed.has(name));
  if (unexpected.length > 0) fail("cache contains unexpected files");
  const binaryPath = join(cache, configuration.binary_name);
  const manifestPath = join(cache, NATIVE_FS_GUARD_MANIFEST_NAME);
  await Promise.all([
    assertSafeExistingLeaf(binaryPath, "cache binary"),
    assertSafeExistingLeaf(manifestPath, "cache manifest"),
  ]);
  const toolchain = input.toolchain ?? await resolvePinnedNativeFsGuardToolchain();
  const baseInvocation = nativeFsGuardBuildInvocation(policy, input.target, toolchain);
  const invocation = {
    ...baseInvocation,
    options: { ...baseInvocation.options, cwd: join(repositoryRoot, "native/onepix-fs-guard") },
  };
  const result = await runBounded(
    invocation.command,
    invocation.args,
    invocation.options,
    invocation.maximumOutputBytes,
  );
  if (result.code !== 0 || result.signal !== null) {
    fail(`cargo failed (${result.code}): ${result.stderr.slice(0, 4096)}`);
  }
  const builtPath = join(
    repositoryRoot,
    "native/onepix-fs-guard/target",
    configuration.rust_triple,
    "release",
    configuration.binary_name,
  );
  // Cargo can hardlink this output to its deps artifact; publish an independent byte copy.
  const builtBytes = await readExactBuildFile(
    builtPath,
    policy.maximum_binary_bytes,
    "cargo output",
    { allowHardlinks: true },
  );
  await ensureSafeDirectoryChain(repositoryRoot, cache);
  await Promise.all([
    assertSafeExistingLeaf(binaryPath, "cache binary"),
    assertSafeExistingLeaf(manifestPath, "cache manifest"),
  ]);
  await writeAtomic(binaryPath, builtBytes, policy.posix_executable_mode);
  const binaryBytes = await readExactBuildFile(
    binaryPath,
    policy.maximum_binary_bytes,
    "published cache binary",
  );
  const manifest = createNativeFsGuardTargetManifest(policy, input.target, binaryBytes);
  await writeAtomic(manifestPath, canonicalNativeFsGuardManifest(manifest), 0o400);
  const inventory = (await readdir(cache)).sort();
  if (inventory.join("\n") !== [NATIVE_FS_GUARD_MANIFEST_NAME, configuration.binary_name].sort().join("\n")) {
    fail("cache inventory is invalid");
  }
  return Object.freeze({ binaryPath, manifest, manifestPath, target: input.target });
}

export function parseNativeFsGuardBuildCli(
  args,
  runtime = { arch: process.arch, platform: process.platform },
) {
  const values = args.filter((value) => value !== "--");
  const target = values.length === 1 && values[0] === "--host"
    ? `${runtime.platform}-${runtime.arch}`
    : values.length === 2 && values[0] === "--target"
    ? values[1]
    : undefined;
  if (typeof target !== "string" || !supportedRuntimeTargets.has(target)) {
    fail("target is unsupported; use --host or --target <runtime-target>");
  }
  return target;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildNativeFsGuard({ target: parseNativeFsGuardBuildCli(process.argv.slice(2)) }).then((result) => {
    process.stdout.write(`NATIVE_FS_GUARD_BUILD_PASS target=${result.target}\n`);
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
