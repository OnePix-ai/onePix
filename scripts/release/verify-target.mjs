import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { constants, createReadStream } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sha256Schema } from "@onepix/release/identity";

import { assertReleaseObservationSafe } from "./release-environment.mjs";
import { runMacSignatureVerification } from "./verify-macos-signature.mjs";
import { canonicalJson, writeCanonicalJsonAtomic } from "./canonical-json.mjs";
import { canonicalNativeFsGuardManifest } from "../native-fs-guard/manifest.mjs";
import { assertReleaseFileSize } from "./package-policy.mjs";

const maximumOutputBytes = 1024 * 1024;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const targetHostPlatforms = Object.freeze({
  "darwin-arm64": "darwin",
  "darwin-x64": "darwin",
  "win32-x64": "win32",
  "linux-x64": "linux",
});
const digestPattern = /^[a-f0-9]{64}$/u;
const maximumNativeFsGuardBytes = 16 * 1024 * 1024;
const maximumNativeFsGuardManifestBytes = 128 * 1024;

function fail(message) {
  throw new TypeError(message);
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
  return child === "" || (
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child)
  );
}

async function confinedReleasePath(releaseRoot, path, kind) {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.includes("\\") ||
    path.includes("\0") ||
    isAbsolute(path)
  ) {
    fail(`Release target verification ${kind} path is invalid`);
  }
  const requested = resolve(releaseRoot, path);
  if (!contained(releaseRoot, requested)) {
    fail(`Release target verification ${kind} escapes release root`);
  }
  const [metadata, exact] = await Promise.all([
    lstat(requested),
    realpath(requested),
  ]);
  if (
    metadata.isSymbolicLink() ||
    !contained(releaseRoot, exact) ||
    (kind === "application" ? !metadata.isDirectory() : !metadata.isFile())
  ) {
    fail(`Release target verification ${kind} is invalid`);
  }
  return exact;
}

async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function nativeFsGuardReleasePaths(target) {
  const prefix = {
    "darwin-arm64": "mac-arm64/onePix.app/Contents/Resources",
    "darwin-x64": "mac/onePix.app/Contents/Resources",
    "linux-x64": "linux-unpacked/resources",
    "win32-x64": "win-unpacked/resources",
  }[target];
  if (prefix === undefined) fail("Native filesystem guard target is invalid");
  const directory = `${prefix}/native/onepix-fs-guard`;
  return Object.freeze({
    directory,
    helper: `${directory}/${target === "win32-x64" ? "onepix-fs-guard.exe" : "onepix-fs-guard"}`,
    manifest: `${directory}/manifest.json`,
  });
}

async function assertNoLinkedReleaseComponents(releaseRoot, relativePath, label) {
  const path = resolve(releaseRoot, relativePath);
  if (!contained(releaseRoot, path)) fail(`Native filesystem guard ${label} path escapes release root`);
  const segments = relativePath.split("/");
  let current = releaseRoot;
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    const metadata = await lstat(current);
    if (metadata.isSymbolicLink() || (index < segments.length - 1 && !metadata.isDirectory())) {
      fail(`Native filesystem guard ${label} path contains a link or non-directory ancestor`);
    }
  }
  return path;
}

