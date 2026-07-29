import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { arch as hostArch, platform as hostPlatform } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithM5ANetworkAudit,
} from "./m5a-network-guard.mjs";
import { readM5ACandidateToolchainPolicy } from "./m5a-toolchain-policy.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));
const toolchainPolicyScript = "scripts/m5a-toolchain-policy.mjs";

export const M5A_CANONICAL_COMMANDS = Object.freeze([
  Object.freeze(["pnpm", Object.freeze(["test:m5a"])]),
  Object.freeze(["pnpm", Object.freeze(["test:m5a:coverage"])]),
  Object.freeze([
    "pnpm",
    Object.freeze(["vitest", "run", "tests/integration/standard-provider.test.ts"]),
  ]),
  Object.freeze([
    "pnpm",
    Object.freeze(["vitest", "run", "apps/desktop/test/renderer-app.test.tsx"]),
  ]),
  Object.freeze([
    "pnpm",
    Object.freeze(["vitest", "run", "--config", "vitest.renderer-layout.config.ts"]),
  ]),
  Object.freeze(["pnpm", Object.freeze(["--filter", "@onepix/desktop", "build"])]),
  Object.freeze([
    "pnpm",
    Object.freeze(["playwright", "test", "tests/e2e/provider-settings.electron.spec.ts"]),
  ]),
]);

export function resolveM5ACanonicalInvocation(
  commandIndex,
  repositoryRoot,
  dependencies = {},
) {
  const command = M5A_CANONICAL_COMMANDS[commandIndex];
  if (command === undefined) {
    throw new TypeError("M5A canonical command index is invalid");
  }
  const nodeCliInvocation = (packageName, binName, args) =>
    dependencies.nodeCliInvocation?.(packageName, binName, args) ??
    resolveNodeCliInvocation(packageName, binName, args, dependencies);
  if (commandIndex === 0 || commandIndex === 1) {
    return {
      args: [
        resolve(
          repositoryRoot,
          "scripts",
          commandIndex === 0
            ? "run-m5a-tests.mjs"
            : "run-m5a-coverage.mjs",
        ),
      ],
      cwd: repositoryRoot,
      executable: dependencies.execPath ?? process.execPath,
    };
  }
  if (commandIndex >= 2 && commandIndex <= 4) {
    const invocation = nodeCliInvocation("vitest", "vitest", command[1].slice(1));
    return { ...invocation, cwd: repositoryRoot };
  }
  if (commandIndex === 5) {
    const invocation = nodeCliInvocation("electron-vite", "electron-vite", [
      "build",
    ]);
    return { ...invocation, cwd: join(repositoryRoot, "apps", "desktop") };
  }
  const invocation = nodeCliInvocation(
    "@playwright/test",
    "playwright",
    command[1].slice(1),
  );
  return { ...invocation, cwd: repositoryRoot };
}

export function resolveM5AToolchainPolicyInvocation(
  repositoryRoot,
  dependencies = {},
) {
  return {
    args: [
      resolve(repositoryRoot, toolchainPolicyScript),
      "--candidate-source-stdin",
    ],
    executable: dependencies.execPath ?? process.execPath,
  };
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

const runIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){1,7}$/u;
const generationIdPattern = /^m5a-generation-[a-f0-9-]{36}$/u;
const generationStatuses = new Set([
  "INITIALIZED",
  "CANONICAL_PASS",
  "REPEAT_RUNNING",
  "COMPLETE",
]);

function exactKeys(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    JSON.stringify(Object.keys(value).sort()) ===
      JSON.stringify([...keys].sort())
  );
}

