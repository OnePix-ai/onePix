import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

export const NATIVE_FS_GUARD_POLICY_RELATIVE_PATH =
  "resources/native/onepix-fs-guard/policy.json";
export const NATIVE_FS_GUARD_CACHE_RELATIVE_PATH = ".cache/native-fs-guard";
export const NATIVE_FS_GUARD_MANIFEST_NAME = "manifest.json";
export const NATIVE_FS_GUARD_RESOURCE_ROOT = "native/onepix-fs-guard";

const moduleRepositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const digestPattern = /^[a-f0-9]{64}$/u;
const targetPattern = /^(?:darwin-(?:arm64|x64)|linux-x64|win32-x64)$/u;

function fail(message) {
  throw new TypeError(`Native filesystem guard ${message}`);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys) {
  return plainRecord(value) &&
    Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function contained(root, path) {
  const child = relative(root, path);
  return child !== "" && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

async function assertNoSymlinkComponents(root, path, label) {
  const child = relative(root, path);
  if (child === "" || child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) {
    fail(`${label} path escapes repository`);
  }
  const segments = child.split(sep);
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    const metadata = await lstat(current);
    if (metadata.isSymbolicLink() || (index < segments.length - 1 && !metadata.isDirectory())) {
      fail(`${label} path contains an unsafe link or non-directory ancestor`);
    }
  }
}

function validateSourcePath(path) {
  return typeof path === "string" &&
    path.startsWith("native/onepix-fs-guard/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

function parsePolicy(value) {
  if (!exactKeys(value, [
    "binary_version",
    "maximum_binary_bytes",
    "posix_executable_mode",
    "protocol_version",
    "reviewed_source_sha256",
    "rust_toolchain",
    "schema_version",
    "source_files",
    "target_manifest_schema_version",
    "targets",
  ])) fail("policy shape is invalid");
  if (
    value.schema_version !== 1 ||
    value.target_manifest_schema_version !== 1 ||
    value.binary_version !== "0.1.0" ||
    value.protocol_version !== "2.0" ||
    value.rust_toolchain !== "1.85.1" ||
    value.posix_executable_mode !== 320 ||
    !Number.isSafeInteger(value.maximum_binary_bytes) ||
    value.maximum_binary_bytes <= 0 ||
    value.maximum_binary_bytes > 16 * 1024 * 1024 ||
    !digestPattern.test(value.reviewed_source_sha256) ||
    !Array.isArray(value.source_files) ||
    value.source_files.length === 0 ||
    value.source_files.some((path) => !validateSourcePath(path)) ||
    [...value.source_files].sort().join("\n") !== value.source_files.join("\n") ||
    new Set(value.source_files).size !== value.source_files.length ||
    !exactKeys(value.targets, ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"])
  ) fail("policy is invalid");
  const expectedTargets = {
    "darwin-arm64": ["onepix-fs-guard", "aarch64-apple-darwin"],
    "darwin-x64": ["onepix-fs-guard", "x86_64-apple-darwin"],
    "linux-x64": ["onepix-fs-guard", "x86_64-unknown-linux-gnu"],
    "win32-x64": ["onepix-fs-guard.exe", "x86_64-pc-windows-msvc"],
  };
  for (const [target, [binaryName, rustTriple]] of Object.entries(expectedTargets)) {
    const configuration = value.targets[target];
    if (
      !exactKeys(configuration, ["binary_name", "rust_triple"]) ||
      configuration.binary_name !== binaryName ||
      configuration.rust_triple !== rustTriple
    ) fail(`policy target ${target} is invalid`);
  }
  return Object.freeze({
    ...value,
    source_files: Object.freeze([...value.source_files]),
    targets: Object.freeze(Object.fromEntries(Object.entries(value.targets).map(([target, config]) => [
      target,
      Object.freeze({ ...config }),
    ]))),
  });
}

export async function loadNativeFsGuardPolicy(repositoryRoot = moduleRepositoryRoot) {
  const root = resolve(repositoryRoot);
  const path = resolve(root, NATIVE_FS_GUARD_POLICY_RELATIVE_PATH);
  if (!contained(root, path)) fail("policy path escapes repository");
  const metadata = await lstat(path, { bigint: true });
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1n ||
      metadata.size <= 0n || metadata.size > 128n * 1024n) {
    fail("policy file is invalid");
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let source;
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== metadata.dev || opened.ino !== metadata.ino ||
        opened.mode !== metadata.mode || opened.size !== metadata.size || opened.nlink !== 1n) {
      fail("policy identity changed");
    }
    const bytes = Buffer.allocUnsafe(Number(opened.size));
    let offset = 0;
    while (offset < bytes.byteLength) {
      const result = await handle.read(bytes, offset, bytes.byteLength - offset, offset);
      if (result.bytesRead <= 0) fail("policy read was truncated");
      offset += result.bytesRead;
    }
    if ((await handle.read(Buffer.allocUnsafe(1), 0, 1, offset)).bytesRead !== 0) {
      fail("policy grew during read");
    }
    const after = await handle.stat({ bigint: true });
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.mode !== opened.mode ||
        after.size !== opened.size || after.nlink !== 1n) {
      fail("policy identity changed");
    }
    source = bytes.toString("utf8");
  } finally {
    await handle.close().catch(() => undefined);
  }
  let value;
  try {
    value = parseWithoutDuplicateKeys(source, false);
  } catch {
    fail("policy JSON is invalid");
  }
  const policy = parsePolicy(value);
  if (source !== `${JSON.stringify(value)}\n`) fail("policy is not canonical JSON");
  return policy;
}

export function nativeFsGuardTargetConfiguration(policy, target) {
  if (!targetPattern.test(target) || !Object.hasOwn(policy.targets, target)) {
    fail("target is unsupported");
  }
  return policy.targets[target];
}

export async function nativeFsGuardSourceSha256(repositoryRoot, policy) {
  const root = resolve(repositoryRoot);
  const hash = createHash("sha256");
  for (const sourcePath of policy.source_files) {
    const path = resolve(root, sourcePath);
    if (!contained(root, path)) fail("source path escapes repository");
    await assertNoSymlinkComponents(root, path, "reviewed source");
    const metadata = await lstat(path, { bigint: true });
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1n ||
        metadata.size <= 0n || metadata.size > 8n * 1024n * 1024n) {
      fail(`reviewed source is invalid: ${sourcePath}`);
    }
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.dev !== metadata.dev || opened.ino !== metadata.ino ||
          opened.mode !== metadata.mode || opened.size !== metadata.size || opened.nlink !== 1n) {
        fail(`reviewed source identity changed: ${sourcePath}`);
      }
      hash.update(sourcePath, "utf8");
      hash.update("\0");
      hash.update(String(opened.size), "ascii");
      hash.update("\0");
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, Number(opened.size)));
      let offset = 0;
      while (offset < Number(opened.size)) {
        const result = await handle.read(
          chunk,
          0,
          Math.min(chunk.byteLength, Number(opened.size) - offset),
          offset,
        );
        if (result.bytesRead <= 0) fail(`reviewed source read was truncated: ${sourcePath}`);
        hash.update(chunk.subarray(0, result.bytesRead));
        offset += result.bytesRead;
      }
      if ((await handle.read(Buffer.allocUnsafe(1), 0, 1, offset)).bytesRead !== 0) {
        fail(`reviewed source grew while it was read: ${sourcePath}`);
      }
      const after = await handle.stat({ bigint: true });
      if (after.dev !== opened.dev || after.ino !== opened.ino || after.mode !== opened.mode ||
          after.size !== opened.size || after.nlink !== 1n) {
        fail(`reviewed source identity changed: ${sourcePath}`);
      }
      hash.update("\0");
    } finally {
      await handle.close().catch(() => undefined);
    }
  }
  return hash.digest("hex");
}