async function readBoundedNativeReleaseFile(releaseRoot, relativePath, maximumBytes, label) {
  const path = await assertNoLinkedReleaseComponents(releaseRoot, relativePath, label);
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n ||
      before.size <= 0n || before.size > BigInt(maximumBytes)) {
    fail(`Native filesystem guard ${label} is not a bounded single-link regular file`);
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
        opened.mode !== before.mode || opened.size !== before.size || opened.nlink !== 1n) {
      fail(`Native filesystem guard ${label} identity changed`);
    }
    const bytes = Buffer.allocUnsafe(Number(opened.size));
    let offset = 0;
    while (offset < bytes.byteLength) {
      const result = await handle.read(bytes, offset, bytes.byteLength - offset, offset);
      if (result.bytesRead <= 0) fail(`Native filesystem guard ${label} read was truncated`);
      offset += result.bytesRead;
    }
    if ((await handle.read(Buffer.allocUnsafe(1), 0, 1, offset)).bytesRead !== 0) {
      fail(`Native filesystem guard ${label} grew while it was read`);
    }
    const after = await handle.stat({ bigint: true });
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.mode !== opened.mode ||
        after.size !== opened.size || after.nlink !== 1n) {
      fail(`Native filesystem guard ${label} identity changed`);
    }
    return Object.freeze({ bytes, mode: Number(after.mode), path });
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function signatureObservation(authority, identity) {
  return Object.freeze({
    authority,
    identity,
    schema_version: 1,
    state: "verified",
  });
}

function parseMacVerificationRecord(value, artifactDigests) {
  const observation = value.native_observation;
  const dmgPath = Object.keys(artifactDigests).find((path) => path.endsWith(".dmg"));
  const zipPath = Object.keys(artifactDigests).find((path) => path.endsWith(".zip"));
  if (
    dmgPath === undefined ||
    zipPath === undefined ||
    Object.keys(artifactDigests).length !== 2 ||
    !plainRecord(observation) ||
    observation.target !== value.target ||
    observation.artifact_sha256 !== artifactDigests[dmgPath] ||
    observation.schema_version !== 1 ||
    observation.hardened_runtime !== true ||
    observation.notarized !== true ||
    observation.stapled !== true ||
    typeof observation.certificate_identity !== "string" ||
    observation.certificate_identity.length === 0 ||
    !digestPattern.test(observation.entitlements_sha256) ||
    typeof observation.checked_at !== "string" ||
    !Number.isFinite(Date.parse(observation.checked_at))
  ) {
    fail("macOS release target verification observation is invalid");
  }
  if (
    canonicalJson(value.notarization) !== canonicalJson({
      authority: "apple_notary",
      schema_version: 1,
      state: "verified",
    })
  ) {
    fail("macOS release target notarization is invalid");
  }
  for (const path of Object.keys(artifactDigests)) {
    if (
      canonicalJson(value.signatures?.[path]) !== canonicalJson(
        signatureObservation("apple_developer_id", observation.certificate_identity),
      )
    ) {
      fail("macOS release target signature observation is invalid");
    }
  }
}

function parseWindowsVerificationRecord(value, artifactDigests) {
  const observation = value.native_observation;
  const artifactPaths = Object.keys(artifactDigests);
  const installerPath = artifactPaths.find((path) => path.endsWith(".exe"));
  if (
    installerPath === undefined ||
    artifactPaths.length !== 1 ||
    !plainRecord(observation) ||
    observation.target !== "win32-x64" ||
    observation.artifact_sha256 !== artifactDigests[installerPath] ||
    observation.schema_version !== 1 ||
    observation.architecture !== "x64" ||
    typeof observation.certificate_subject !== "string" ||
    observation.certificate_subject.length === 0 ||
    typeof observation.certificate_thumbprint !== "string" ||
    !/^[a-f0-9]{40}$/u.test(observation.certificate_thumbprint) ||
    typeof observation.checked_at !== "string" ||
    !Number.isFinite(Date.parse(observation.checked_at))
  ) {
    fail("Windows release target verification observation is invalid");
  }
  if (
    canonicalJson(value.notarization) !== canonicalJson({
      schema_version: 1,
      state: "not_applicable",
    }) ||
    canonicalJson(value.signatures?.[installerPath]) !== canonicalJson(
      signatureObservation("windows_authenticode", observation.certificate_subject),
    )
  ) {
    fail("Windows release target signature or notarization is invalid");
  }
}