function parseM5AToolchainPolicyOutput(output) {
  let policy;
  try {
    if (
      typeof output !== "string" ||
      !output.endsWith("\n") ||
      output.slice(0, -1).includes("\n")
    ) {
      throw new TypeError("invalid policy output");
    }
    policy = JSON.parse(output);
  } catch {
    throw new Error("M5A repository toolchain policy output is invalid");
  }
  if (
    !exactKeys(policy, [
      "actionSetupSha",
      "candidate",
      "kind",
      "packageJsonBlob",
      "pnpmLockBlob",
      "policyManifestBlob",
      "policySourceSha256",
      "pnpmVersion",
      "schemaVersion",
      "workflowSetupCount",
      "workflowTreeSha256",
    ]) ||
    policy.kind !== "m5a-repository-toolchain-policy" ||
    policy.schemaVersion !== 2 ||
    !/^[a-f0-9]{40}$/u.test(policy.actionSetupSha) ||
    !/^[a-f0-9]{40}$/u.test(policy.candidate) ||
    !/^[a-f0-9]{40}$/u.test(policy.packageJsonBlob) ||
    !/^[a-f0-9]{40}$/u.test(policy.pnpmLockBlob) ||
    !/^[a-f0-9]{40}$/u.test(policy.policyManifestBlob) ||
    !/^[a-f0-9]{64}$/u.test(policy.policySourceSha256) ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(
      policy.pnpmVersion,
    ) ||
    !Number.isSafeInteger(policy.workflowSetupCount) ||
    policy.workflowSetupCount < 1 ||
    !/^[a-f0-9]{64}$/u.test(policy.workflowTreeSha256)
  ) {
    throw new Error("M5A repository toolchain policy output is invalid");
  }
  return Object.freeze({ ...policy });
}

export function validateM5ARunId(runId) {
  if (
    typeof runId !== "string" ||
    runId.length < 8 ||
    runId.length > 96 ||
    isAbsolute(runId) ||
    !runIdPattern.test(runId)
  ) {
    throw new TypeError("M5A canonical run id is invalid");
  }
  return runId;
}

function containedPath(root, ...segments) {
  const absoluteRoot = resolve(root);
  const path = resolve(absoluteRoot, ...segments);
  const child = relative(absoluteRoot, path);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("M5A evidence path escapes its root");
  }
  return path;
}

