import { pathToFileURL } from "node:url";

import { assertPackageEnvironment } from "./package-policy.mjs";

const privateEnvironmentNames = Object.freeze([
  "APPLE_API_ISSUER",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "CSC_KEY_PASSWORD",
  "CSC_LINK",
  "RELEASE_CANDIDATE_MANIFEST",
]);
const sensitiveKeyPattern =
  /(?:credential|password|private|secret|token|(?:^|_)path$|api[_-]?key|csc[_-]?link)/iu;
const absolutePathPattern =
  /(?:^|[\s("'`])(?:\/(?:[^\s/]+\/)*[^\s/]+|[a-z]:[\\/][^\s]*|\\\\[^\s\\]+\\[^\s]+)/iu;
const privateKeyPattern =
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/u;
const privateKeyReplacementPattern =
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/gu;

function boundedPublic(value, label, pattern) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 512 ||
    !pattern.test(value) ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new TypeError(`Public release ${label} is invalid`);
  }
  return value;
}

export function readPublicReleaseEnvironment(input) {
  const state = assertPackageEnvironment({
    env: input.env,
    mode: "release",
    target: input.target,
  });
  if (state.target.startsWith("darwin-")) {
    return Object.freeze({
      architecture: state.target === "darwin-arm64" ? "arm64" : "x64",
      certificate_identity: boundedPublic(
        input.env.MAC_CODE_SIGN_IDENTITY,
        "certificate identity",
        /^[A-Za-z0-9][A-Za-z0-9 .,:()&+'/-]+$/u,
      ),
      target: state.target,
      team_id: boundedPublic(
        input.env.APPLE_TEAM_ID,
        "Team ID",
        /^[A-Z0-9]{4,32}$/u,
      ),
    });
  }
  if (state.target === "linux-x64") {
    return Object.freeze({ architecture: "x64", target: state.target });
  }
  return Object.freeze({
    architecture: "x64",
    certificate_subject: boundedPublic(
      input.env.WINDOWS_CERTIFICATE_SUBJECT,
      "certificate subject",
      /^[A-Za-z0-9][A-Za-z0-9 .,:=()&+'/-]+$/u,
    ),
    certificate_thumbprint: boundedPublic(
      input.env.WINDOWS_CERTIFICATE_SHA1,
      "certificate thumbprint",
      /^[a-fA-F0-9]{40}$/u,
    ).toLowerCase(),
    target: state.target,
  });
}

export function redactReleaseText(source, environment) {
  let result = String(source).replace(
    privateKeyReplacementPattern,
    "[REDACTED_PRIVATE_KEY]",
  );
  for (const name of privateEnvironmentNames) {
    const value = environment[name];
    if (typeof value === "string" && value.length > 0) {
      result = result.replaceAll(value, "[REDACTED]");
    }
  }
  return result;
}

function inspectObservation(value, path, seen, depth) {
  if (depth > 32) throw new TypeError("Unsafe release observation depth");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Unsafe release observation number");
    return;
  }
  if (typeof value === "string") {
    if (
      value.length > 4_096 ||
      /[\u0000-\u001f\u007f]/u.test(value) ||
      absolutePathPattern.test(value) ||
      privateKeyPattern.test(value)
    ) {
      throw new TypeError(`Unsafe release observation string at ${path}`);
    }
    return;
  }
  if (typeof value !== "object" || seen.has(value)) {
    throw new TypeError(`Unsafe release observation value at ${path}`);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (const [index, child] of value.entries()) {
        inspectObservation(child, `${path}[${index}]`, seen, depth + 1);
      }
      return;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`Unsafe release observation object at ${path}`);
    }
    for (const [key, child] of Object.entries(value)) {
      if (sensitiveKeyPattern.test(key)) {
        throw new TypeError(`Unsafe release observation key at ${path}.${key}`);
      }
      inspectObservation(child, `${path}.${key}`, seen, depth + 1);
    }
  } finally {
    seen.delete(value);
  }
}

export function assertReleaseObservationSafe(observation) {
  inspectObservation(observation, "$", new Set(), 0);
  return observation;
}

function parseCli(args) {
  const values = args.filter((value) => value !== "--");
  if (values.length === 2 && values[0] === "--mode" && values[1] === "local") {
    return { mode: "local" };
  }
  throw new TypeError("Usage: release-environment.mjs --mode local");
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const command = parseCli(process.argv.slice(2));
    assertPackageEnvironment({ env: process.env, mode: command.mode });
    process.stdout.write("RELEASE_ENVIRONMENT_LOCAL_PASS\n");
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Release environment validation failed"}\n`,
    );
    process.exitCode = 1;
  }
}