function parseLinuxVerificationRecord(value, artifactDigests) {
  const observation = value.native_observation;
  const artifactPaths = Object.keys(artifactDigests);
  const appImagePath = artifactPaths.find((path) => path.endsWith(".AppImage"));
  if (
    appImagePath === undefined || artifactPaths.length !== 1 ||
    !exactKeys(observation, [
      "architecture",
      "artifact_sha256",
      "checked_at",
      "schema_version",
      "target",
    ]) ||
    observation.architecture !== "x64" ||
    observation.artifact_sha256 !== artifactDigests[appImagePath] ||
    observation.schema_version !== 1 ||
    observation.target !== "linux-x64" ||
    typeof observation.checked_at !== "string" ||
    !Number.isFinite(Date.parse(observation.checked_at)) ||
    canonicalJson(value.notarization) !== canonicalJson({
      schema_version: 1,
      state: "not_applicable",
    }) ||
    canonicalJson(value.signatures?.[appImagePath]) !== canonicalJson(
      signatureObservation("linux_package_digest", "sha256"),
    )
  ) {
    fail("Linux release target digest verification is invalid");
  }
}

async function validateNativeFsGuardObservation(value, releaseRoot, target) {
  if (!exactKeys(value, [
    "byte_size",
    "helper_file",
    "manifest_file",
    "manifest_sha256",
    "protocol_version",
    "sha256",
    "state",
    "target",
  ]) || value.target !== target || value.state !== "verified" ||
      value.protocol_version !== "2.0" || !Number.isSafeInteger(value.byte_size) ||
      value.byte_size <= 0 || !digestPattern.test(value.sha256) ||
      !digestPattern.test(value.manifest_sha256)) {
    fail("native filesystem guard verification observation is invalid");
  }
  const observed = await createNativeFsGuardObservation(releaseRoot, target);
  if (canonicalJson(value) !== canonicalJson(observed)) {
    fail("native filesystem guard bytes, manifest, digest, or location changed");
  }
}

async function createNativeFsGuardObservation(releaseRoot, target) {
  const paths = nativeFsGuardReleasePaths(target);
  await assertNoLinkedReleaseComponents(releaseRoot, paths.directory, "directory");
  const inventory = (await readdir(resolve(releaseRoot, paths.directory))).sort();
  const expectedInventory = ["manifest.json", target === "win32-x64"
    ? "onepix-fs-guard.exe"
    : "onepix-fs-guard"].sort();
  if (inventory.join("\n") !== expectedInventory.join("\n")) {
    fail("native filesystem guard directory inventory is invalid");
  }
  const [helper, manifestFile] = await Promise.all([
    readBoundedNativeReleaseFile(
      releaseRoot,
      paths.helper,
      maximumNativeFsGuardBytes,
      "helper",
    ),
    readBoundedNativeReleaseFile(
      releaseRoot,
      paths.manifest,
      maximumNativeFsGuardManifestBytes,
      "manifest",
    ),
  ]);
  const helperSha256 = createHash("sha256").update(helper.bytes).digest("hex");
  const manifestSha256 = createHash("sha256").update(manifestFile.bytes).digest("hex");
  const manifestSource = manifestFile.bytes.toString("utf8");
  let manifest;
  try {
    manifest = JSON.parse(manifestSource);
  } catch {
    fail("native filesystem guard manifest is invalid");
  }
  if (
    manifestSource !== canonicalNativeFsGuardManifest(manifest) ||
    manifest.targets[0]?.target !== target ||
    manifest.targets[0]?.byte_size !== helper.bytes.byteLength ||
    manifest.targets[0]?.sha256 !== helperSha256 ||
    manifest.targets[0]?.protocol_version !== "2.0"
  ) {
    fail("native filesystem guard manifest does not bind target bytes");
  }
  assertReleaseFileSize("native_fs_guard", helper.bytes.byteLength);
  if (target !== "win32-x64" && ((helper.mode & 0o022) !== 0 || (helper.mode & 0o100) === 0)) {
    fail("native filesystem guard permissions are unsafe");
  }
  return Object.freeze({
    byte_size: helper.bytes.byteLength,
    helper_file: paths.helper,
    manifest_file: paths.manifest,
    manifest_sha256: manifestSha256,
    protocol_version: "2.0",
    sha256: helperSha256,
    state: "verified",
    target,
  });
}