async function assertNoSymlinkComponents(root, target) {
  const absoluteRoot = resolve(root);
  const absoluteTarget = resolve(target);
  const child = relative(absoluteRoot, absoluteTarget);
  if (
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("M5A evidence path escapes its root");
  }
  const paths = [
    absoluteRoot,
    ...child.split(sep).filter(Boolean).map((_segment, index, segments) =>
      join(absoluteRoot, ...segments.slice(0, index + 1))),
  ];
  for (const path of paths) {
    let metadata;
    try {
      metadata = await lstat(path);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    if (metadata.isSymbolicLink()) {
      throw new TypeError("M5A evidence path cannot contain symbolic links");
    }
  }
}

export async function assertM5AEvidencePaths(evidenceRoot, localRoot) {
  await assertNoSymlinkComponents(evidenceRoot, localRoot);
  await assertNoSymlinkComponents(evidenceRoot, join(localRoot, "runs"));
}

export async function resetEvidenceGeneration(evidenceRoot, localRoot) {
  await assertNoSymlinkComponents(evidenceRoot, localRoot);
  const parent = dirname(localRoot);
  await mkdir(parent, { recursive: true });
  const fresh = await mkdtemp(join(parent, ".local-generation-"));
  const backup = join(parent, `.local-replaced-${process.pid}-${randomUUID()}`);
  let replaced = false;
  try {
    try {
      await rename(localRoot, backup);
      replaced = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    await rename(fresh, localRoot);
    if (replaced) await rm(backup, { force: true, recursive: true });
  } catch (error) {
    await rm(fresh, { force: true, recursive: true });
    if (replaced) {
      try {
        await rename(backup, localRoot);
      } catch {
        // A missing generation fails closed on the next audit.
      }
    }
    throw error;
  }
}

function validateGenerationRecord(record) {
  if (
    !exactKeys(record, [
      "candidate",
      "generationId",
      "initializedAt",
      "nextAttempt",
      "safeSnapshotId",
      "safeSnapshotSha256",
      "schemaVersion",
      "status",
      "updatedAt",
    ]) ||
    record.schemaVersion !== 1 ||
    !/^[a-f0-9]{40}$/u.test(record.candidate) ||
    !generationIdPattern.test(record.generationId) ||
    record.safeSnapshotId !==
      `m5a_safe_snapshot_${record.safeSnapshotSha256}` ||
    !/^[a-f0-9]{64}$/u.test(record.safeSnapshotSha256) ||
    !generationStatuses.has(record.status) ||
    !Number.isSafeInteger(record.nextAttempt) ||
    record.nextAttempt < 0 ||
    record.nextAttempt > 21 ||
    !Number.isFinite(Date.parse(record.initializedAt)) ||
    !Number.isFinite(Date.parse(record.updatedAt))
  ) {
    throw new Error("M5A evidence generation is invalid");
  }
  return record;
}

export async function readM5AEvidenceGeneration(localRoot) {
  let source;
  try {
    source = await readFile(join(localRoot, "generation.json"), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error("M5A repeat requires a completed canonical generation");
    }
    throw error;
  }
  try {
    return validateGenerationRecord(JSON.parse(source));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error("M5A evidence generation is invalid");
    }
    throw error;
  }
}

export function assertM5AEvidenceGeneration(
  generation,
  expected,
) {
  validateGenerationRecord(generation);
  if (
    generation.candidate !== expected.candidate ||
    generation.safeSnapshotId !== expected.safeSnapshotId ||
    generation.safeSnapshotSha256 !== expected.safeSnapshotSha256 ||
    (expected.generationId !== undefined &&
      generation.generationId !== expected.generationId) ||
    (expected.status !== undefined &&
      generation.status !== expected.status) ||
    (expected.nextAttempt !== undefined &&
      generation.nextAttempt !== expected.nextAttempt)
  ) {
    throw new Error("M5A evidence generation does not match the active run");
  }
  return generation;
}

export async function writeM5AEvidenceGeneration(
  localRoot,
  generation,
) {
  validateGenerationRecord(generation);
  await writeJsonAtomic(join(localRoot, "generation.json"), generation);
  return generation;
}

export function commandSha256(executable, args) {
  return sha256(JSON.stringify([executable, args]));
}

export function canonicalCommandSetSha256() {
  return sha256(JSON.stringify(M5A_CANONICAL_COMMANDS));
}

export function safeSnapshotIdentity(indexBytes) {
  const digest = sha256(indexBytes);
  return {
    safeSnapshotId: `m5a_safe_snapshot_${digest}`,
    safeSnapshotSha256: digest,
  };
}

export function normalizeColorEnvironment(environment) {
  const normalized = { ...environment };
  if (
    typeof normalized.FORCE_COLOR === "string" &&
    normalized.FORCE_COLOR !== ""
  ) {
    delete normalized.NO_COLOR;
  }
  return normalized;
}

function spawnCapture(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const hasInput = typeof options.input === "string";
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: [hasInput ? "pipe" : "ignore", "pipe", "pipe"],
    });
    if (hasInput) child.stdin.end(options.input, "utf8");
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        output += chunk;
        if (options.forward !== false) process.stdout.write(chunk);
      });
    }
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        resolve({
          exitCode: 1,
          output: `${output}\nProcess terminated by ${signal}\n`,
        });
        return;
      }
      resolve({ exitCode: code ?? 1, output });
    });
  });
}

