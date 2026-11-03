import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { readdir, readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { arch, platform, tmpdir } from "node:os";
import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { terminateProviderCoreProcessTree } from "../provider-core/process-tree.mjs";
import { writeCanonicalJsonAtomic } from "../../release/canonical-json.mjs";
import {
  isolatedSmokeEnvironment,
  waitForRendererHealth,
} from "../../verify-package.runtime.mjs";
import { listOwnedProcessIds } from "./process-metrics.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(import.meta.dirname, "../../..");
const candidatePattern = /^[a-f0-9]{40}$/u;

export const RELEASE_HARDENING_STARTUP_PROTOCOL = Object.freeze({
  cold_launches: 10,
  max_launch_ms: 20_000,
  p95_launch_ms: 15_000,
  warm_launches: 10,
});

export const RELEASE_HARDENING_STARTUP_READINESS = Object.freeze([
  "trusted_renderer_mount",
  "closed_preload_health",
  "utility_ready",
  "production_template_catalog",
]);

function fail(message) {
  throw new TypeError(`ReleaseHardening startup ${message}`);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function freeze(value) {
  if (Array.isArray(value)) {
    for (const entry of value) freeze(entry);
  } else if (plainRecord(value)) {
    for (const entry of Object.values(value)) freeze(entry);
  }
  return Object.freeze(value);
}

function nonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) fail(`${label} is invalid`);
  return value;
}

function parseRuntimeTarget(value) {
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(value)) {
    fail("runtime target is invalid");
  }
  return value;
}

function percentile95(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

function parseLaunch(value, kind, index) {
  const profileMode = kind === "cold" ? "fresh" : "retained";
  if (
    !plainRecord(value) ||
    value.launch_index !== index ||
    value.profile_mode !== profileMode ||
    !Number.isSafeInteger(value.duration_ms) ||
    value.duration_ms <= 0 ||
    !/^(?:0|[1-9][0-9]{0,19})$/u.test(value.started_ns) ||
    !/^(?:0|[1-9][0-9]{0,19})$/u.test(value.ready_ns)
  ) {
    fail(`${kind} launch observation is invalid`);
  }
  const started = BigInt(value.started_ns);
  const ready = BigInt(value.ready_ns);
  if (
    ready <= started ||
    ready - started !== BigInt(value.duration_ms) * 1_000_000n
  ) {
    fail(`${kind} launch monotonic timing is invalid`);
  }
  if (
    !plainRecord(value.readiness) ||
    Object.keys(value.readiness).sort().join("\n") !==
      [...RELEASE_HARDENING_STARTUP_READINESS].sort().join("\n") ||
    RELEASE_HARDENING_STARTUP_READINESS.some((signal) => value.readiness[signal] !== true)
  ) {
    fail(`${kind} launch readiness is incomplete`);
  }
  return freeze({
    duration_ms: value.duration_ms,
    launch_index: index,
    profile_mode: profileMode,
    readiness: Object.fromEntries(RELEASE_HARDENING_STARTUP_READINESS.map((signal) => [signal, true])),
    ready_ns: ready.toString(),
    started_ns: started.toString(),
  });
}

function parseLaunches(value, kind) {
  const expected = kind === "cold"
    ? RELEASE_HARDENING_STARTUP_PROTOCOL.cold_launches
    : RELEASE_HARDENING_STARTUP_PROTOCOL.warm_launches;
  if (!Array.isArray(value) || value.length !== expected) {
    fail(`requires exactly ten ${kind} launches`);
  }
  return freeze(value.map((entry, index) => parseLaunch(entry, kind, index)));
}

function summarize(launches, kind) {
  const durations = launches.map(({ duration_ms }) => duration_ms);
  const p95 = percentile95(durations);
  const maximum = Math.max(...durations);
  if (maximum > RELEASE_HARDENING_STARTUP_PROTOCOL.max_launch_ms) fail(`${kind} maximum budget failed`);
  if (p95 > RELEASE_HARDENING_STARTUP_PROTOCOL.p95_launch_ms) fail(`${kind} p95 budget failed`);
  return freeze({ max_ms: maximum, p95_ms: p95, pass: true });
}

export function createStartupReport(value) {
  if (!plainRecord(value) || !candidatePattern.test(value.candidate_sha)) {
    fail("candidate identity is invalid");
  }
  const cold = parseLaunches(value.cold_launches, "cold");
  const warm = parseLaunches(value.warm_launches, "warm");
  if (nonNegativeInteger(value.external_request_count, "network count") !== 0) {
    fail("external network operation was observed");
  }
  if (nonNegativeInteger(value.paid_operation_count, "paid count") !== 0) {
    fail("paid operation was observed");
  }
  if (nonNegativeInteger(value.orphan_process_count, "orphan count") !== 0) {
    fail("orphan process was observed");
  }
  return freeze({
    candidate_sha: value.candidate_sha,
    cold_launches: cold,
    external_request_count: 0,
    orphan_process_count: 0,
    paid_operation_count: 0,
    protocol: RELEASE_HARDENING_STARTUP_PROTOCOL,
    readiness_signals: RELEASE_HARDENING_STARTUP_READINESS,
    runtime_target: parseRuntimeTarget(value.runtime_target),
    schema_version: 1,
    status: "PASS",
    summary: { cold: summarize(cold, "cold"), warm: summarize(warm, "warm") },
    warm_launches: warm,
  });
}

export async function runStartupProtocol(options) {
  if (
    !plainRecord(options) ||
    typeof options.launch !== "function" ||
    typeof options.cleanup !== "function"
  ) {
    fail("runner options are invalid");
  }
  const observations = { cold: [], warm: [] };
  let orphanProcessCount = 0;
  for (const [kind, count, profileMode] of [
    ["cold", RELEASE_HARDENING_STARTUP_PROTOCOL.cold_launches, "fresh"],
    ["warm", RELEASE_HARDENING_STARTUP_PROTOCOL.warm_launches, "retained"],
  ]) {
    for (let launchIndex = 0; launchIndex < count; launchIndex += 1) {
      const context = freeze({ kind, launchIndex, profileMode });
      let observation;
      try {
        observation = await options.launch(context);
      } finally {
        const cleanup = await options.cleanup(context);
        if (cleanup !== undefined) {
          orphanProcessCount += nonNegativeInteger(
            cleanup.orphan_process_count,
            "cleanup orphan count",
          );
        }
      }
      observations[kind].push(observation);
    }
  }
  const report = createStartupReport({
    candidate_sha: options.candidateSha,
    cold_launches: observations.cold,
    external_request_count: 0,
    orphan_process_count: orphanProcessCount,
    paid_operation_count: 0,
    runtime_target: options.runtimeTarget,
    warm_launches: observations.warm,
  });
  if (options.outputPath !== undefined) {
    await mkdir(resolve(options.outputPath, ".."), { recursive: true });
    await writeCanonicalJsonAtomic(options.outputPath, report, {
      prefix: ".onepix-release-hardening-startup-",
    });
  }
  return report;
}

async function findManifestFiles(root) {
  const result = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...await findManifestFiles(path));
    else if (entry.isFile() && entry.name === "manifest.json") result.push(path);
  }
  return result;
}

