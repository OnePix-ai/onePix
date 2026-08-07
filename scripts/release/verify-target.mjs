import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sha256Schema } from "@onepix/release/identity";

import { assertReleaseObservationSafe } from "./release-environment.mjs";
import { runMacSignatureVerification } from "./verify-macos-signature.mjs";
import { canonicalJson, writeCanonicalJsonAtomic } from "./canonical-json.mjs";

const maximumOutputBytes = 1024 * 1024;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const targetHostPlatforms = Object.freeze({
  "darwin-arm64": "darwin",
  "darwin-x64": "darwin",
  "win32-x64": "win32",
});
const digestPattern = /^[a-f0-9]{64}$/u;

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

export async function validateReleaseTargetVerification(value, options) {
  if (!exactKeys(value, [
    "artifact_sha256",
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
  } else {
    parseWindowsVerificationRecord(value, artifactDigests);
  }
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
  const [applicationPath, ffmpegPath, ffprobePath, installerPath] = await Promise.all([
    confinedReleasePath(releaseRoot, value.application_path, "application executable"),
    confinedReleasePath(releaseRoot, value.ffmpeg_path, "FFmpeg executable"),
    confinedReleasePath(releaseRoot, value.ffprobe_path, "FFprobe executable"),
    confinedReleasePath(releaseRoot, value.installer_path, "artifact"),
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
  const [appPath, dmgPath, executablePaths, entitlementBytes] = await Promise.all([
    confinedReleasePath(releaseRoot, value.app_path, "application"),
    confinedReleasePath(releaseRoot, value.dmg_path, "artifact"),
    Promise.all(value.executable_paths.map((path) =>
      confinedReleasePath(releaseRoot, path, "executable")
    )),
    readFile(dependencies.entitlementsPath),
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
    executablePaths,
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
