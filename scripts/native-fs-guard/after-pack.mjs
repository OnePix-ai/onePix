import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, open, readdir, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  NATIVE_FS_GUARD_MANIFEST_NAME,
  canonicalNativeFsGuardManifest,
  createNativeFsGuardTargetManifest,
  loadNativeFsGuardPolicy,
  nativeFsGuardRepositoryRoot,
  nativeFsGuardTargetConfiguration,
} from "./manifest.mjs";

const maximumSigningOutputBytes = 64 * 1024;
const maximumSigningMilliseconds = 60_000;

function fail(message) {
  throw new TypeError(`Native filesystem guard afterPack ${message}`);
}

function runtimeTarget(context) {
  const arch = context.arch === 1 ? "x64" : context.arch === 3 ? "arm64" : undefined;
  if (context.electronPlatformName === "darwin" && arch !== undefined) return `darwin-${arch}`;
  if (context.electronPlatformName === "win32" && arch === "x64") return "win32-x64";
  if (context.electronPlatformName === "linux" && arch === "x64") return "linux-x64";
  fail("target is unsupported");
}

function resourceDirectory(context) {
  if (context.electronPlatformName === "darwin") {
    const product = context.packager?.appInfo?.productFilename;
    if (typeof product !== "string" || product.length === 0 || product.includes("/") ||
        product.includes("\\") || product.includes("\0")) {
      fail("macOS product name is invalid");
    }
    return join(
      context.appOutDir,
      `${product}.app`,
      "Contents/Resources/native/onepix-fs-guard",
    );
  }
  return join(context.appOutDir, "resources/native/onepix-fs-guard");
}

async function readExactRegularFile(path, maximumBytes, label) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n ||
      before.size <= 0n || before.size > BigInt(maximumBytes)) {
    fail(`${label} is not a bounded single-link regular file`);
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
        opened.mode !== before.mode || opened.size !== before.size || opened.nlink !== 1n) {
      fail(`${label} identity changed`);
    }
    const bytes = Buffer.allocUnsafe(Number(opened.size));
    let offset = 0;
    while (offset < bytes.byteLength) {
      const result = await handle.read(bytes, offset, bytes.byteLength - offset, offset);
      if (result.bytesRead <= 0) fail(`${label} read was truncated`);
      offset += result.bytesRead;
    }
    if ((await handle.read(Buffer.allocUnsafe(1), 0, 1, offset)).bytesRead !== 0) {
      fail(`${label} grew while it was read`);
    }
    const after = await handle.stat({ bigint: true });
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.mode !== opened.mode ||
        after.size !== opened.size || after.nlink !== 1n) {
      fail(`${label} identity changed`);
    }
    return bytes;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function assertSafeResourceDirectory(appOutDir, directory) {
  const root = resolve(appOutDir);
  const target = resolve(directory);
  const child = relative(root, target);
  if (child === "" || child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) {
    fail("resource directory escapes app output");
  }
  let current = root;
  const rootMetadata = await lstat(current);
  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    fail("app output is linked or not a directory");
  }
  for (const segment of child.split(sep)) {
    current = join(current, segment);
    const metadata = await lstat(current);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      fail("resource path contains a link or non-directory component");
    }
  }
}

async function writeAtomic(path, bytes) {
  const temporary = join(dirname(path), `.onepix-native-manifest-${randomUUID()}`);
  let handle;
  try {
    handle = await open(
      temporary,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o400,
    );
    await handle.writeFile(bytes);
    await handle.chmod(0o400);
    const metadata = await handle.stat({ bigint: true });
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1n ||
        metadata.size !== BigInt(Buffer.byteLength(bytes))) {
      fail("temporary manifest is invalid");
    }
    await handle.close();
    handle = undefined;
    await rename(temporary, path);
  } finally {
    await handle?.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
}

function runCodesign(helperPath, identity) {
  if (typeof identity !== "string" || identity.length === 0 || identity.length > 512 ||
      identity.includes("\0") || identity.includes("\n") || identity.includes("\r")) {
    fail("macOS signing identity is invalid");
  }
  return new Promise((resolveRun, reject) => {
    const child = spawn("/usr/bin/codesign", [
      "--force",
      "--options", "runtime",
      "--timestamp",
      "--sign", identity,
      helperPath,
    ], {
      detached: false,
      env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8", PATH: "/usr/bin:/bin" },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let bytes = 0;
    let spawned = false;
    let unsafeLifecycle = false;
    let settled = false;
    const output = [];
    const requestTermination = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Retain ownership until the process reports its actual exit.
      }
    };
    const collect = (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maximumSigningOutputBytes) {
        unsafeLifecycle = true;
        requestTermination();
      } else output.push(Buffer.from(chunk));
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("spawn", () => { spawned = true; });
    child.on("error", () => {
      if (settled) return;
      if (!spawned) {
        settled = true;
        reject(new TypeError("Native filesystem guard codesign did not spawn"));
        return;
      }
      unsafeLifecycle = true;
      requestTermination();
    });
    const timeout = setTimeout(() => {
      unsafeLifecycle = true;
      requestTermination();
    }, maximumSigningMilliseconds);
    timeout.unref();
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (unsafeLifecycle || code !== 0 || signal !== null) {
        reject(new TypeError(
          `Native filesystem guard codesign failed: ${Buffer.concat(output).toString("utf8").slice(0, 4096)}`,
        ));
      } else resolveRun();
    });
  });
}

export async function finalizePackagedNativeFsGuard(context, dependencies = {}) {
  const target = runtimeTarget(context);
  const policy = await loadNativeFsGuardPolicy(nativeFsGuardRepositoryRoot());
  const configuration = nativeFsGuardTargetConfiguration(policy, target);
  const directory = resourceDirectory(context);
  await assertSafeResourceDirectory(context.appOutDir, directory);
  const inventory = (await readdir(directory)).sort();
  const expected = [NATIVE_FS_GUARD_MANIFEST_NAME, configuration.binary_name].sort();
  if (inventory.join("\n") !== expected.join("\n")) fail("resource inventory is invalid");
  const helperPath = join(directory, configuration.binary_name);
  const manifestPath = join(directory, NATIVE_FS_GUARD_MANIFEST_NAME);
  await Promise.all([
    readExactRegularFile(helperPath, policy.maximum_binary_bytes, "copied helper"),
    readExactRegularFile(manifestPath, 128 * 1024, "copied manifest"),
  ]);
  if (target.startsWith("darwin-")) {
    const identity = context.packager?.platformSpecificBuildOptions?.identity;
    const shouldSign = dependencies.signMacHelper !== undefined || identity !== null;
    if (shouldSign) {
      await chmod(helperPath, 0o700);
      try {
        if (dependencies.signMacHelper !== undefined) {
          await dependencies.signMacHelper(helperPath);
        } else {
          await runCodesign(helperPath, identity);
        }
      } finally {
        await chmod(helperPath, policy.posix_executable_mode);
      }
    }
  }
  const helperBytes = await readExactRegularFile(
    helperPath,
    policy.maximum_binary_bytes,
    "final helper",
  );
  const manifest = createNativeFsGuardTargetManifest(policy, target, helperBytes);
  const manifestBytes = Buffer.from(canonicalNativeFsGuardManifest(manifest));
  const copiedManifestBytes = await readExactRegularFile(manifestPath, 128 * 1024, "copied manifest");
  if (!copiedManifestBytes.equals(manifestBytes)) {
    await writeAtomic(manifestPath, manifestBytes);
  }
  return Object.freeze({ helperPath, manifestPath, target });
}

export default finalizePackagedNativeFsGuard;
