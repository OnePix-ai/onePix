import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

import {
  NATIVE_FS_GUARD_CACHE_RELATIVE_PATH,
  NATIVE_FS_GUARD_MANIFEST_NAME,
  canonicalNativeFsGuardManifest,
  loadNativeFsGuardPolicy,
  nativeFsGuardRepositoryRoot,
  nativeFsGuardTargetConfiguration,
} from "./manifest.mjs";

const maximumProtocolOutputBytes = 64 * 1024;
const maximumWindowsSelfVerificationBytes = 4 * 1024;
const protocolTimeoutMs = 5_000;

function fail(message) {
  throw new TypeError(`Native filesystem guard verification ${message}`);
}

function hostRuntimeTarget(platform = process.platform, architecture = process.arch) {
  const target = `${platform}-${architecture}`;
  if (!["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"].includes(target)) {
    fail("host is unsupported");
  }
  return target;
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

async function readExactRegularFile(path, maximumBytes, label) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n ||
      before.size <= 0n || before.size > BigInt(maximumBytes)) {
    fail(`${label} is not a bounded regular unlinked file`);
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
      opened.mode !== before.mode || opened.size !== before.size || opened.nlink !== 1n
    ) fail(`${label} identity changed`);
    const bytes = Buffer.allocUnsafe(Number(opened.size));
    let offset = 0;
    while (offset < bytes.byteLength) {
      const result = await handle.read(bytes, offset, bytes.byteLength - offset, offset);
      if (result.bytesRead <= 0) fail(`${label} read was truncated`);
      offset += result.bytesRead;
    }
    if ((await handle.read(Buffer.allocUnsafe(1), 0, 1, offset)).bytesRead !== 0) {
      fail(`${label} grew during verification`);
    }
    const after = await handle.stat({ bigint: true });
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.mode !== opened.mode ||
        after.size !== opened.size || after.nlink !== 1n) {
      fail(`${label} identity changed`);
    }
    return { bytes, metadata: after };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function protocolArguments(leaseRoot, windows) {
  const arguments_ = ["lease", "--lease-root", leaseRoot];
  if (windows) {
    arguments_.push(
      "--control-input-handle", "stdio-input",
      "--control-output-handle", "stdio-output",
    );
  }
  return arguments_;
}

export function runOwnedNativeFsGuardProcess(input) {
  if (!isAbsolute(input.command) || !Array.isArray(input.args) ||
      input.args.some((value) => typeof value !== "string" || value.includes("\0")) ||
      !Number.isSafeInteger(input.maximumOutputBytes) || input.maximumOutputBytes <= 0 ||
      input.maximumOutputBytes > 1024 * 1024 || !Number.isSafeInteger(input.timeoutMs) ||
      input.timeoutMs <= 0 || input.timeoutMs > 60_000 || input.options?.shell !== false ||
      typeof input.input !== "string" || Buffer.byteLength(input.input) > 2 * 1024 * 1024) {
    fail("owned process input is invalid");
  }
  const spawnProcess = input.spawnProcess ?? spawn;
  return new Promise((resolveRun, reject) => {
    const child = spawnProcess(input.command, input.args, input.options);
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let settled = false;
    let spawned = false;
    let unsafeLifecycle = false;
    let timeout;
    const requestTermination = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Retain ownership until the process reports its actual exit.
      }
    };
    const collect = (chunks) => (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > input.maximumOutputBytes) {
        unsafeLifecycle = true;
        requestTermination();
      } else if (!unsafeLifecycle) {
        chunks.push(Buffer.from(chunk));
      }
    };
    child.stdout?.on("data", collect(stdout));
    child.stderr?.on("data", collect(stderr));
    child.once("spawn", () => { spawned = true; });
    child.on("error", () => {
      if (settled) return;
      if (!spawned) {
        settled = true;
        if (timeout !== undefined) clearTimeout(timeout);
        reject(new TypeError("Native filesystem guard process did not spawn"));
        return;
      }
      unsafeLifecycle = true;
      requestTermination();
    });
    timeout = setTimeout(() => {
      unsafeLifecycle = true;
      requestTermination();
    }, input.timeoutMs);
    timeout.unref();
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (unsafeLifecycle) {
        reject(new TypeError("Native filesystem guard process lifecycle failed"));
        return;
      }
      resolveRun(Object.freeze({
        code: code ?? 1,
        signal,
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdout: Buffer.concat(stdout).toString("utf8"),
      }));
    });
    try {
      child.stdin.end(input.input);
    } catch {
      unsafeLifecycle = true;
      requestTermination();
    }
  });
}