export async function validateReleaseTargetVerification(value, options) {
  if (!exactKeys(value, [
    "artifact_sha256",
    "native_fs_guard",
    "native_observation",
    "notarization",
    "schema_version",
    "signatures",
    "target",
  ]) || value.schema_version !== 1 || !targetHostPlatforms[value.target]) {
    fail("Release target verification record is invalid");
  }
  if (
    !plainRecord(value.artifact_sha256) ||
    !plainRecord(value.signatures) ||
    Object.keys(value.artifact_sha256).length === 0 ||
    canonicalJson(Object.keys(value.signatures)) !==
      canonicalJson(Object.keys(value.artifact_sha256))
  ) {
    fail("Release target verification artifact inventory is invalid");
  }
  const releaseRoot = await realpath(resolve(options.releaseRoot));
  const artifactDigests = {};
  for (const [path, expectedDigest] of Object.entries(value.artifact_sha256)) {
    if (!digestPattern.test(expectedDigest)) {
      fail("Release target verification artifact digest is invalid");
    }
    const exact = await confinedReleasePath(releaseRoot, path, "artifact");
    const observedDigest = await hashFile(exact);
    if (observedDigest !== expectedDigest) {
      fail("Release target verification artifact bytes or digest changed");
    }
    artifactDigests[path] = observedDigest;
  }
  if (value.target.startsWith("darwin-")) {
    parseMacVerificationRecord(value, artifactDigests);
  } else if (value.target === "win32-x64") {
    parseWindowsVerificationRecord(value, artifactDigests);
  } else {
    parseLinuxVerificationRecord(value, artifactDigests);
  }
  await validateNativeFsGuardObservation(value.native_fs_guard, releaseRoot, value.target);
  assertReleaseObservationSafe(value);
  return Object.freeze(structuredClone(value));
}

async function createWindowsTargetVerification(value, dependencies) {
  if (!exactKeys(value, [
    "application_path",
    "artifact_paths",
    "certificate_subject",
    "certificate_thumbprint",
    "ffmpeg_path",
    "ffprobe_path",
    "installer_path",
    "output_path",
    "release_root",
    "target",
  ]) || value.target !== "win32-x64") {
    fail("Windows release target verification request is invalid");
  }
  if (
    !Array.isArray(value.artifact_paths) ||
    typeof dependencies.verifierPath !== "string" ||
    typeof value.output_path !== "string" ||
    value.output_path.length === 0
  ) {
    fail("Windows release target verification request is incomplete");
  }
  const releaseRoot = await realpath(resolve(value.release_root));
  const [applicationPath, ffmpegPath, ffprobePath, installerPath, nativeFsGuard] = await Promise.all([
    confinedReleasePath(releaseRoot, value.application_path, "application executable"),
    confinedReleasePath(releaseRoot, value.ffmpeg_path, "FFmpeg executable"),
    confinedReleasePath(releaseRoot, value.ffprobe_path, "FFprobe executable"),
    confinedReleasePath(releaseRoot, value.installer_path, "artifact"),
    createNativeFsGuardObservation(releaseRoot, value.target),
  ]);
  const artifacts = (await Promise.all(value.artifact_paths.map(async (path) => {
    const exact = await confinedReleasePath(releaseRoot, path, "artifact");
    return [path, await hashFile(exact)];
  }))).sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  const artifactSha256 = Object.freeze(Object.fromEntries(artifacts));
  const observation = await verifyReleaseTarget({
    applicationPath,
    artifactSha256: artifactSha256[value.installer_path],
    certificateSubject: value.certificate_subject,
    certificateThumbprint: value.certificate_thumbprint,
    ffmpegPath,
    ffprobePath,
    installerPath,
    nativeFsGuardPath: resolve(releaseRoot, nativeFsGuard.helper_file),
    now: dependencies.now,
    target: value.target,
    verifierPath: dependencies.verifierPath,
  }, dependencies);
  if (observation.state === "TRUSTED_DEFERRED") {
    fail("Release target verification cannot defer on the protected target host");
  }
  const signatures = Object.freeze(Object.fromEntries(artifacts.map(([path]) => [
    path,
    signatureObservation("windows_authenticode", observation.certificate_subject),
  ])));
  const record = Object.freeze({
    artifact_sha256: artifactSha256,
    native_fs_guard: nativeFsGuard,
    native_observation: observation,
    notarization: Object.freeze({ schema_version: 1, state: "not_applicable" }),
    schema_version: 1,
    signatures,
    target: value.target,
  });
  await validateReleaseTargetVerification(record, { releaseRoot });
  await writeCanonicalJsonAtomic(value.output_path, record, {
    prefix: ".onepix-release-target-verification-",
  });
  return record;
}

