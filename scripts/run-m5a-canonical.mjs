import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { arch as hostArchitecture, platform as hostPlatform } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithM5ANetworkAudit,
} from "./m5a-network-guard.mjs";
import { readM5ACandidateToolchainPolicy } from "./m5a-toolchain-policy.mjs";
import {
  canonicalJson,
  parseM5ACanonicalRecord,
  parseM5AGenerationRecord,
  parseM5AAttemptRecord,
  sameM5AIdentity,
  sha256,
} from "./m5a/evidence-schema.mjs";
import {
  createM5AEvidenceStore,
  readM5AEvidenceRecord,
  resetM5AEvidenceRoot,
  transitionM5AGeneration,
  writeM5AEvidenceAtomic,
} from "./m5a/evidence-store.mjs";
import {
  captureM5ABootstrapSnapshot,
  createM5AExecutionContext,
  deepFreeze,
} from "./m5a/execution-context.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));
const toolchainPolicyScript = "scripts/m5a-toolchain-policy.mjs";
const candidatePattern = /^[a-f0-9]{40}$/u;
const generationPattern =
  /^m5a-generation-[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const runIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){1,7}$/u;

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

export function commandSha256(executable, args) {
  return sha256(JSON.stringify([executable, args]));
}

export function canonicalCommandSetSha256() {
  return sha256(JSON.stringify(M5A_CANONICAL_COMMANDS));
}

export function safeSnapshotIdentity(indexBytes) {
  const safeSnapshotSha256 = sha256(Buffer.from(indexBytes));
  return Object.freeze({
    safeSnapshotId: `m5a_safe_snapshot_${safeSnapshotSha256}`,
    safeSnapshotSha256,
  });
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

function toolchainPolicyOutput(output) {
  let policy;
  try {
    if (
      typeof output !== "string" ||
      !output.endsWith("\n") ||
      output.slice(0, -1).includes("\n")
    ) {
      throw new Error("invalid");
    }
    policy = JSON.parse(output);
  } catch {
    throw new Error("M5A repository toolchain policy output is invalid");
  }
  if (
    policy === null ||
    typeof policy !== "object" ||
    policy.kind !== "m5a-repository-toolchain-policy" ||
    policy.schemaVersion !== 2 ||
    !candidatePattern.test(policy.candidate ?? "")
  ) {
    throw new Error("M5A repository toolchain policy output is invalid");
  }
  return policy;
}

function spawnCapture(executable, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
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
        resolvePromise({
          exitCode: 1,
          output: `${output}\nProcess terminated by ${signal}\n`,
        });
        return;
      }
      resolvePromise({ exitCode: code ?? 1, output });
    });
  });
}

function spawnGit(context, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(context.gitExecutable, [
      "-C",
      context.repositoryRoot,
      ...args,
    ], {
      env: context.gitEnvironment,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null || code !== 0) {
        reject(new Error(
          Buffer.concat(stderr).toString("utf8") ||
          `M5A Git command failed: ${args.join(" ")}`,
        ));
        return;
      }
      resolvePromise(Buffer.concat(stdout));
    });
  });
}

async function gitSnapshot(executionContext, dependencies) {
  if (dependencies.git !== undefined) {
    const candidate = await dependencies.git(["rev-parse", "HEAD"]);
    const status = await dependencies.git([
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]);
    const indexBytes = Buffer.from(await dependencies.git(["ls-files", "-s"]));
    return Object.freeze({
      candidate,
      dirty: status !== "",
      indexBytes,
      ...safeSnapshotIdentity(indexBytes),
    });
  }
  const candidate = (await spawnGit(
    executionContext,
    ["rev-parse", "HEAD"],
  )).toString("utf8").trim();
  const status = await spawnGit(executionContext, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=no",
  ]);
  const indexBytes = await spawnGit(
    executionContext,
    ["ls-files", "-s", "-z"],
  );
  return Object.freeze({
    candidate,
    dirty: status.length !== 0,
    indexBytes,
    ...safeSnapshotIdentity(indexBytes),
  });
}

function candidateLockfileSha256(source, policy) {
  const lockfile = source?.files?.find?.(
    ({ path }) => path === "pnpm-lock.yaml",
  );
  if (typeof lockfile?.contentBase64 === "string") {
    return sha256(Buffer.from(lockfile.contentBase64, "base64"));
  }
  return sha256(policy.pnpmLockBlob);
}