function windowsSelfVerificationDiagnostic(result) {
  let report = "unavailable";
  try {
    const source = result.stdout.toString("utf8");
    const value = parseWithoutDuplicateKeys(source.trimEnd(), false);
    if (source === `${JSON.stringify(value)}\n` &&
        value !== null && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).sort().join("\n") === [
          "acl_safe", "executable_type", "reparse_point", "schema_version",
        ].join("\n") && value.schema_version === 1 &&
        typeof value.acl_safe === "boolean" && typeof value.executable_type === "boolean" &&
        typeof value.reparse_point === "boolean") {
      report = JSON.stringify(value);
    }
  } catch {
    // Only the fixed native safety report is safe to include in a diagnostic.
  }
  return `code=${result.code ?? "none"} signal=${result.signal ?? "none"} ` +
    `stdout_bytes=${result.stdout.byteLength} stderr_bytes=${result.stderr.byteLength} report=${report}`;
}

export async function runWindowsNativeFsGuardSelfVerification(binaryPath, timeoutMs = 2_000) {
  if (!isAbsolute(binaryPath) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 ||
      timeoutMs > 2_000) {
    fail("Windows self-verification input is invalid");
  }
  const result = await new Promise((resolveRun, reject) => {
    const child = spawn(binaryPath, ["verify-self"], {
      detached: false,
      env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let settled = false;
    let spawned = false;
    let unsafeLifecycle = false;
    let timeout;
    const requestTermination = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The verifier retains ownership until the process emits its actual exit.
      }
    };
    const collect = (chunks) => (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maximumWindowsSelfVerificationBytes) {
        unsafeLifecycle = true;
        requestTermination();
      } else {
        chunks.push(Buffer.from(chunk));
      }
    };
    child.stdout?.on("data", collect(stdout));
    child.stderr?.on("data", collect(stderr));
    child.once("spawn", () => { spawned = true; });
    child.on("error", () => {
      if (settled) return;
      if (!spawned) {
        settled = true;
        if (timeout !== undefined) clearTimeout(timeout);
        reject(new TypeError("Native filesystem guard Windows self-verification did not spawn"));
        return;
      }
      unsafeLifecycle = true;
      requestTermination();
    });
    timeout = setTimeout(() => {
      unsafeLifecycle = true;
      requestTermination();
    }, timeoutMs);
    timeout.unref();
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (unsafeLifecycle) {
        reject(new TypeError("Native filesystem guard Windows self-verification lifecycle failed"));
        return;
      }
      resolveRun({
        code,
        signal,
        stderr: Buffer.concat(stderr),
        stdout: Buffer.concat(stdout),
      });
    });
  });
  if (result.code !== 0 || result.signal !== null || result.stderr.byteLength !== 0 ||
      result.stdout.byteLength === 0 ||
      result.stdout.byteLength > maximumWindowsSelfVerificationBytes) {
    fail(`Windows self-verification process failed: ${windowsSelfVerificationDiagnostic(result)}`);
  }
  const source = result.stdout.toString("utf8");
  let value;
  try {
    value = parseWithoutDuplicateKeys(source.trimEnd(), false);
  } catch {
    fail("Windows self-verification output is malformed");
  }
  if (
    source !== `${JSON.stringify(value)}\n` ||
    value === null || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).sort().join("\n") !== [
      "acl_safe",
      "executable_type",
      "reparse_point",
      "schema_version",
    ].join("\n") ||
    value.schema_version !== 1 || value.acl_safe !== true ||
    value.executable_type !== true || value.reparse_point !== false
  ) {
    fail("Windows self-verification output is unsafe");
  }
  return Object.freeze({ aclSafe: true, executableType: true, reparsePoint: false });
}