export async function createReleaseTargetVerificationFromRequest(value, dependencies = {}) {
  if (value?.target === "win32-x64") {
    return createWindowsTargetVerification(value, dependencies);
  }
  if (value?.target === "linux-x64") {
    if (!exactKeys(value, [
      "artifact_paths",
      "output_path",
      "release_root",
      "target",
    ]) || !Array.isArray(value.artifact_paths) || value.artifact_paths.length !== 1 ||
        typeof value.output_path !== "string" || value.output_path.length === 0) {
      fail("Linux release target verification request is invalid");
    }
    const releaseRoot = await realpath(resolve(value.release_root));
    const artifactPath = value.artifact_paths[0];
    const artifact = await confinedReleasePath(releaseRoot, artifactPath, "artifact");
    const artifactSha256 = await hashFile(artifact);
    const nativeFsGuard = await createNativeFsGuardObservation(releaseRoot, value.target);
    const observation = await verifyReleaseTarget({
      artifactSha256,
      now: dependencies.now,
      target: value.target,
    }, dependencies);
    if (observation.state === "TRUSTED_DEFERRED") {
      fail("Release target verification cannot defer on the protected target host");
    }
    const record = Object.freeze({
      artifact_sha256: Object.freeze({ [artifactPath]: artifactSha256 }),
      native_fs_guard: nativeFsGuard,
      native_observation: observation,
      notarization: Object.freeze({ schema_version: 1, state: "not_applicable" }),
      schema_version: 1,
      signatures: Object.freeze({
        [artifactPath]: signatureObservation("linux_package_digest", "sha256"),
      }),
      target: value.target,
    });
    await validateReleaseTargetVerification(record, { releaseRoot });
    await writeCanonicalJsonAtomic(value.output_path, record, {
      prefix: ".onepix-release-target-verification-",
    });
    return record;
  }
  if (!exactKeys(value, [
    "app_path",
    "artifact_paths",
    "certificate_identity",
    "dmg_path",
    "executable_paths",
    "output_path",
    "release_root",
    "target",
    "team_id",
  ]) || !["darwin-x64", "darwin-arm64"].includes(value.target)) {
    fail("macOS release target verification request is invalid");
  }
  if (
    !Array.isArray(value.artifact_paths) ||
    !Array.isArray(value.executable_paths) ||
    typeof dependencies.entitlementsPath !== "string" ||
    typeof value.output_path !== "string" ||
    value.output_path.length === 0
  ) {
    fail("macOS release target verification request is incomplete");
  }
  const releaseRoot = await realpath(resolve(value.release_root));
  const [appPath, dmgPath, executablePaths, entitlementBytes, nativeFsGuard] = await Promise.all([
    confinedReleasePath(releaseRoot, value.app_path, "application"),
    confinedReleasePath(releaseRoot, value.dmg_path, "artifact"),
    Promise.all(value.executable_paths.map((path) =>
      confinedReleasePath(releaseRoot, path, "executable")
    )),
    readFile(dependencies.entitlementsPath),
    createNativeFsGuardObservation(releaseRoot, value.target),
  ]);
  const artifacts = (await Promise.all(value.artifact_paths.map(async (path) => {
    const exact = await confinedReleasePath(releaseRoot, path, "artifact");
    return [path, await hashFile(exact)];
  }))).sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  const artifactSha256 = Object.freeze(Object.fromEntries(artifacts));
  const observation = await verifyReleaseTarget({
    appPath,
    artifactSha256: artifactSha256[value.dmg_path],
    certificateIdentity: value.certificate_identity,
    dmgPath,
    entitlementsSha256: createHash("sha256").update(entitlementBytes).digest("hex"),
    executablePaths: [
      ...executablePaths,
      resolve(releaseRoot, nativeFsGuard.helper_file),
    ],
    now: dependencies.now,
    target: value.target,
    teamId: value.team_id,
  }, dependencies);
  if (observation.state === "TRUSTED_DEFERRED") {
    fail("Release target verification cannot defer on the protected target host");
  }
  const signatures = Object.freeze(Object.fromEntries(artifacts.map(([path]) => [
    path,
    signatureObservation("apple_developer_id", observation.certificate_identity),
  ])));
  const record = Object.freeze({
    artifact_sha256: artifactSha256,
    native_fs_guard: nativeFsGuard,
    native_observation: observation,
    notarization: Object.freeze({
      authority: "apple_notary",
      schema_version: 1,
      state: "verified",
    }),
    schema_version: 1,
    signatures,
    target: value.target,
  });
  await validateReleaseTargetVerification(record, { releaseRoot });
  await writeCanonicalJsonAtomic(value.output_path, record, {
    prefix: ".onepix-release-target-verification-",
  });
  return record;
}

