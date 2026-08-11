import { randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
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
  runWithPROVIDER_CORENetworkAudit,
} from "./quality/provider-core/network-guard.mjs";
import { readPROVIDER_CORECandidateToolchainPolicy } from "./quality/provider-core/toolchain-policy.mjs";
import {
  canonicalJson,
  parsePROVIDER_CORECanonicalRecord,
  parsePROVIDER_COREGenerationRecord,
  parsePROVIDER_COREAttemptRecord,
  samePROVIDER_COREIdentity,
  sha256,
} from "./quality/provider-core/evidence-schema.mjs";
import {
  createPROVIDER_COREEvidenceStore,
  readPROVIDER_COREEvidenceRecord,
  resetPROVIDER_COREEvidenceRoot,
  transitionPROVIDER_COREGeneration,
  writePROVIDER_COREEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import {
  capturePROVIDER_COREBootstrapSnapshot,
  createPROVIDER_COREExecutionContext,
  deepFreeze,
} from "./quality/provider-core/execution-context.mjs";
import { capturePROVIDER_COREGitSnapshot } from "./quality/provider-core/git-snapshot.mjs";
import { runPROVIDER_COREBoundedProcess } from "./quality/provider-core/bounded-process.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));
const toolchainPolicyScript = "scripts/quality/provider-core/toolchain-policy.mjs";
const candidatePattern = /^[a-f0-9]{40}$/u;
const generationPattern =
  /^provider-core-generation-[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const runIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){1,7}$/u;

export const PROVIDER_CORE_CANONICAL_COMMANDS = Object.freeze([
  Object.freeze(["pnpm", Object.freeze(["test:provider-core"])]),
  Object.freeze(["pnpm", Object.freeze(["test:provider-core:coverage"])]),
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
const PROVIDER_CORE_CANONICAL_PHASES = Object.freeze([
  "test",
  "coverage",
  "integration",
  "renderer",
  "renderer-layout",
  "build",
  "e2e",
]);

export function commandSha256(executable, args) {
  return sha256(JSON.stringify([executable, args]));
}

export function canonicalCommandSetSha256() {
  return sha256(JSON.stringify(PROVIDER_CORE_CANONICAL_COMMANDS));
}

export function safeSnapshotIdentity(indexBytes) {
  const safeSnapshotSha256 = sha256(Buffer.from(indexBytes));
  return Object.freeze({
    safeSnapshotId: `provider-core_safe_snapshot_${safeSnapshotSha256}`,
    safeSnapshotSha256,
  });
}

export function validatePROVIDER_CORERunId(runId) {
  if (
    typeof runId !== "string" ||
    runId.length < 8 ||
    runId.length > 96 ||
    isAbsolute(runId) ||
    !runIdPattern.test(runId)
  ) {
    throw new TypeError("PROVIDER_CORE canonical run id is invalid");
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
    throw new TypeError("PROVIDER_CORE evidence path escapes its root");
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
    throw new Error("PROVIDER_CORE repository toolchain policy output is invalid");
  }
  if (
    policy === null ||
    typeof policy !== "object" ||
    policy.kind !== "provider-core-repository-toolchain-policy" ||
    policy.schemaVersion !== 2 ||
    !candidatePattern.test(policy.candidate ?? "")
  ) {
    throw new Error("PROVIDER_CORE repository toolchain policy output is invalid");
  }
  return policy;
}

async function spawnCapture(executable, args, options = {}) {
  let output = "";
  const result = await runPROVIDER_COREBoundedProcess(executable, args, {
    cwd: options.cwd,
    env: options.env,
    input: typeof options.input === "string" ? options.input : undefined,
    maxInputBytes: 16 * 1024 * 1024,
    maxStderrBytes: 16 * 1024 * 1024,
    maxStdoutBytes: 64 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024,
    onChunk(_kind, chunk) {
      const text = chunk.toString("utf8");
      output += text;
      if (options.forward !== false) process.stdout.write(text);
    },
  });
  if (result.signal !== null) {
    return {
      exitCode: 1,
      output: `${output}\nProcess terminated by ${result.signal}\n`,
    };
  }
  return { exitCode: result.code ?? 1, output };
}

async function gitSnapshot(executionContext, dependencies) {
  const runGit = dependencies.git === undefined
    ? dependencies.runGit
    : async ({ args }) => Buffer.from(
      await dependencies.git(args.slice(2)),
    );
  return capturePROVIDER_COREGitSnapshot(executionContext, {
    ...(runGit === undefined ? {} : { runGit }),
    untrackedFiles: "all",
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
    await createPROVIDER_COREExecutionContext({
      repositoryRoot,
      snapshot: capturePROVIDER_COREBootstrapSnapshot(
        dependencies.runtime ?? process,
      ),
    }, dependencies);
  const snapshot = await gitSnapshot(executionContext, dependencies);
  if (!candidatePattern.test(snapshot.candidate) || snapshot.dirty) {
    throw new Error(
      snapshot.dirty
        ? "PROVIDER_CORE canonical gate rejects a dirty tracked worktree"
        : "PROVIDER_CORE candidate is not a full Git commit",
    );
  }
  if (
    options.expectedCandidate !== undefined &&
    options.expectedCandidate !== snapshot.candidate
  ) {
    throw new Error(
      "PROVIDER_CORE canonical candidate does not match the requested candidate",
    );
  }
  const candidateToolchain = await (
    dependencies.readCandidateToolchainPolicy ??
    readPROVIDER_CORECandidateToolchainPolicy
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
    throw new Error("PROVIDER_CORE candidate toolchain policy is invalid");
  }
  const generationId = options.generationId ??
    `provider-core-generation-${randomUUID()}`;
  if (!generationPattern.test(generationId)) {
    throw new TypeError("PROVIDER_CORE repeat attempt generation id is invalid");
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
    architecture: dependencies.architecture ?? executionContext.architecture,
    environment: normalizeColorEnvironment(
      dependencies.env ?? executionContext.environment,
    ),
    executionContext,
    identity,
    nodeVersion: dependencies.nodeVersion ?? process.version,
    platform: dependencies.platform ?? executionContext.platform,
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
    throw new Error("PROVIDER_CORE candidate or snapshot changed during canonical run");
  }
}

export function resolvePROVIDER_CORECanonicalInvocation(
  commandIndex,
  repositoryRoot,
  dependencies = {},
) {
  const command = PROVIDER_CORE_CANONICAL_COMMANDS[commandIndex];
  if (command === undefined) {
    throw new TypeError("PROVIDER_CORE canonical command index is invalid");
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
            ? "run-provider-core-tests.mjs"
            : "run-provider-core-coverage.mjs",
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

export function resolvePROVIDER_COREToolchainPolicyInvocation(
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
    const current = await readPROVIDER_COREEvidenceRecord(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    );
    if (
      !samePROVIDER_COREIdentity(current, identity) ||
      ["audited", "failed"].includes(current.status)
    ) {
      return;
    }
    await transitionPROVIDER_COREGeneration(store, current, {
      ...current,
      status: "failed",
      updated_at: clock.now().toISOString(),
    });
  } catch {
    // The original gate failure remains authoritative.
  }
}

export async function runPROVIDER_CORECanonical(options = {}, dependencies = {}) {
  const runId = validatePROVIDER_CORERunId(options.runId ?? `provider-core-${randomUUID()}`);
  const repeatAttempt = options.repeatAttempt;
  if (
    repeatAttempt !== undefined &&
    (
      !Number.isSafeInteger(repeatAttempt) ||
      repeatAttempt < 1 ||
      repeatAttempt > 20
    )
  ) {
    throw new TypeError("PROVIDER_CORE repeat attempt must be between 1 and 20");
  }
  const clock = dependencies.clock ?? { now: () => new Date() };
  const context = await createCanonicalContext(options, dependencies);
  const requestedEvidenceRoot = resolve(
    options.evidenceRoot ?? dependencies.evidenceRoot ??
      context.repositoryRoot,
  );
  const evidenceRoot = await realpath(requestedEvidenceRoot);
  const prefix = [
    "test-results",
    "provider-core",
    context.identity.candidate,
    "local",
  ].join("/");
  const localRoot = containedPath(evidenceRoot, ...prefix.split("/"));
  const store = repeatAttempt === undefined
    ? await resetPROVIDER_COREEvidenceRoot(localRoot, evidenceRoot)
    : await createPROVIDER_COREEvidenceStore(localRoot, {
      trustedRoot: evidenceRoot,
    });
  let generation;
  if (repeatAttempt === undefined) {
    const claimedAt = clock.now().toISOString();
    generation = parsePROVIDER_COREGenerationRecord({
      ...context.identity,
      claimed_at: claimedAt,
      status: "claimed",
      updated_at: claimedAt,
    });
    await writePROVIDER_COREEvidenceAtomic(store, "generation.json", generation);
    generation = await transitionPROVIDER_COREGeneration(store, generation, {
      ...generation,
      status: "canonical-running",
      updated_at: clock.now().toISOString(),
    });
  } else {
    generation = await readPROVIDER_COREEvidenceRecord(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    );
    if (
      generation.status !== "repeat-running" ||
      !samePROVIDER_COREIdentity(generation, context.identity)
    ) {
      throw new Error(
        "PROVIDER_CORE evidence generation does not match the active run",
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
      ((run, auditContext) => runWithPROVIDER_CORENetworkAudit(run, {
        allowedNodeEntrypoints: auditContext.allowedNodeEntrypoints,
        auditPath: auditContext.auditPath,
        env: auditContext.env,
        executionContext: context.executionContext,
        phase: auditContext.phase,
        ...(dependencies.networkAudit ?? {}),
      }));
    const startedAt = clock.now().toISOString();
    const versionStartedAt = clock.now().toISOString();
    const versionInvocation =
      dependencies.toolchainPolicyInvocation?.(context.repositoryRoot) ??
      resolvePROVIDER_COREToolchainPolicyInvocation(context.repositoryRoot, {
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
          phase: "repository-policy",
        },
      );
    const versionCompletedAt = clock.now().toISOString();
    if (versionResult.exitCode !== 0) {
      throw new Error("Unable to read guarded repository toolchain policy");
    }
    const policy = toolchainPolicyOutput(versionResult.output);
    if (canonicalJson(policy) !== canonicalJson(context.policy)) {
      throw new Error(
        "PROVIDER_CORE guarded repository toolchain policy does not match candidate",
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
      of PROVIDER_CORE_CANONICAL_COMMANDS.entries()
    ) {
      await recheckContext(context, dependencies);
      const invocation = dependencies.canonicalInvocation?.(
        index,
        context.repositoryRoot,
      ) ?? resolvePROVIDER_CORECanonicalInvocation(index, context.repositoryRoot, {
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
          phase: PROVIDER_CORE_CANONICAL_PHASES[index],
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
          `PROVIDER_CORE canonical command ${index + 1} failed with exit ${result.exitCode}`,
        );
      }
      if (index < 2 && audit.nestedSessions < 1) {
        throw new Error(
          "PROVIDER_CORE canonical test gates require nested audit evidence",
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
      ? parsePROVIDER_CORECanonicalRecord(record)
      : parsePROVIDER_COREAttemptRecord(record);
    await recheckContext(context, dependencies);
    await writePROVIDER_COREEvidenceAtomic(
      store,
      repeatAttempt === undefined
        ? "canonical.json"
        : `attempt-${String(repeatAttempt).padStart(2, "0")}.json`,
      validated,
    );
    if (repeatAttempt === undefined) {
      await transitionPROVIDER_COREGeneration(store, generation, {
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

export async function readPROVIDER_COREEvidenceGeneration(localRoot) {
  const store = await createPROVIDER_COREEvidenceStore(resolve(localRoot));
  try {
    return await readPROVIDER_COREEvidenceRecord(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    );
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error(
        "PROVIDER_CORE repeat requires a completed canonical generation",
      );
    }
    throw error;
  }
}

export function assertPROVIDER_COREEvidenceGeneration(generation, expected) {
  const parsed = parsePROVIDER_COREGenerationRecord(generation);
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
      "PROVIDER_CORE evidence generation does not match the active run",
    );
  }
  return parsed;
}

export async function writePROVIDER_COREEvidenceGeneration(localRoot, generation) {
  const store = await createPROVIDER_COREEvidenceStore(resolve(localRoot));
  await writePROVIDER_COREEvidenceAtomic(
    store,
    "generation.json",
    parsePROVIDER_COREGenerationRecord(generation),
  );
  return generation;
}

export async function assertPROVIDER_COREEvidencePaths(evidenceRoot, localRoot) {
  containedPath(evidenceRoot, relative(evidenceRoot, localRoot));
  await createPROVIDER_COREEvidenceStore(resolve(localRoot));
}

export async function resetEvidenceGeneration(evidenceRoot, localRoot) {
  const trustedRoot = await realpath(resolve(evidenceRoot));
  containedPath(trustedRoot, relative(trustedRoot, resolve(localRoot)));
  await resetPROVIDER_COREEvidenceRoot(resolve(localRoot), trustedRoot);
}

export async function writeJsonAtomic(path, value) {
  const store = await createPROVIDER_COREEvidenceStore(dirname(resolve(path)));
  return writePROVIDER_COREEvidenceAtomic(store, basename(resolve(path)), value);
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
      throw new TypeError("PROVIDER_CORE canonical arguments are invalid");
    }
    seen.add(name);
    if (name === "--expected-candidate") options.expectedCandidate = value;
    else if (name === "--repeat-attempt") options.repeatAttempt = Number(value);
    else if (name === "--run-id") options.runId = value;
    else if (name === "--generation-id") options.generationId = value;
    else throw new TypeError(`Unknown PROVIDER_CORE canonical argument: ${name}`);
  }
  if (args.length % 2 !== 0) {
    throw new TypeError("PROVIDER_CORE canonical arguments are invalid");
  }
  return options;
}
