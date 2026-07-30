import { spawn } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseJsonExact,
  parseM5AAttemptRecord,
  parseM5ACanonicalRecord,
  parseM5AGenerationRecord,
  parseM5ARepeatSummaryRecord,
  sameM5AIdentity,
  sha256,
} from "./m5a/evidence-schema.mjs";
import {
  createM5AEvidenceStore,
  readM5AEvidenceRecord,
  transitionM5AGeneration,
  writeM5AEvidenceAtomic,
} from "./m5a/evidence-store.mjs";
import { acquireM5ARepeatClaim } from "./m5a/repeat-claim.mjs";
import { safeSnapshotIdentity, validateM5ARunId } from "./run-m5a-canonical.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));
const candidatePattern = /^[a-f0-9]{40}$/u;

export const M5A_REPEAT_ATTEMPTS = 20;

function spawnInherited(executable, args, cwd, env) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      shell: false,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`M5A repeat attempt terminated by ${signal}`));
        return;
      }
      resolvePromise(code ?? 1);
    });
  });
}

function gitValue(repositoryRoot, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", args, {
      cwd: repositoryRoot,
      env: process.env,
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
          `git ${args.join(" ")} failed`,
        ));
        return;
      }
      resolvePromise(Buffer.concat(stdout).toString("utf8").trim());
    });
  });
}

async function repeatSnapshot(git) {
  const candidate = await git(["rev-parse", "HEAD"]);
  const dirty = await git([
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  const indexBytes = await git(["ls-files", "-s"]);
  return {
    candidate,
    dirty: dirty !== "",
    ...safeSnapshotIdentity(Buffer.from(indexBytes)),
  };
}

async function requireIdentity(git, identity) {
  const snapshot = await repeatSnapshot(git);
  if (
    snapshot.candidate !== identity.candidate ||
    snapshot.dirty ||
    snapshot.safeSnapshotId !== identity.safe_snapshot_id ||
    snapshot.safeSnapshotSha256 !== identity.safe_snapshot_sha256
  ) {
    throw new Error("M5A repeat candidate or snapshot changed");
  }
}

async function assertRegular(path, directory) {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink()) {
    throw new Error("M5A evidence path cannot contain symbolic links");
  }
  if (
    (directory ? !metadata.isDirectory() : !metadata.isFile())
  ) {
    throw new Error("M5A canonical generation contains unexpected evidence");
  }
}

async function assertCanonicalGenerationShape(localRoot, canonicalRunId) {
  const localEntries = await readdir(localRoot);
  const expectedLocal = new Set(["canonical.json", "generation.json", "runs"]);
  if (
    localEntries.length !== expectedLocal.size ||
    localEntries.some((name) => !expectedLocal.has(name))
  ) {
    throw new Error("M5A canonical generation contains unexpected evidence");
  }
  const runsRoot = join(localRoot, "runs");
  await assertRegular(runsRoot, true);
  const runs = await readdir(runsRoot);
  if (runs.length !== 1 || runs[0] !== canonicalRunId) {
    throw new Error("M5A canonical generation contains unexpected evidence");
  }
  const runRoot = join(runsRoot, canonicalRunId);
  await assertRegular(runRoot, true);
  const expectedLogs = new Set([
    "version.log",
    ...Array.from({ length: 7 }, (_value, index) =>
      `command-${String(index + 1).padStart(2, "0")}.log`),
  ]);
  const logs = await readdir(runRoot);
  if (
    logs.length !== expectedLogs.size ||
    logs.some((name) => !expectedLogs.has(name))
  ) {
    throw new Error("M5A canonical generation contains unexpected evidence");
  }
  await Promise.all([
    assertRegular(join(localRoot, "canonical.json"), false),
    assertRegular(join(localRoot, "generation.json"), false),
    ...logs.map((name) => assertRegular(join(runRoot, name), false)),
  ]);
}

async function defaultRunCanonical(attempt, context) {
  const runId =
    `repeat-${String(attempt).padStart(2, "0")}-${context.nonce}`;
  const exitCode = await spawnInherited(
    context.nodeExecutable,
    [
      join(context.repositoryRoot, "scripts", "run-m5a-canonical.mjs"),
      "--expected-candidate",
      context.candidate,
      "--repeat-attempt",
      String(attempt),
      "--generation-id",
      context.generationId,
      "--run-id",
      runId,
    ],
    context.repositoryRoot,
    context.environment,
  );
  if (exitCode !== 0) {
    throw new Error(
      `M5A canonical attempt ${attempt} failed with exit ${exitCode}`,
    );
  }
}

async function transitionFailed(store, identity, now) {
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
      updated_at: now().toISOString(),
    });
  } catch {
    // The repeat failure remains authoritative.
  }
}