function nativeApiDiagnostic(stderr) {
  if (stderr.length === 0) return "[]";
  if (Buffer.byteLength(stderr) > 4_096 || !stderr.endsWith("\n")) return "unavailable";
  const lines = stderr.slice(0, -1).split("\n");
  if (lines.length > 8) return "unavailable";
  const reports = [];
  for (const line of lines) {
    const match = /^onepix-native-api ReOpenFile win32=Some\(([0-9]{1,10})\) access=0x([0-9a-f]{8}) share=0x([0-9a-f]{8})\r?$/u.exec(line);
    if (match !== null && Number(match[1]) <= 0xffff_ffff) {
      reports.push({
        api: "ReOpenFile", win32: Number(match[1]),
        access: Number.parseInt(match[2], 16), share: Number.parseInt(match[3], 16),
      });
      continue;
    }
    const sameHandle = /^onepix-native-api NtCreateFileReopen ntstatus=0x([0-9a-f]{8}) access=0x([0-9a-f]{8}) share=0x([0-9a-f]{8})\r?$/u.exec(line);
    if (sameHandle !== null) {
      reports.push({
        api: "NtCreateFileReopen", ntstatus: Number.parseInt(sameHandle[1], 16),
        access: Number.parseInt(sameHandle[2], 16), share: Number.parseInt(sameHandle[3], 16),
      });
      continue;
    }
    const child = /^onepix-native-api NtCreateFileChild ntstatus=0x([0-9a-f]{8}) access=0x([0-9a-f]{8}) share=0x([0-9a-f]{8}) disposition=0x([0-9a-f]{8}) kind=0x([0-9a-f]{8})\r?$/u.exec(line);
    if (child !== null) {
      reports.push({
        api: "NtCreateFileChild", ntstatus: Number.parseInt(child[1], 16),
        access: Number.parseInt(child[2], 16), share: Number.parseInt(child[3], 16),
        disposition: Number.parseInt(child[4], 16), kind: Number.parseInt(child[5], 16),
      });
      continue;
    }
    const nativeRename = /^onepix-native-api NtSetInformationFileRename ntstatus=0x([0-9a-f]{8}) replace=([01])\r?$/u.exec(line);
    if (nativeRename !== null) {
      reports.push({
        api: "NtSetInformationFileRename", ntstatus: Number.parseInt(nativeRename[1], 16), replace: Number(nativeRename[2]),
      });
      continue;
    }
    const rename = /^onepix-native-api SetFileInformationByHandleRename win32=0x([0-9a-f]{8}) replace=([01])\r?$/u.exec(line);
    if (rename === null) return "unavailable";
    reports.push({
      api: "SetFileInformationByHandleRename", win32: Number.parseInt(rename[1], 16), replace: Number(rename[2]),
    });
  }
  return JSON.stringify(reports);
}