export async function runReleaseTargetVerificationCli(args, dependencies = {}) {
  const values = args.filter((value) => value !== "--");
  if (values.length !== 2 || values[0] !== "verify") {
    fail("Usage: verify-target.mjs verify <request.json>");
  }
  const metadata = await lstat(values[1]);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    fail("Release target verification request must be a regular file");
  }
  const source = await readFile(values[1], "utf8");
  let request;
  try {
    request = JSON.parse(source);
  } catch {
    fail("Release target verification request JSON is invalid");
  }
  if (source !== `${canonicalJson(request)}\n`) {
    fail("Release target verification request is not canonical JSON");
  }
  const record = await createReleaseTargetVerificationFromRequest(request, {
    ...dependencies,
    entitlementsPath: dependencies.entitlementsPath ??
      join(repositoryRoot, "build", "entitlements.mac.plist"),
    verifierPath: dependencies.verifierPath ??
      join(repositoryRoot, "scripts", "release", "verify-windows-signature.ps1"),
  });
  const marker =
    `RELEASE_TARGET_VERIFICATION_PASS target=${record.target} ` +
    `artifacts=${Object.keys(record.artifact_sha256).length}\n`;
  if (typeof dependencies.stdout === "function") dependencies.stdout(marker);
  else process.stdout.write(marker);
  return record;
}

function expectedHostPlatform(target) {
  const platform = targetHostPlatforms[target];
  if (platform === undefined) {
    throw new TypeError("Release verification target is invalid");
  }
  return platform;
}

function exactWindowsObservation(value, input) {
  const keys = [
    "architecture",
    "certificate_subject",
    "certificate_thumbprint",
    "files",
    "schema_version",
  ];
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join("\n") !== keys.join("\n") ||
    value.architecture !== "x64" ||
    value.certificate_subject !== input.certificateSubject ||
    value.certificate_thumbprint !== input.certificateThumbprint.toLowerCase() ||
    JSON.stringify(value.files) !== JSON.stringify([
      "installer",
      "application",
      "ffmpeg",
      "ffprobe",
      "native_fs_guard",
    ]) ||
    value.schema_version !== 1
  ) {
    throw new TypeError("Windows signature observation is invalid");
  }
  return value;
}