export function createNativeFsGuardTargetManifest(policy, target, binaryBytes) {
  const configuration = nativeFsGuardTargetConfiguration(policy, target);
  if (!Buffer.isBuffer(binaryBytes) || binaryBytes.byteLength <= 0 ||
      binaryBytes.byteLength > policy.maximum_binary_bytes) {
    fail("binary exceeds its reviewed size budget");
  }
  return Object.freeze({
    schema_version: policy.target_manifest_schema_version,
    targets: Object.freeze([Object.freeze({
      binary_version: policy.binary_version,
      byte_size: binaryBytes.byteLength,
      path: `${NATIVE_FS_GUARD_RESOURCE_ROOT}/${configuration.binary_name}`,
      protocol_version: policy.protocol_version,
      sha256: createHash("sha256").update(binaryBytes).digest("hex"),
      target,
    })]),
  });
}

export function canonicalNativeFsGuardManifest(manifest) {
  if (
    !exactKeys(manifest, ["schema_version", "targets"]) ||
    manifest.schema_version !== 1 ||
    !Array.isArray(manifest.targets) ||
    manifest.targets.length !== 1
  ) fail("target manifest is invalid");
  const record = manifest.targets[0];
  if (
    !exactKeys(record, [
      "binary_version",
      "byte_size",
      "path",
      "protocol_version",
      "sha256",
      "target",
    ]) ||
    record.binary_version !== "0.1.0" ||
    !Number.isSafeInteger(record.byte_size) || record.byte_size <= 0 ||
    record.protocol_version !== "2.0" ||
    !digestPattern.test(record.sha256) ||
    !targetPattern.test(record.target) ||
    record.path !== `${NATIVE_FS_GUARD_RESOURCE_ROOT}/${
      record.target === "win32-x64" ? "onepix-fs-guard.exe" : "onepix-fs-guard"
    }`
  ) fail("target manifest record is invalid");
  return `${JSON.stringify({
    schema_version: 1,
    targets: [{
      binary_version: record.binary_version,
      byte_size: record.byte_size,
      path: record.path,
      protocol_version: record.protocol_version,
      sha256: record.sha256,
      target: record.target,
    }],
  })}\n`;
}

export function nativeFsGuardRepositoryRoot() {
  return moduleRepositoryRoot;
}