export function formatNativeFsGuardProcessDiagnostic(result) {
  const lines = result.stdout.length === 0 ? [] : result.stdout.trimEnd().split("\n");
  const codes = new Set([
    "TARGET_EXISTS", "CAPACITY_FULL", "SLOT_OCCUPIED", "IDENTITY_CHANGED",
    "UNSUPPORTED_FILESYSTEM", "LEASE_BUSY", "INVALID_REQUEST", "PROTOCOL", "IO",
    "FAILED", "RETAINED", "ABORTED", "TIMEOUT", "PARENT_CLOSED",
  ]);
  const frames = lines.slice(0, 8).map((line) => {
    try {
      const value = parseWithoutDuplicateKeys(line, false);
      if (value === null || typeof value !== "object" || Array.isArray(value) ||
          !Number.isSafeInteger(value.frame_sequence) || value.frame_sequence < 0) {
        return { type: "unrecognized" };
      }
      let keys = ["type", "frame_sequence"];
      if (value.type === "ready" && value.protocol_version === "2.0") keys.push("protocol_version");
      else if (value.type === "lease-acquired" && typeof value.root_identity === "string" &&
          value.root_identity.length > 0) keys.push("root_identity");
      else if (["artifact-ready", "artifact-verified"].includes(value.type) &&
          Number.isInteger(value.index) && value.index >= 0 && value.index <= 0xffff_ffff) keys.push("index");
      else if (["committed", "exact-publication-proof"].includes(value.type) &&
          typeof value.attempt_id === "string" && /^[A-Za-z0-9_-]{1,255}$/u.test(value.attempt_id) &&
          typeof value.manifest_sha256 === "string" && /^[a-f0-9]{64}$/u.test(value.manifest_sha256)) {
        keys.push("attempt_id", "manifest_sha256");
      }
      else if (["failed", "retained"].includes(value.type) && codes.has(value.code)) keys.push("code");
      else if (!["released", "lease-alive"].includes(value.type)) return { type: "unrecognized" };
      if (Object.keys(value).sort().join("\n") !== keys.sort().join("\n")) {
        return { type: "unrecognized" };
      }
      return {
        type: value.type, frame_sequence: value.frame_sequence,
        ...(["failed", "retained"].includes(value.type) ? { code: value.code } : {}),
      };
    } catch {
      return { type: "unrecognized" };
    }
  });
  const summary = { frameCount: lines.length, frames, truncated: lines.length > 8 };
  return `code=${result.code ?? "none"} signal=${result.signal ?? "none"} ` +
    `stdout_bytes=${Buffer.byteLength(result.stdout)} stderr_bytes=${Buffer.byteLength(result.stderr)} ` +
    `frame_summary=${JSON.stringify(summary)} native_api=${nativeApiDiagnostic(result.stderr)}`;
}

