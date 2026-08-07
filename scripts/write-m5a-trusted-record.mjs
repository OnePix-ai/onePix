import { arch as hostArchitecture, platform as hostPlatform } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  M5A_RUNTIME_TARGETS,
  parseM5ATrustedRecord,
  sha256,
} from "./m5a/evidence-schema.mjs";
import {
  createM5AEvidenceStore,
  writeM5AEvidenceAtomic,
} from "./m5a/evidence-store.mjs";
import {
  captureM5ABootstrapSnapshot,
  createM5AExecutionContext,
} from "./m5a/execution-context.mjs";
import { captureM5AGitSnapshot } from "./m5a/git-snapshot.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRootDefault = dirname(dirname(scriptPath));

function invalidTrustedEvidence() {
  throw new TypeError("M5A trusted evidence options are invalid");
}

function requiredEnvironment(environment, name) {
  const value = environment?.[name];
  if (typeof value !== "string" || value.length < 1 || value.length > 512) {
    invalidTrustedEvidence();
  }
  return value;
}

function containedPath(root, value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 4_096) {
    invalidTrustedEvidence();
  }
  const path = isAbsolute(value) ? resolve(value) : resolve(root, value);
  const child = relative(root, path);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    invalidTrustedEvidence();
  }
  return { path, relativePath: child.split(sep).join("/") };
}

function runtimeTarget(platform, architecture) {
  const value = `${platform}-${architecture}`;
  if (!M5A_RUNTIME_TARGETS.includes(value)) invalidTrustedEvidence();
  return value;
}

async function defaultGitSnapshot(repositoryRoot) {
  const snapshot = captureM5ABootstrapSnapshot();
  const context = await createM5AExecutionContext({
    repositoryRoot,
    snapshot,
  });
  return captureM5AGitSnapshot(context);
}

export async function writeM5ATrustedRecord(options, dependencies = {}) {
  const repositoryRoot = resolve(
    dependencies.repositoryRoot ?? repositoryRootDefault,
  );
  const environment = dependencies.environment ?? process.env;
  const candidate = requiredEnvironment(
    environment,
    "ONEPIX_EVIDENCE_CANDIDATE",
  );
  const workflowRef = requiredEnvironment(environment, "GITHUB_WORKFLOW_REF");
  const workflowSha = requiredEnvironment(environment, "GITHUB_WORKFLOW_SHA");
  const runId = requiredEnvironment(environment, "GITHUB_RUN_ID");
  const runAttempt = requiredEnvironment(environment, "GITHUB_RUN_ATTEMPT");
  const job = requiredEnvironment(environment, "GITHUB_JOB");
  const producerResult = requiredEnvironment(
    environment,
    "ONEPIX_M5A_PRODUCER_RESULT",
  );
  const lane = options?.lane;
  const selectedRuntimeTarget = options?.runtimeTarget;
  const platform = dependencies.platform ?? hostPlatform();
  const architecture = dependencies.architecture ?? hostArchitecture();
  const actualRuntimeTarget = runtimeTarget(platform, architecture);
  if (
    !["contract", "package"].includes(lane) ||
    typeof options?.output !== "string" ||
    typeof options?.subject !== "string" ||
    (lane === "contract" && selectedRuntimeTarget !== undefined) ||
    (
      lane === "package" &&
      (
        !M5A_RUNTIME_TARGETS.includes(selectedRuntimeTarget) ||
        selectedRuntimeTarget !== actualRuntimeTarget
      )
    ) ||
    job !== (lane === "contract" ? "m5a-contract" : "package") ||
    producerResult !== "success" ||
    workflowSha !== candidate
  ) {
    invalidTrustedEvidence();
  }
  const output = containedPath(repositoryRoot, options.output);
  const subject = containedPath(repositoryRoot, options.subject);
  const store = await createM5AEvidenceStore(repositoryRoot);
  const subjectBytes = await store.readRegularBounded(
    subject.relativePath,
    64 * 1_024 * 1_024,
  );
  const observed = dependencies.gitHead === undefined
    ? await defaultGitSnapshot(repositoryRoot)
    : { candidate: await dependencies.gitHead(), dirty: false };
  if (observed.candidate !== candidate || observed.dirty) {
    invalidTrustedEvidence();
  }
  const repository =
    /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/\.github\/workflows\/desktop-build\.yml@/u
      .exec(workflowRef)?.[1];
  if (repository === undefined) invalidTrustedEvidence();
  const record = parseM5ATrustedRecord({
    candidate,
    created_at: (dependencies.now?.() ?? new Date()).toISOString(),
    invocation_id:
      `https://github.com/${repository}/actions/runs/${runId}/attempts/${runAttempt}`,
    job,
    lane,
    platform: actualRuntimeTarget,
    producer_result: producerResult,
    repository,
    run_attempt: runAttempt,
    run_id: runId,
    runtime_target: lane === "package" ? selectedRuntimeTarget : null,
    schema_version: 2,
    source_digest: candidate,
    status: "PASS",
    subject_path: subject.relativePath,
    subject_sha256: sha256(subjectBytes),
    trust_scope: "github-actions-attested-v1",
    workflow_ref: workflowRef,
    workflow_sha: workflowSha,
  });
  await writeM5AEvidenceAtomic(store, output.relativePath, record);
  return record;
}

export function parseM5ATrustedRecordArgs(args) {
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
      invalidTrustedEvidence();
    }
    seen.add(name);
    if (name === "--lane") options.lane = value;
    else if (name === "--output") options.output = value;
    else if (name === "--subject") options.subject = value;
    else if (name === "--runtime-target") options.runtimeTarget = value;
    else invalidTrustedEvidence();
  }
  if (
    args.length === 0 ||
    args.length % 2 !== 0 ||
    options.lane === undefined ||
    options.output === undefined ||
    options.subject === undefined
  ) {
    invalidTrustedEvidence();
  }
  return Object.freeze(options);
}

if (process.argv[1] === scriptPath) {
  try {
    await writeM5ATrustedRecord(
      parseM5ATrustedRecordArgs(process.argv.slice(2)),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