async function defaultGit(repositoryRoot, args) {
  const result = await spawnCapture("git", args, {
    cwd: repositoryRoot,
    env: process.env,
    forward: false,
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed`);
  }
  return result.output.trim();
}

export async function writeJsonAtomic(path, value) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, `${JSON.stringify(value)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function writeTextAtomic(path, value) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, value, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function requireCandidate(git, candidate) {
  if (await git(["rev-parse", "HEAD"]) !== candidate) {
    throw new Error("M5A candidate changed while canonical gate was running");
  }
}

async function requireCleanWorktree(git) {
  if (await git(["status", "--porcelain", "--untracked-files=no"]) !== "") {
    throw new Error("M5A canonical gate rejects a dirty tracked worktree");
  }
}

function commandText(executable, args) {
  return [executable, ...args].join(" ");
}

export async function runM5ACanonical(options = {}, dependencies = {}) {
  const runId = validateM5ARunId(options.runId ?? `m5a-${randomUUID()}`);
  const repositoryRoot = options.repositoryRoot ?? repositoryRootDefault;
  const evidenceRoot = options.evidenceRoot ?? repositoryRoot;
  const platform = dependencies.platform ?? hostPlatform();
  const architecture = dependencies.architecture ?? hostArch();
  const clock = dependencies.clock ?? { now: () => new Date() };
  const git = dependencies.git ?? ((args) => defaultGit(repositoryRoot, args));
  const execute = dependencies.execute ?? spawnCapture;
  const runNetworkAudit = dependencies.runNetworkAudit ??
    ((run, context) => runWithM5ANetworkAudit(run, {
      allowedNodeEntrypoints: context.allowedNodeEntrypoints,
      auditPath: context.auditPath,
      env: context.env,
      ...(dependencies.networkAudit ?? {}),
    }));

  const candidate = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/u.test(candidate)) {
    throw new Error("M5A candidate is not a full Git commit");
  }
  await requireCleanWorktree(git);
  const expectedCandidate = options.expectedCandidate ?? candidate;
  if (candidate !== expectedCandidate) {
    throw new Error("M5A canonical candidate does not match the requested candidate");
  }
  const candidateToolchain = await (
    dependencies.readCandidateToolchainPolicy ??
    readM5ACandidateToolchainPolicy
  )({
    candidate,
    repositoryRoot,
  });
  const expectedToolchainPolicy = candidateToolchain?.policy;
  const candidatePolicySource = candidateToolchain?.source;
  if (
    expectedToolchainPolicy?.candidate !== candidate ||
    candidatePolicySource?.candidate !== candidate
  ) {
    throw new Error("M5A candidate toolchain policy is invalid");
  }
  const candidatePolicyInput = `${JSON.stringify(candidatePolicySource)}\n`;
  const indexBytes = await git(["ls-files", "-s"]);
  const snapshot = safeSnapshotIdentity(indexBytes);
  const repeatAttempt = options.repeatAttempt;
  if (
    repeatAttempt !== undefined &&
    (!Number.isSafeInteger(repeatAttempt) || repeatAttempt < 1 || repeatAttempt > 20)
  ) {
    throw new TypeError("M5A repeat attempt must be between 1 and 20");
  }

  const localRoot = containedPath(
    evidenceRoot,
    "test-results",
    "m5a",
    candidate,
    "local",
  );
  await assertM5AEvidencePaths(evidenceRoot, localRoot);
  let generation;
  if (repeatAttempt === undefined) {
    await resetEvidenceGeneration(evidenceRoot, localRoot);
    const initializedAt = clock.now().toISOString();
    generation = await writeM5AEvidenceGeneration(localRoot, {
      candidate,
      generationId: `m5a-generation-${randomUUID()}`,
      initializedAt,
      nextAttempt: 0,
      safeSnapshotId: snapshot.safeSnapshotId,
      safeSnapshotSha256: snapshot.safeSnapshotSha256,
      schemaVersion: 1,
      status: "INITIALIZED",
      updatedAt: initializedAt,
    });
  } else {
    if (
      typeof options.generationId !== "string" ||
      !generationIdPattern.test(options.generationId)
    ) {
      throw new TypeError("M5A repeat attempt generation id is invalid");
    }
    generation = assertM5AEvidenceGeneration(
      await readM5AEvidenceGeneration(localRoot),
      {
        candidate,
        generationId: options.generationId,
        nextAttempt: repeatAttempt,
        safeSnapshotId: snapshot.safeSnapshotId,
        safeSnapshotSha256: snapshot.safeSnapshotSha256,
        status: "REPEAT_RUNNING",
      },
    );
  }
  const resultPath = join(
    localRoot,
    repeatAttempt === undefined
      ? "canonical.json"
      : `attempt-${String(repeatAttempt).padStart(2, "0")}.json`,
  );
  const runsRoot = containedPath(localRoot, "runs");
  await assertNoSymlinkComponents(evidenceRoot, runsRoot);
  const runDirectory = containedPath(runsRoot, runId);
  await assertNoSymlinkComponents(evidenceRoot, runDirectory);
  await mkdir(runsRoot, { recursive: true });
  await mkdir(runDirectory);

  const startedAt = clock.now().toISOString();
  const environment = normalizeColorEnvironment(
    dependencies.env ?? process.env,
  );
  const versionStartedAt = clock.now().toISOString();
  const versionInvocation =
    dependencies.toolchainPolicyInvocation?.(repositoryRoot) ??
    resolveM5AToolchainPolicyInvocation(repositoryRoot, dependencies);
  const { audit: versionAudit, value: versionResult } = await runNetworkAudit(
    (env) => execute(versionInvocation.executable, versionInvocation.args, {
      cwd: repositoryRoot,
      env,
      forward: false,
      input: candidatePolicyInput,
    }),
    {
      allowedNodeEntrypoints: [versionInvocation.args[0]],
      auditPath: join(runDirectory, "version.network.jsonl"),
      env: environment,
      kind: "version",
    },
  );
  const versionCompletedAt = clock.now().toISOString();
  if (versionResult.exitCode !== 0) {
    throw new Error("Unable to read guarded repository toolchain policy");
  }
  const toolchainPolicy = parseM5AToolchainPolicyOutput(versionResult.output);
  if (
    JSON.stringify(toolchainPolicy) !==
      JSON.stringify(expectedToolchainPolicy)
  ) {
    throw new Error(
      "M5A guarded repository toolchain policy does not match candidate",
    );
  }
  const pnpmVersion = toolchainPolicy.pnpmVersion;
  const policyOutput = `${JSON.stringify(toolchainPolicy)}\n`;
  const versionLogText =
    `$ node ${toolchainPolicyScript} --candidate-source-stdin\n${policyOutput}`;
  const versionLogName = "version.log";
  await writeTextAtomic(join(runDirectory, versionLogName), versionLogText);
  const versionOutputSha256 = sha256(versionLogText);
  const versionEvidence = {
    path: [
      "test-results",
      "m5a",
      candidate,
      "local",
      "runs",
      runId,
      versionLogName,
    ].join("/"),
    sha256: versionOutputSha256,
  };
  const versionProbe = {
    actionSetupSha: toolchainPolicy.actionSetupSha,
    args: [toolchainPolicyScript, "--candidate-source-stdin"],
    commandSha256: commandSha256(
      "node",
      [toolchainPolicyScript, "--candidate-source-stdin"],
    ),
    completedAt: versionCompletedAt,
    executable: "node",
    exitCode: versionResult.exitCode,
    externalConnections: versionAudit.externalConnections,
    kind: "repository-policy",
    loopbackConnections: versionAudit.loopbackConnections,
    nestedSessions: versionAudit.nestedSessions,
    outputSha256: versionOutputSha256,
    policySourceSha256: toolchainPolicy.policySourceSha256,
    startedAt: versionStartedAt,
    workflowSetupCount: toolchainPolicy.workflowSetupCount,
  };

  const commands = [];
  const evidence = [];
  for (const [index, [executable, args]] of M5A_CANONICAL_COMMANDS.entries()) {
    await requireCandidate(git, candidate);
    await requireCleanWorktree(git);
    const commandStartedAt = clock.now().toISOString();
    const invocation = dependencies.canonicalInvocation?.(
      index,
      repositoryRoot,
    ) ?? resolveM5ACanonicalInvocation(index, repositoryRoot, dependencies);
    const auditPath = join(
      runDirectory,
      `command-${String(index + 1).padStart(2, "0")}.network.jsonl`,
    );
    const { audit, value: result } = await runNetworkAudit(
      (env) => execute(invocation.executable, invocation.args, {
        cwd: invocation.cwd,
        env,
        forward: true,
      }),
      {
        allowedNodeEntrypoints: [invocation.args[0]],
        auditPath,
        commandIndex: index,
        env: environment,
        kind: "command",
      },
    );
    const commandCompletedAt = clock.now().toISOString();
    const logName = `command-${String(index + 1).padStart(2, "0")}.log`;
    const logText = `$ ${commandText(executable, args)}\n${result.output}`;
    const logPath = join(runDirectory, logName);
    await writeTextAtomic(logPath, logText);
    const relativePath = [
      "test-results",
      "m5a",
      candidate,
      "local",
      "runs",
      runId,
      logName,
    ].join("/");
    const outputSha256 = sha256(logText);
    commands.push({
      args,
      commandSha256: commandSha256(executable, args),
      completedAt: commandCompletedAt,
      executable,
      exitCode: result.exitCode,
      externalConnections: audit.externalConnections,
      loopbackConnections: audit.loopbackConnections,
      nestedSessions: audit.nestedSessions,
      outputSha256,
      startedAt: commandStartedAt,
    });
    evidence.push({ path: relativePath, sha256: outputSha256 });
    if (result.exitCode !== 0) {
      throw new Error(
        `M5A canonical command ${index + 1} failed with exit ${result.exitCode}`,
      );
    }
    if (index < 2 && audit.nestedSessions < 1) {
      throw new Error("M5A canonical test gates require nested audit evidence");
    }
    await requireCandidate(git, candidate);
    await requireCleanWorktree(git);
  }

  const record = {
    architecture,
    candidate,
    canonicalCommandSetSha256: canonicalCommandSetSha256(),
    commands,
    completedAt: clock.now().toISOString(),
    dirty: false,
    evidence,
    generationId: generation.generationId,
    nodeVersion: process.version,
    platform,
    pnpmVersion,
    pnpmVersionSource: "repository-policy",
    runId,
    safeSnapshotId: snapshot.safeSnapshotId,
    safeSnapshotSha256: snapshot.safeSnapshotSha256,
    schemaVersion: 2,
    startedAt,
    status: "PASS",
    toolchainPolicy,
    versionEvidence,
    versionProbe,
    ...(repeatAttempt === undefined ? {} : { repeatAttempt }),
  };
  await requireCandidate(git, candidate);
  await requireCleanWorktree(git);
  await writeJsonAtomic(resultPath, record);
  if (repeatAttempt === undefined) {
    await writeM5AEvidenceGeneration(localRoot, {
      ...generation,
      status: "CANONICAL_PASS",
      updatedAt: record.completedAt,
    });
  }
  await requireCandidate(git, candidate);
  await requireCleanWorktree(git);
  return record;
}

export function parseCanonicalArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--expected-candidate") {
      options.expectedCandidate = args[++index];
      continue;
    }
    if (value === "--repeat-attempt") {
      options.repeatAttempt = Number(args[++index]);
      continue;
    }
    if (value === "--run-id") {
      options.runId = args[++index];
      continue;
    }
    if (value === "--generation-id") {
      options.generationId = args[++index];
      continue;
    }
    throw new TypeError(`Unknown M5A canonical argument: ${value}`);
  }
  return options;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5ACanonical(parseCanonicalArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
