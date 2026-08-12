import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  assertReleaseObservationSafe,
  readPublicReleaseEnvironment,
  redactReleaseText,
} from "../../scripts/release/release-environment.mjs";

const environment = {
  APPLE_API_ISSUER: "issuer-public-id",
  APPLE_API_KEY: "/private/AuthKey_SECRET.p8",
  APPLE_API_KEY_ID: "PUBLICKEYID",
  APPLE_TEAM_ID: "PUBLICTEAM",
  CSC_KEY_PASSWORD: "private-password",
  CSC_LINK: "/private/developer-id.p12",
  MAC_CODE_SIGN_IDENTITY: "Developer ID Application: onePix (PUBLICTEAM)",
  RELEASE_CANDIDATE_MANIFEST: "/private/candidate.json",
  RELEASE_PROTECTED: "1",
  WINDOWS_CERTIFICATE_SHA1: "a".repeat(40),
  WINDOWS_CERTIFICATE_SUBJECT: "CN=onePix",
};
const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const privateEnvironmentNames = new Set([
  "APPLE_API_ISSUER",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_TEAM_ID",
  "CSC_KEY_PASSWORD",
  "CSC_LINK",
  "MAC_CODE_SIGN_IDENTITY",
  "RELEASE_CANDIDATE_MANIFEST",
  "RELEASE_PROTECTED",
  "WINDOWS_CERTIFICATE_SHA1",
  "WINDOWS_CERTIFICATE_SUBJECT",
]);

function localEnvironment(extra: NodeJS.ProcessEnv = {}) {
  return Object.fromEntries(
    Object.entries({ ...process.env, ...extra }).filter(
      ([name]) => !privateEnvironmentNames.has(name) || name in extra,
    ),
  );
}

describe("ReleaseHardening release environment", () => {
  it("projects only public macOS verification identity", () => {
    expect(readPublicReleaseEnvironment({
      env: environment,
      target: "darwin-arm64",
    })).toEqual({
      architecture: "arm64",
      certificate_identity: "Developer ID Application: onePix (PUBLICTEAM)",
      target: "darwin-arm64",
      team_id: "PUBLICTEAM",
    });
  });

  it("projects only public Windows verification identity", () => {
    expect(readPublicReleaseEnvironment({
      env: environment,
      target: "win32-x64",
    })).toEqual({
      architecture: "x64",
      certificate_subject: "CN=onePix",
      certificate_thumbprint: "a".repeat(40),
      target: "win32-x64",
    });
  });

  it("redacts every private value and private-key block", () => {
    const source = [
      environment.APPLE_API_KEY,
      environment.APPLE_API_KEY_ID,
      environment.APPLE_API_ISSUER,
      environment.CSC_LINK,
      environment.CSC_KEY_PASSWORD,
      environment.RELEASE_CANDIDATE_MANIFEST,
      "-----BEGIN PRIVATE KEY----- secret -----END PRIVATE KEY-----",
    ].join("\n");
    const redacted = redactReleaseText(source, environment);

    expect(redacted).not.toContain("/private/");
    expect(redacted).not.toContain("private-password");
    expect(redacted).not.toContain("PUBLICKEYID");
    expect(redacted).not.toContain("issuer-public-id");
    expect(redacted).not.toContain("BEGIN PRIVATE KEY");
    expect(redacted).toContain("[REDACTED]");
    expect(redacted).toContain("[REDACTED_PRIVATE_KEY]");
  });

  it.each([
    { certificate_path: "/private/signing.p12" },
    { password: "secret" },
    { response: "downloaded to C:\\private\\update.exe" },
    { token: "bearer-value" },
  ])("rejects private evidence projection %#", (observation) => {
    expect(() => assertReleaseObservationSafe(observation)).toThrow(
      "release observation",
    );
  });

  it("accepts bounded public verification facts", () => {
    const observation = {
      architecture: "arm64",
      artifact_sha256: "b".repeat(64),
      certificate_identity: "Developer ID Application: onePix (PUBLICTEAM)",
      checked_at: "2026-08-04T08:00:00.000Z",
      team_id: "PUBLICTEAM",
    };
    expect(assertReleaseObservationSafe(observation)).toEqual(observation);
  });

  it("rejects private-key blocks on every observation scan", () => {
    const observation = {
      response: "-----BEGIN PRIVATE KEY----- secret -----END PRIVATE KEY-----",
    };

    expect(() => assertReleaseObservationSafe(observation)).toThrow(
      "release observation",
    );
    expect(() => assertReleaseObservationSafe(observation)).toThrow(
      "release observation",
    );
  });

  it("provides a value-free local environment preflight CLI", () => {
    const script = join(
      repositoryRoot,
      "scripts",
      "release",
      "release-environment.mjs",
    );
    const local = spawnSync(process.execPath, [script, "--mode", "local"], {
      encoding: "utf8",
      env: localEnvironment(),
    });
    expect(local.status).toBe(0);
    expect(local.stdout).toBe("RELEASE_ENVIRONMENT_LOCAL_PASS\n");
    expect(local.stderr).toBe("");

    const secret = "/private/do-not-print/AuthKey.p8";
    const injected = spawnSync(process.execPath, [script, "--mode", "local"], {
      encoding: "utf8",
      env: localEnvironment({ APPLE_API_KEY: secret }),
    });
    expect(injected.status).toBe(1);
    expect(`${injected.stdout}${injected.stderr}`).toContain(
      "Local packaging rejects release credentials",
    );
    expect(`${injected.stdout}${injected.stderr}`).not.toContain(secret);
  });
});