export async function runWindowsSignatureVerification(input, dependencies) {
  if (typeof dependencies?.run !== "function") {
    throw new TypeError("Windows signature command runner is required");
  }
  const artifactSha256 = sha256Schema.parse(input.artifactSha256);
  if (
    !/^[a-fA-F0-9]{40}$/u.test(input.certificateThumbprint) ||
    typeof input.certificateSubject !== "string" ||
    input.certificateSubject.length === 0
  ) {
    throw new TypeError("Windows public certificate identity is invalid");
  }
  let result;
  try {
    result = await dependencies.run("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      input.verifierPath,
      "-Installer",
      input.installerPath,
      "-Application",
      input.applicationPath,
      "-Ffmpeg",
      input.ffmpegPath,
      "-Ffprobe",
      input.ffprobePath,
      "-NativeFsGuard",
      input.nativeFsGuardPath,
      "-ExpectedSubject",
      input.certificateSubject,
      "-ExpectedThumbprint",
      input.certificateThumbprint,
    ], { timeoutMs: 60_000 });
  } catch {
    throw new TypeError("Windows signature verifier failed");
  }
  if (
    result?.exitCode !== 0 ||
    typeof result.stdout !== "string" ||
    typeof result.stderr !== "string" ||
    result.stdout.length + result.stderr.length > maximumOutputBytes
  ) {
    throw new TypeError("Windows signature verifier failed");
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new TypeError("Windows signature observation is invalid");
  }
  const verified = exactWindowsObservation(parsed, input);
  return assertReleaseObservationSafe(Object.freeze({
    architecture: verified.architecture,
    artifact_sha256: artifactSha256,
    certificate_subject: verified.certificate_subject,
    certificate_thumbprint: verified.certificate_thumbprint,
    checked_at: (input.now?.() ?? new Date()).toISOString(),
    schema_version: 1,
    target: "win32-x64",
  }));
}

export function createNativeSignatureRunner(options = {}) {
  return (command, args, runOptions = {}) => new Promise((resolve, reject) => {
    const environment = {
      PATH: options.environment?.PATH ?? process.env.PATH,
      SystemRoot: options.environment?.SystemRoot ?? process.env.SystemRoot,
    };
    const child = spawn(command, args, {
      env: environment,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let overflow = false;
    const collect = (chunks) => (chunk) => {
      bytes += chunk.length;
      if (bytes > maximumOutputBytes) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(Buffer.from(chunk));
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.once("error", reject);
    const timeout = setTimeout(() => child.kill("SIGKILL"), runOptions.timeoutMs ?? 60_000);
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (overflow) {
        reject(new TypeError("Signature verifier output exceeded its bound"));
        return;
      }
      resolve({
        exitCode: code ?? 1,
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdout: Buffer.concat(stdout).toString("utf8"),
      });
    });
  });
}

export async function verifyReleaseTarget(input, dependencies = {}) {
  const platform = dependencies.platform ?? process.platform;
  if (platform !== expectedHostPlatform(input.target)) {
    return assertReleaseObservationSafe(Object.freeze({
      schema_version: 1,
      state: "TRUSTED_DEFERRED",
      target: input.target,
    }));
  }
  const run = dependencies.run ?? createNativeSignatureRunner({
    environment: dependencies.environment,
  });
  if (input.target === "linux-x64") {
    return assertReleaseObservationSafe(Object.freeze({
      architecture: "x64",
      artifact_sha256: sha256Schema.parse(input.artifactSha256),
      checked_at: (input.now?.() ?? new Date()).toISOString(),
      schema_version: 1,
      target: "linux-x64",
    }));
  }
  return input.target === "win32-x64"
    ? runWindowsSignatureVerification(input, { run })
    : runMacSignatureVerification(input, { run });
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runReleaseTargetVerificationCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