async function createCanonicalContext(options, dependencies) {
  if (dependencies.context !== undefined) return dependencies.context;
  if (dependencies.createCanonicalContext !== undefined) {
    return dependencies.createCanonicalContext(options);
  }
  const repositoryRoot = resolve(
    options.repositoryRoot ?? dependencies.repositoryRoot ??
      repositoryRootDefault,
  );
  const executionContext = dependencies.executionContext ??
    await createM5AExecutionContext({
      repositoryRoot,
      snapshot: captureM5ABootstrapSnapshot(
        dependencies.runtime ?? process,
      ),
    }, dependencies);
  const snapshot = await gitSnapshot(executionContext, dependencies);
  if (!candidatePattern.test(snapshot.candidate) || snapshot.dirty) {
    throw new Error(
      snapshot.dirty
        ? "M5A canonical gate rejects a dirty tracked worktree"
        : "M5A candidate is not a full Git commit",
    );
  }
  if (
    options.expectedCandidate !== undefined &&
    options.expectedCandidate !== snapshot.candidate
  ) {
    throw new Error(
      "M5A canonical candidate does not match the requested candidate",
    );
  }
  const candidateToolchain = await (
    dependencies.readCandidateToolchainPolicy ??
    readM5ACandidateToolchainPolicy
  )({
    ...executionContext,
    candidate: snapshot.candidate,
    repositoryRoot,
  });
  const policy = candidateToolchain?.policy;
  const source = candidateToolchain?.source;
  if (
    policy?.candidate !== snapshot.candidate ||
    source?.candidate !== snapshot.candidate
  ) {
    throw new Error("M5A candidate toolchain policy is invalid");
  }
  const generationId = options.generationId ??
    `m5a-generation-${randomUUID()}`;
  if (!generationPattern.test(generationId)) {
    throw new TypeError("M5A repeat attempt generation id is invalid");
  }
  const identity = Object.freeze({
    candidate: snapshot.candidate,
    command_set_sha256: canonicalCommandSetSha256(),
    generation_id: generationId,
    lockfile_sha256: candidateLockfileSha256(source, policy),
    safe_snapshot_id: snapshot.safeSnapshotId,
    safe_snapshot_sha256: snapshot.safeSnapshotSha256,
    schema_version: 2,
    toolchain_policy_sha256: sha256(canonicalJson(policy)),
    trust_scope: "local-controlled-checkout-v1",
  });
  return deepFreeze({
    architecture: dependencies.architecture ?? hostArchitecture(),
    environment: normalizeColorEnvironment(
      dependencies.env ?? executionContext.environment ?? process.env,
    ),
    executionContext,
    identity,
    nodeVersion: dependencies.nodeVersion ?? process.version,
    platform: dependencies.platform ?? hostPlatform(),
    policy,
    policyInput: `${JSON.stringify(source)}\n`,
    repositoryRoot,
    snapshot: {
      candidate: snapshot.candidate,
      dirty: snapshot.dirty,
      safeSnapshotId: snapshot.safeSnapshotId,
      safeSnapshotSha256: snapshot.safeSnapshotSha256,
    },
  });
}

async function recheckContext(context, dependencies) {
  const current = await gitSnapshot(context.executionContext, dependencies);
  if (
    current.candidate !== context.identity.candidate ||
    current.dirty ||
    current.safeSnapshotId !== context.identity.safe_snapshot_id ||
    current.safeSnapshotSha256 !== context.identity.safe_snapshot_sha256
  ) {
    throw new Error("M5A candidate or snapshot changed during canonical run");
  }
}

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
    resolveNodeCliInvocation(packageName, binName, args, {
      ...dependencies,
      repositoryRoot,
    });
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

function commandText(executable, args) {
  return [executable, ...args].join(" ");
}

async function transitionFailed(store, identity, clock) {
  try {
    const current = await readM5AEvidenceRecord(
      store,
      "generation.json",
      parseM5AGenerationRecord,
    );
    if (
      !sameM5AIdentity(current, identity) ||
      ["audited", "failed"].includes(current.status)
    ) {
      return;
    }
    await transitionM5AGeneration(store, current, {
      ...current,
      status: "failed",
      updated_at: clock.now().toISOString(),
    });
  } catch {
    // The original gate failure remains authoritative.
  }
}