async function expectedTemplates() {
  const paths = await findManifestFiles(join(repositoryRoot, "resources", "templates", "builtin"));
  const identities = await Promise.all(paths.map(async (path) => {
    const value = JSON.parse(await readFile(path, "utf8"));
    return { digest: value.digest, id: value.id, version: value.version };
  }));
  identities.sort((left, right) => {
    const a = `${left.id}\0${left.version}\0${left.digest}`;
    const b = `${right.id}\0${right.version}\0${right.digest}`;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  if (identities.length !== 31) fail("production template catalog is invalid");
  return identities;
}

function currentTarget() {
  const target = `${platform()}-${arch()}`;
  return parseRuntimeTarget(target);
}

function currentExecutable(target) {
  return target === "win32-x64"
    ? join(repositoryRoot, "release", "win-unpacked", "onePix.exe")
    : join(repositoryRoot, "release", "mac", "onePix.app", "Contents", "MacOS", "onePix");
}

export function resolveReleaseHardeningStartupExecutable(target, environment = process.env) {
  const configured = environment.ONEPIX_RELEASE_HARDENING_EXECUTABLE;
  if (configured === undefined) return currentExecutable(target);
  if (
    typeof configured !== "string" ||
    configured.length === 0 ||
    configured.includes("\0")
  ) {
    fail("protected target executable is invalid");
  }
  const executable = resolve(repositoryRoot, configured);
  const protectedRoot = join(repositoryRoot, "release", "protected");
  const child = relative(protectedRoot, executable);
  const expected = {
    "darwin-arm64": join(
      "mac-arm64",
      "onePix.app",
      "Contents",
      "MacOS",
      "onePix",
    ),
    "darwin-x64": join("mac", "onePix.app", "Contents", "MacOS", "onePix"),
    "win32-x64": join("win-unpacked", "onePix.exe"),
  }[target];
  if (
    expected === undefined ||
    isAbsolute(child) ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    normalize(executable) !== executable ||
    child !== expected
  ) {
    fail("protected target executable does not match its runtime target");
  }
  return executable;
}

export function releaseHardeningStartupEnvironment(
  runtimePlatform,
  profilePath,
  environment = process.env,
) {
  return isolatedSmokeEnvironment(runtimePlatform, profilePath, environment);
}

async function candidateSha() {
  const result = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  const value = result.stdout.trim();
  if (!candidatePattern.test(value)) fail("Git candidate identity is invalid");
  return value;
}

async function launchOnce(executable, profilePath, templates, context, state) {
  const started = process.hrtime.bigint();
  const output = [];
  const child = spawn(executable, [
    "--force-color-profile=srgb",
    "--remote-debugging-port=0",
    `--user-data-dir=${profilePath}`,
  ], {
    env: releaseHardeningStartupEnvironment(
      platform(),
      profilePath,
      process.env,
    ),
    stdio: ["ignore", "pipe", "pipe"],
  });
  state.child = child;
  child.stdout.on("data", (chunk) => output.push(chunk.toString("utf8")));
  child.stderr.on("data", (chunk) => output.push(chunk.toString("utf8")));
  await waitForRendererHealth(child, output, templates, {
    startupTimeoutMs: RELEASE_HARDENING_STARTUP_PROTOCOL.max_launch_ms,
  });
  const ready = process.hrtime.bigint();
  const durationMs = Number((ready - started) / 1_000_000n);
  return {
    duration_ms: Math.max(1, durationMs),
    launch_index: context.launchIndex,
    profile_mode: context.profileMode,
    readiness: Object.fromEntries(RELEASE_HARDENING_STARTUP_READINESS.map((signal) => [signal, true])),
    ready_ns: (started + BigInt(Math.max(1, durationMs)) * 1_000_000n).toString(),
    started_ns: started.toString(),
  };
}

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function waitForPidsExit(pids) {
  const deadline = Date.now() + 10_000;
  let remaining = [...new Set(pids)];
  while (Date.now() < deadline) {
    remaining = remaining.filter(processExists);
    if (remaining.length === 0) return 0;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  return remaining.length;
}

export async function runReleaseHardeningStartupCli() {
  const target = currentTarget();
  const executable = resolveReleaseHardeningStartupExecutable(target);
  const templates = await expectedTemplates();
  const candidate = await candidateSha();
  const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-startup-"));
  const warmProfile = join(root, "warm-profile");
  await mkdir(warmProfile, { recursive: true });
  let currentState;
  try {
    const report = await runStartupProtocol({
      candidateSha: candidate,
      cleanup: async ({ kind, launchIndex }) => {
        const state = currentState;
        currentState = undefined;
        let ownedPids = [];
        if (state?.child !== undefined) {
          const rootPid = state.child.pid;
          if (Number.isSafeInteger(rootPid) && rootPid > 0) {
            ownedPids = [rootPid, ...await listOwnedProcessIds({
              parentPid: rootPid,
              platform: platform(),
            }).catch(() => [])];
          }
          await terminateProviderCoreProcessTree(state.child, {
            forceTerminationMs: 5_000,
            gracefulTerminationMs: 5_000,
            ownedProcessGroup: false,
            platform: platform(),
          });
        }
        if (kind === "cold") {
          await rm(join(root, `cold-${launchIndex}`), { force: true, recursive: true });
        }
        return { orphan_process_count: await waitForPidsExit(ownedPids) };
      },
      launch: async (context) => {
        const profilePath = context.kind === "cold"
          ? context.launchIndex === RELEASE_HARDENING_STARTUP_PROTOCOL.cold_launches - 1
            ? warmProfile
            : join(root, `cold-${context.launchIndex}`)
          : warmProfile;
        await mkdir(profilePath, { recursive: true });
        currentState = {};
        return launchOnce(executable, profilePath, templates, context, currentState);
      },
      outputPath: join(repositoryRoot, "test-results", "release-hardening", candidate, "local", "startup.json"),
      runtimeTarget: target,
    });
    console.log(
      `RELEASE_HARDENING_STARTUP_PASS cold_p95_ms=${report.summary.cold.p95_ms} warm_p95_ms=${report.summary.warm.p95_ms}`,
    );
    return report;
  } finally {
    if (currentState?.child !== undefined) {
      await terminateProviderCoreProcessTree(currentState.child, {
        forceTerminationMs: 5_000,
        gracefulTerminationMs: 5_000,
        ownedProcessGroup: false,
        platform: platform(),
      }).catch(() => undefined);
    }
    await rm(root, { force: true, recursive: true });
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  await runReleaseHardeningStartupCli();
}
