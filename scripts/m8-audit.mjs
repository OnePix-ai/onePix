import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { m8LocalPhaseOrder } from "./m8/aggregate-audit.mjs";
import { canonicalJson } from "./release/canonical-json.mjs";

const execFileAsync = promisify(execFile);
const maximumAgeMs = 24 * 60 * 60 * 1_000;
const maximumFutureSkewMs = 5 * 60 * 1_000;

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

function validCandidate(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{40}$/u.test(value)) {
    fail("M8 audit candidate is invalid");
  }
  return value;
}

function contained(root, path) {
  const child = relative(root, path);
  return child === "" || (
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child)
  );
}

function parseLocalGate(value, candidate) {
  if (!exactKeys(value, [
    "candidate_sha",
    "local_status",
    "phases",
    "schema_version",
    "trusted_status",
  ])) {
    fail("M8 local gate evidence is invalid");
  }
  if (
    value.candidate_sha !== candidate ||
    value.local_status !== "LOCAL_PASS" ||
    value.schema_version !== 1 ||
    value.trusted_status !== "TRUSTED_DEFERRED" ||
    !Array.isArray(value.phases) ||
    value.phases.length !== m8LocalPhaseOrder.length
  ) {
    fail("M8 local gate candidate or status is invalid");
  }
  for (const [index, phase] of value.phases.entries()) {
    if (
      !exactKeys(phase, ["phase", "status"]) ||
      phase.phase !== m8LocalPhaseOrder[index] ||
      phase.status !== "PASS"
    ) {
      fail("M8 local gate phase order or status is invalid");
    }
  }
  return value;
}

export async function auditM8Evidence(options) {
  const requestedRepositoryRoot = resolve(options.repositoryRoot);
  const repositoryRoot = await realpath(requestedRepositoryRoot);
  const candidate = validCandidate(options.candidateSha);
  const requestedGatePath = resolve(
    options.gatePath ?? join(
      requestedRepositoryRoot,
      "test-results",
      "m8",
      candidate,
      "local",
      "gate.json",
    ),
  );
  if (!contained(requestedRepositoryRoot, requestedGatePath)) {
    fail("M8 local gate path escapes the repository");
  }
  const gatePath = resolve(
    repositoryRoot,
    relative(requestedRepositoryRoot, requestedGatePath),
  );
  let metadata;
  try {
    metadata = await lstat(gatePath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return Object.freeze({
        candidate_sha: candidate,
        local_status: "LOCAL_INCOMPLETE",
        schema_version: 1,
        trusted_status: "TRUSTED_DEFERRED",
      });
    }
    throw error;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    fail("M8 local gate evidence must be a regular file");
  }
  if (process.platform !== "win32" && (metadata.mode & 0o777) !== 0o600) {
    fail("M8 local gate evidence mode or permission is invalid");
  }
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  if (
    !(now instanceof Date) ||
    !Number.isFinite(nowMs) ||
    metadata.mtimeMs < nowMs - maximumAgeMs ||
    metadata.mtimeMs > nowMs + maximumFutureSkewMs
  ) {
    fail("M8 local gate evidence is stale or has an invalid clock");
  }
  const source = await readFile(gatePath, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    fail("M8 local gate evidence JSON is invalid");
  }
  const gate = parseLocalGate(parsed, candidate);
  if (source !== `${canonicalJson(gate)}\n`) {
    fail("M8 local gate evidence is not canonical JSON");
  }
  return Object.freeze({
    candidate_sha: candidate,
    local_status: "LOCAL_PASS",
    schema_version: 1,
    trusted_status: "TRUSTED_DEFERRED",
  });
}

async function currentCandidate(repositoryRoot) {
  const { stdout } = await execFileAsync(
    "git",
    ["rev-parse", "--verify", "HEAD^{commit}"],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024,
    },
  );
  return stdout.trim();
}

async function runCli() {
  const repositoryRoot = process.cwd();
  const result = await auditM8Evidence({
    candidateSha: await currentCandidate(repositoryRoot),
    repositoryRoot,
  });
  process.stdout.write(
    `M8_AUDIT local=${result.local_status} trusted=${result.trusted_status}\n`,
  );
  if (result.local_status === "LOCAL_INCOMPLETE") process.exitCode = 2;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCli().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