export async function runM5ACanonical(options = {}, dependencies = {}) {
  const runId = validateM5ARunId(options.runId ?? `m5a-${randomUUID()}`);
  const repeatAttempt = options.repeatAttempt;
  if (
    repeatAttempt !== undefined &&
    (
      !Number.isSafeInteger(repeatAttempt) ||
      repeatAttempt < 1 ||
      repeatAttempt > 20
    )
  ) {
    throw new TypeError("M5A repeat attempt must be between 1 and 20");
  }
  const clock = dependencies.clock ?? { now: () => new Date() };
  const context = await createCanonicalContext(options, dependencies);
  const evidenceRoot = resolve(
    options.evidenceRoot ?? dependencies.evidenceRoot ??
      context.repositoryRoot,
  );
  const prefix = [
    "test-results",
    "m5a",
    context.identity.candidate,
    "local",
  ].join("/");
  const localRoot = containedPath(evidenceRoot, ...prefix.split("/"));
  const store = repeatAttempt === undefined
    ? await resetM5AEvidenceRoot(localRoot)
    : await createM5AEvidenceStore(localRoot);
  let generation;
  if (repeatAttempt === undefined) {
    const claimedAt = clock.now().toISOString();
    generation = parseM5AGenerationRecord({
      ...context.identity,
      claimed_at: claimedAt,
      status: "claimed",
      updated_at: claimedAt,
    });
    await writeM5AEvidenceAtomic(store, "generation.json", generation);
    generation = await transitionM5AGeneration(store, generation, {
      ...generation,
      status: "canonical-running",
      updated_at: clock.now().toISOString(),
    });
  } else {
    generation = await readM5AEvidenceRecord(
      store,
      "generation.json",
      parseM5AGenerationRecord,
    );
    if (
      generation.status !== "repeat-running" ||
      !sameM5AIdentity(generation, context.identity)
    ) {
      throw new Error(
        "M5A evidence generation does not match the active run",
      );
    }
  }

  const runDirectoryRelative = `runs/${runId}`;
  const runDirectory = join(localRoot, ...runDirectoryRelative.split("/"));
  try {
    await mkdir(dirname(runDirectory), { recursive: true, mode: 0o700 });
    await mkdir(runDirectory, { recursive: false, mode: 0o700 });
    await recheckContext(context, dependencies);
    const execute = dependencies.execute ?? spawnCapture;
    const runNetworkAudit = dependencies.runNetworkAudit ??
      ((run, auditContext) => runWithM5ANetworkAudit(run, {
        allowedNodeEntrypoints: auditContext.allowedNodeEntrypoints,
        auditPath: auditContext.auditPath,
        env: auditContext.env,
        ...(dependencies.networkAudit ?? {}),
      }));
    const startedAt = clock.now().toISOString();
    const versionStartedAt = clock.now().toISOString();
    const versionInvocation =
      dependencies.toolchainPolicyInvocation?.(context.repositoryRoot) ??
      resolveM5AToolchainPolicyInvocation(context.repositoryRoot, {
        ...dependencies,
        execPath: context.executionContext.nodeExecutable,
      });
    const { audit: versionAudit, value: versionResult } =
      await runNetworkAudit(
        (env) => execute(
          versionInvocation.executable,
          versionInvocation.args,
          {
            cwd: context.repositoryRoot,
            env,
            forward: false,
            input: context.policyInput,
          },
        ),
        {
          allowedNodeEntrypoints: [versionInvocation.args[0]],
          auditPath: join(runDirectory, "version.network.jsonl"),
          env: context.environment,
          kind: "version",
        },
      );
    const versionCompletedAt = clock.now().toISOString();
    if (versionResult.exitCode !== 0) {
      throw new Error("Unable to read guarded repository toolchain policy");
    }
    const policy = toolchainPolicyOutput(versionResult.output);
    if (canonicalJson(policy) !== canonicalJson(context.policy)) {
      throw new Error(
        "M5A guarded repository toolchain policy does not match candidate",
      );
    }
    const versionLog = [
      `$ node ${toolchainPolicyScript} --candidate-source-stdin`,
      JSON.stringify(policy),
      "",
    ].join("\n");
    await store.writeAtomic(
      `${runDirectoryRelative}/version.log`,
      Buffer.from(versionLog),
    );
    const versionOutputSha256 = sha256(versionLog);
    const versionProbe = {
      actionSetupSha: policy.actionSetupSha,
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
      policySourceSha256: policy.policySourceSha256,
      startedAt: versionStartedAt,
      workflowSetupCount: policy.workflowSetupCount,
    };
    const versionEvidence = {
      path: `${prefix}/${runDirectoryRelative}/version.log`,
      sha256: versionOutputSha256,
    };
    const commands = [];
    const evidence = [];
    for (
      const [index, [executable, args]]
      of M5A_CANONICAL_COMMANDS.entries()
    ) {
      await recheckContext(context, dependencies);
      const invocation = dependencies.canonicalInvocation?.(
        index,
        context.repositoryRoot,
      ) ?? resolveM5ACanonicalInvocation(index, context.repositoryRoot, {
        ...dependencies,
        execPath: context.executionContext.nodeExecutable,
      });
      const commandStartedAt = clock.now().toISOString();
      const { audit, value: result } = await runNetworkAudit(
        (env) => execute(invocation.executable, invocation.args, {
          cwd: invocation.cwd,
          env,
          forward: true,
        }),
        {
          allowedNodeEntrypoints: [invocation.args[0]],
          auditPath: join(
            runDirectory,
            `command-${String(index + 1).padStart(2, "0")}.network.jsonl`,
          ),
          commandIndex: index,
          env: context.environment,
          kind: "command",
        },
      );
      const commandCompletedAt = clock.now().toISOString();
      const logName =
        `command-${String(index + 1).padStart(2, "0")}.log`;
      const logText = `$ ${commandText(executable, args)}\n${result.output}`;
      await store.writeAtomic(
        `${runDirectoryRelative}/${logName}`,
        Buffer.from(logText),
      );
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
      evidence.push({
        path: `${prefix}/${runDirectoryRelative}/${logName}`,
        sha256: outputSha256,
      });
      if (result.exitCode !== 0) {
        throw new Error(
          `M5A canonical command ${index + 1} failed with exit ${result.exitCode}`,
        );
      }
      if (index < 2 && audit.nestedSessions < 1) {
        throw new Error(
          "M5A canonical test gates require nested audit evidence",
        );
      }
      await recheckContext(context, dependencies);
    }
    const record = {
      architecture: context.architecture,
      commands,
      completedAt: clock.now().toISOString(),
      dirty: false,
      evidence,
      ...context.identity,
      nodeVersion: context.nodeVersion,
      platform: context.platform,
      pnpmVersion: policy.pnpmVersion,
      pnpmVersionSource: "repository-policy",
      runId,
      startedAt,
      status: "PASS",
      toolchainPolicy: policy,
      versionEvidence,
      versionProbe,
      ...(repeatAttempt === undefined
        ? {}
        : { repeatAttempt }),
    };
    const validated = repeatAttempt === undefined
      ? parseM5ACanonicalRecord(record)
      : parseM5AAttemptRecord(record);
    await recheckContext(context, dependencies);
    await writeM5AEvidenceAtomic(
      store,
      repeatAttempt === undefined
        ? "canonical.json"
        : `attempt-${String(repeatAttempt).padStart(2, "0")}.json`,
      validated,
    );
    if (repeatAttempt === undefined) {
      await transitionM5AGeneration(store, generation, {
        ...generation,
        status: "canonical-passed",
        updated_at: validated.completedAt,
      });
    }
    await recheckContext(context, dependencies);
    return validated;
  } catch (error) {
    await transitionFailed(store, context.identity, clock);
    throw error;
  }
}

