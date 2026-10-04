import { createHash } from "node:crypto";

import { sha256Schema } from "@onepix/release/identity";

import { assertReleaseObservationSafe } from "./release-environment.mjs";

function expectedArchitecture(target) {
  if (target === "darwin-x64") return "x86_64";
  if (target === "darwin-arm64") return "arm64";
  throw new TypeError("macOS signature target is invalid");
}

async function runChecked(run, command, args, label) {
  let result;
  try {
    result = await run(command, args, { timeoutMs: 60_000 });
  } catch {
    throw new TypeError(`macOS ${label} verification failed`);
  }
  if (
    result === null ||
    typeof result !== "object" ||
    result.exitCode !== 0 ||
    typeof result.stdout !== "string" ||
    typeof result.stderr !== "string" ||
    result.stdout.length + result.stderr.length > 1024 * 1024
  ) {
    throw new TypeError(`macOS ${label} verification failed`);
  }
  return result;
}

function detailValue(source, key) {
  const line = source.split(/\r?\n/u).find((candidate) =>
    candidate.startsWith(`${key}=`)
  );
  return line?.slice(key.length + 1);
}

async function verifyCodeIdentity(run, path, input, label) {
  const details = await runChecked(
    run,
    "codesign",
    ["-dv", "--verbose=4", path],
    label,
  );
  const detailText = `${details.stdout}\n${details.stderr}`;
  const identity = detailValue(detailText, "Authority");
  const teamId = detailValue(detailText, "TeamIdentifier");
  if (identity !== input.certificateIdentity || teamId !== input.teamId) {
    throw new TypeError("macOS certificate identity or Team ID verification failed");
  }
  return { detailText, identity, teamId };
}

export async function runMacSignatureVerification(input, dependencies) {
  if (typeof dependencies?.run !== "function") {
    throw new TypeError("macOS signature command runner is required");
  }
  const architecture = expectedArchitecture(input.target);
  const artifactSha256 = sha256Schema.parse(input.artifactSha256);
  const entitlementsSha256 = sha256Schema.parse(input.entitlementsSha256);
  if (!Array.isArray(input.executablePaths) || input.executablePaths.length < 3) {
    throw new TypeError("macOS signed executable set is incomplete");
  }
  for (const executable of input.executablePaths) {
    const result = await runChecked(
      dependencies.run,
      "lipo",
      ["-archs", executable],
      "architecture",
    );
    if (!result.stdout.trim().split(/\s+/u).includes(architecture)) {
      throw new TypeError(`macOS architecture verification failed: expected ${architecture}`);
    }
  }
  await runChecked(
    dependencies.run,
    "codesign",
    ["--verify", "--deep", "--strict", "--verbose=4", input.appPath],
    "codesign",
  );
  const { detailText, identity, teamId } = await verifyCodeIdentity(
    dependencies.run,
    input.appPath,
    input,
    "codesign identity",
  );
  for (const executable of input.executablePaths) {
    await runChecked(
      dependencies.run,
      "codesign",
      ["--verify", "--strict", "--verbose=4", executable],
      "executable codesign",
    );
    await verifyCodeIdentity(
      dependencies.run,
      executable,
      input,
      "executable identity",
    );
  }
  if (!/(?:Runtime Version=|flags=.*\bruntime\b)/iu.test(detailText)) {
    throw new TypeError("macOS hardened runtime verification failed");
  }
  const entitlements = await runChecked(
    dependencies.run,
    "codesign",
    ["-d", "--entitlements", ":-", input.appPath],
    "entitlements",
  );
  const entitlementBytes = entitlements.stdout.length > 0
    ? entitlements.stdout
    : entitlements.stderr;
  if (createHash("sha256").update(entitlementBytes).digest("hex") !== entitlementsSha256) {
    throw new TypeError("macOS entitlements verification failed");
  }
  await runChecked(
    dependencies.run,
    "spctl",
    ["--assess", "--type", "execute", "--verbose=4", input.appPath],
    "Gatekeeper",
  );
  await runChecked(
    dependencies.run,
    "xcrun",
    ["stapler", "validate", input.dmgPath],
    "stapler",
  );
  const checkedAt = (input.now?.() ?? new Date()).toISOString();
  return assertReleaseObservationSafe(Object.freeze({
    architecture,
    artifact_sha256: artifactSha256,
    certificate_identity: identity,
    checked_at: checkedAt,
    entitlements_sha256: entitlementsSha256,
    hardened_runtime: true,
    notarized: true,
    schema_version: 1,
    stapled: true,
    target: input.target,
    team_id: teamId,
  }));
}

export function assertMacArchiveParity(input) {
  const digestPattern = /^[a-f0-9]{64}$/u;
  if (
    typeof input?.dmg?.app_identity !== "string" ||
    input.dmg.app_identity.length === 0 ||
    !digestPattern.test(input.dmg.app_asar_sha256) ||
    typeof input?.zip?.app_identity !== "string" ||
    input.zip.app_identity.length === 0 ||
    !digestPattern.test(input.zip.app_asar_sha256) ||
    input.dmg.app_identity !== input.zip.app_identity ||
    input.dmg.app_asar_sha256 !== input.zip.app_asar_sha256
  ) {
    throw new TypeError("macOS DMG and ZIP application identity differs");
  }
  return "pass";
}
