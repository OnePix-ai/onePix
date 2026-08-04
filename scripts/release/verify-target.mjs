import { spawn } from "node:child_process";

import { sha256Schema } from "@onepix/release/identity";

import { assertReleaseObservationSafe } from "./release-environment.mjs";
import { runMacSignatureVerification } from "./verify-macos-signature.mjs";

const maximumOutputBytes = 1024 * 1024;
const targetHostPlatforms = Object.freeze({
  "darwin-arm64": "darwin",
  "darwin-x64": "darwin",
  "win32-x64": "win32",
});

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