export async function runNativeFsGuardProtocolSelfTest(input) {
  if (!isAbsolute(input.temporaryRoot)) fail("protocol self-test temporary root is invalid");
  await mkdir(input.temporaryRoot, { recursive: true, mode: 0o700 });
  const root = await mkdtemp(join(input.temporaryRoot, "onepix-native-protocol-"));
  try {
    const windows = input.target === "win32-x64";
    const inputFrames = [
      { frame_sequence: 0, protocol_version: "2.0", type: "hello" },
      { frame_sequence: 1, project_id: "onepix-package-verification", type: "lease" },
      { frame_sequence: 2, type: "release" },
    ].map((frame) => JSON.stringify(frame)).join("\n") + "\n";
    const result = await runOwnedNativeFsGuardProcess({
      args: protocolArguments(root, windows),
      command: input.binaryPath,
      input: inputFrames,
      maximumOutputBytes: maximumProtocolOutputBytes,
      options: {
        detached: false,
        env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
        shell: false,
        stdio: windows
          ? ["overlapped", "overlapped", "pipe"]
          : ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
      timeoutMs: protocolTimeoutMs,
    });
    if (result.code !== 0 || result.signal !== null || result.stderr.length !== 0) {
      fail(`protocol self-test process failed: ${formatNativeFsGuardProcessDiagnostic(result)}`);
    }
    const lines = result.stdout.trimEnd().split("\n");
    let outputFrames;
    try {
      outputFrames = lines.map((line) => parseWithoutDuplicateKeys(line, false));
    } catch {
      fail(`protocol self-test output is malformed: ${formatNativeFsGuardProcessDiagnostic(result)}`);
    }
    if (JSON.stringify(outputFrames) !== JSON.stringify([
      { type: "ready", frame_sequence: 0, protocol_version: "2.0" },
      { type: "lease-acquired", frame_sequence: 1, root_identity: outputFrames[1]?.root_identity },
      { type: "released", frame_sequence: 2 },
    ]) || typeof outputFrames[1]?.root_identity !== "string" ||
      outputFrames[1].root_identity.length === 0) {
      fail(`protocol self-test output is invalid: ${formatNativeFsGuardProcessDiagnostic(result)}`);
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

export async function verifyNativeFsGuardBundle(input) {
  const repositoryRoot = await realpath(resolve(input.repositoryRoot ?? nativeFsGuardRepositoryRoot()));
  const policy = await loadNativeFsGuardPolicy(repositoryRoot);
  const configuration = nativeFsGuardTargetConfiguration(policy, input.target);
  const hostTarget = input.hostTarget ?? hostRuntimeTarget();
  if (input.target !== hostTarget) fail("cannot execute a foreign host target");
  const directory = resolve(repositoryRoot, NATIVE_FS_GUARD_CACHE_RELATIVE_PATH, input.target);
  if (!contained(repositoryRoot, directory)) fail("cache path escapes repository");
  await assertNoSymlinkComponents(repositoryRoot, directory, "cache");
  const directoryMetadata = await lstat(directory);
  if (!directoryMetadata.isDirectory() || directoryMetadata.isSymbolicLink()) {
    fail("cache directory is invalid");
  }
  const expectedInventory = [NATIVE_FS_GUARD_MANIFEST_NAME, configuration.binary_name].sort();
  const inventory = (await readdir(directory)).sort();
  if (inventory.join("\n") !== expectedInventory.join("\n")) {
    fail("cache inventory contains missing, duplicate, or unexpected files");
  }
  const manifestPath = join(directory, NATIVE_FS_GUARD_MANIFEST_NAME);
  const manifestFile = await readExactRegularFile(manifestPath, 128 * 1024, "manifest");
  let manifest;
  try {
    manifest = parseWithoutDuplicateKeys(manifestFile.bytes.toString("utf8"), false);
  } catch {
    fail("manifest JSON is invalid");
  }
  if (manifestFile.bytes.toString("utf8") !== canonicalNativeFsGuardManifest(manifest)) {
    fail("manifest is not canonical");
  }
  const record = manifest.targets[0];
  if (
    record.target !== input.target || record.binary_version !== policy.binary_version ||
    record.protocol_version !== policy.protocol_version ||
    basename(record.path) !== configuration.binary_name
  ) fail("manifest target, version, or protocol is wrong");
  const binaryPath = join(directory, configuration.binary_name);
  const binaryFile = await readExactRegularFile(binaryPath, policy.maximum_binary_bytes, "binary");
  if (
    binaryFile.bytes.byteLength !== record.byte_size ||
    createHash("sha256").update(binaryFile.bytes).digest("hex") !== record.sha256
  ) fail("binary size or digest is wrong");
  if (input.target !== "win32-x64") {
    const mode = Number(binaryFile.metadata.mode) & 0o777;
    if ((mode & 0o022) !== 0 || (mode & 0o100) === 0) {
      fail("binary permission is writable or non-executable");
    }
  } else {
    const inspect = input.windowsSelfVerification ?? runWindowsNativeFsGuardSelfVerification;
    const inspection = await inspect(binaryPath);
    if (inspection.reparsePoint || !inspection.aclSafe || !inspection.executableType) {
      fail("Windows binary reparse or ACL inspection failed");
    }
    const afterInspection = await readExactRegularFile(
      binaryPath,
      policy.maximum_binary_bytes,
      "binary after Windows inspection",
    );
    if (afterInspection.bytes.byteLength !== record.byte_size ||
        createHash("sha256").update(afterInspection.bytes).digest("hex") !== record.sha256) {
      fail("Windows binary changed after self-verification");
    }
  }
  const protocolSelfTest = input.protocolSelfTest ?? runNativeFsGuardProtocolSelfTest;
  await protocolSelfTest({
    binaryPath,
    target: input.target,
    temporaryRoot: join(repositoryRoot, ".cache"),
  });
  return Object.freeze({ binaryPath, manifest, manifestPath, target: input.target });
}

function parseCli(args) {
  const values = args.filter((value) => value !== "--");
  if (values.length !== 2 || values[0] !== "--target") {
    fail("usage: verify.mjs --target <runtime-target>");
  }
  return values[1];
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyNativeFsGuardBundle({ target: parseCli(process.argv.slice(2)) }).then((result) => {
    process.stdout.write(`NATIVE_FS_GUARD_VERIFY_PASS target=${result.target}\n`);
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