export async function runM5ARepeat(dependencies = {}) {
  const repositoryRoot = resolve(
    dependencies.repositoryRoot ?? repositoryRootDefault,
  );
  const git = dependencies.git ??
    ((args) => gitValue(repositoryRoot, args));
  const snapshot = await repeatSnapshot(git);
  if (!candidatePattern.test(snapshot.candidate)) {
    throw new Error("M5A repeat candidate is not a full Git commit");
  }
  if (snapshot.dirty) {
    throw new Error("M5A repeat rejects a dirty tracked worktree");
  }
  const nonce = dependencies.nonce ?? String(Date.now());
  if (!/^[a-z0-9]{8,32}$/u.test(nonce)) {
    throw new TypeError("M5A repeat nonce is invalid");
  }
  const localRoot = join(
    resolve(dependencies.evidenceRoot ?? repositoryRoot),
    "test-results",
    "m5a",
    snapshot.candidate,
    "local",
  );
  const now = dependencies.now ?? (() => new Date());
  const store = await createM5AEvidenceStore(localRoot);
  let generation;
  try {
    generation = await readM5AEvidenceRecord(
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
  if (
    generation.status !== "canonical-passed" ||
    generation.candidate !== snapshot.candidate ||
    generation.safe_snapshot_id !== snapshot.safeSnapshotId ||
    generation.safe_snapshot_sha256 !== snapshot.safeSnapshotSha256
  ) {
    throw new Error(
      "M5A evidence generation does not match the active run",
    );
  }
  let canonical;
  try {
    canonical = await readM5AEvidenceRecord(
      store,
      "canonical.json",
      parseM5ACanonicalRecord,
    );
  } catch (error) {
    throw new Error(
      "M5A repeat requires matching canonical PASS evidence",
      { cause: error },
    );
  }
  if (!sameM5AIdentity(canonical, generation)) {
    throw new Error("M5A repeat requires matching canonical PASS evidence");
  }
  await assertCanonicalGenerationShape(localRoot, canonical.runId);
  const acquire = dependencies.acquireRepeatClaim ?? acquireM5ARepeatClaim;
  const claim = await acquire(localRoot, {
    candidate: generation.candidate,
    generationId: generation.generation_id,
  }, dependencies.claimDependencies);
  let failure;
  try {
    generation = await transitionM5AGeneration(store, generation, {
      ...generation,
      status: "repeat-running",
      updated_at: now().toISOString(),
    });
    const attempts = [];
    const startedAt = now().toISOString();
    for (let attempt = 1; attempt <= M5A_REPEAT_ATTEMPTS; attempt += 1) {
      await requireIdentity(git, generation);
      const runId =
        `repeat-${String(attempt).padStart(2, "0")}-${nonce}`;
      validateM5ARunId(runId);
      const context = Object.freeze({
        candidate: generation.candidate,
        environment: dependencies.environment ?? process.env,
        generationId: generation.generation_id,
        localRoot,
        nodeExecutable: dependencies.nodeExecutable ?? process.execPath,
        nonce,
        repositoryRoot,
      });
      await (
        dependencies.runCanonical?.(attempt, context) ??
        defaultRunCanonical(attempt, context)
      );
      await requireIdentity(git, generation);
      const path =
        `attempt-${String(attempt).padStart(2, "0")}.json`;
      const bytes = await store.readRegularBounded(path);
      const record = parseM5AAttemptRecord(
        parseJsonExact(bytes),
      );
      if (
        !sameM5AIdentity(record, generation) ||
        record.repeatAttempt !== attempt ||
        record.runId !== runId
      ) {
        throw new Error(
          `M5A canonical attempt ${attempt} is not candidate-bound PASS evidence`,
        );
      }
      attempts.push({
        attempt,
        candidate: record.candidate,
        commandOutputHashes: record.evidence.map(
          ({ sha256: digest }) => digest,
        ),
        evidenceSha256: sha256(bytes),
        runId: record.runId,
        status: record.status,
      });
    }
    if (
      attempts.length !== M5A_REPEAT_ATTEMPTS ||
      new Set([
        canonical.runId,
        ...attempts.map(({ runId }) => runId),
      ]).size !== M5A_REPEAT_ATTEMPTS + 1
    ) {
      throw new Error(
        "M5A repeat requires exactly 20 unique PASS attempts",
      );
    }
    const summary = parseM5ARepeatSummaryRecord({
      attemptSetSha256: sha256(JSON.stringify(attempts)),
      attempts,
      completedAt: now().toISOString(),
      ...Object.fromEntries([
        "candidate",
        "command_set_sha256",
        "generation_id",
        "lockfile_sha256",
        "safe_snapshot_id",
        "safe_snapshot_sha256",
        "schema_version",
        "toolchain_policy_sha256",
        "trust_scope",
      ].map((key) => [key, generation[key]])),
      startedAt,
      status: "PASS",
    });
    await requireIdentity(git, generation);
    await writeM5AEvidenceAtomic(store, "repeat-summary.json", summary);
    await transitionM5AGeneration(store, generation, {
      ...generation,
      status: "repeat-passed",
      updated_at: summary.completedAt,
    });
    await requireIdentity(git, generation);
    return summary;
  } catch (error) {
    failure = error;
    await transitionFailed(store, generation, now);
    throw error;
  } finally {
    try {
      await claim.release();
    } catch (cleanupError) {
      if (failure === undefined) throw cleanupError;
      throw new AggregateError(
        [failure, cleanupError],
        "M5A repeat failed and claim cleanup also failed",
      );
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5ARepeat();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