export async function readM5AEvidenceGeneration(localRoot) {
  const store = await createM5AEvidenceStore(resolve(localRoot));
  try {
    return await readM5AEvidenceRecord(
      store,
      "generation.json",
      parseM5AGenerationRecord,
    );
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error(
        "M5A repeat requires a completed canonical generation",
      );
    }
    throw error;
  }
}

export function assertM5AEvidenceGeneration(generation, expected) {
  const parsed = parseM5AGenerationRecord(generation);
  if (
    (expected.candidate !== undefined &&
      parsed.candidate !== expected.candidate) ||
    (expected.generationId !== undefined &&
      parsed.generation_id !== expected.generationId) ||
    (expected.safeSnapshotId !== undefined &&
      parsed.safe_snapshot_id !== expected.safeSnapshotId) ||
    (expected.safeSnapshotSha256 !== undefined &&
      parsed.safe_snapshot_sha256 !== expected.safeSnapshotSha256) ||
    (expected.status !== undefined && parsed.status !== expected.status)
  ) {
    throw new Error(
      "M5A evidence generation does not match the active run",
    );
  }
  return parsed;
}

export async function writeM5AEvidenceGeneration(localRoot, generation) {
  const store = await createM5AEvidenceStore(resolve(localRoot));
  await writeM5AEvidenceAtomic(
    store,
    "generation.json",
    parseM5AGenerationRecord(generation),
  );
  return generation;
}

export async function assertM5AEvidencePaths(evidenceRoot, localRoot) {
  containedPath(evidenceRoot, relative(evidenceRoot, localRoot));
  await createM5AEvidenceStore(resolve(localRoot));
}

export async function resetEvidenceGeneration(_evidenceRoot, localRoot) {
  await resetM5AEvidenceRoot(resolve(localRoot));
}

export async function writeJsonAtomic(path, value) {
  const store = await createM5AEvidenceStore(dirname(resolve(path)));
  return writeM5AEvidenceAtomic(store, basename(resolve(path)), value);
}

export function parseCanonicalArgs(args) {
  const options = {};
  const seen = new Set();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (
      typeof name !== "string" ||
      typeof value !== "string" ||
      seen.has(name)
    ) {
      throw new TypeError("M5A canonical arguments are invalid");
    }
    seen.add(name);
    if (name === "--expected-candidate") options.expectedCandidate = value;
    else if (name === "--repeat-attempt") options.repeatAttempt = Number(value);
    else if (name === "--run-id") options.runId = value;
    else if (name === "--generation-id") options.generationId = value;
    else throw new TypeError(`Unknown M5A canonical argument: ${name}`);
  }
  if (args.length % 2 !== 0) {
    throw new TypeError("M5A canonical arguments are invalid");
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
