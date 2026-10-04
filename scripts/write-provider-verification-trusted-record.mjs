import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseProviderVerificationAuditRecord,
} from "./quality/provider-verification/local-evidence.mjs";
import {
  parseProviderVerificationMediaSubject,
  parseProviderVerificationTrustedWrapper,
} from "./quality/provider-verification/media-evidence.mjs";
import { assertProviderVerificationSafeEvidenceBytes } from "./quality/provider-verification/redaction.mjs";
import {
  createProviderCoreEvidenceStore,
  writeProviderCoreEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import {
  isProviderCoreCandidate,
  parseJsonExact,
  sha256,
} from "./quality/provider-core/evidence-schema.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRootDefault = dirname(dirname(scriptPath));

function invalid() {
  throw new TypeError("ProviderVerification trusted evidence options are invalid");
}

function requiredEnvironment(environment, name) {
  const value = environment?.[name];
  if (typeof value !== "string" || value.length < 1 || value.length > 512) {
    invalid();
  }
  return value;
}

function containedPath(root, value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 4_096) {
    invalid();
  }
  const path = isAbsolute(value) ? resolve(value) : resolve(root, value);
  const child = relative(root, path);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) invalid();
  return { path, relativePath: child.split(sep).join("/") };
}

function lanePolicy(lane, candidate) {
  if (lane === "local-gate") {
    return Object.freeze({
      job: "provider-verification-local",
      output: "test-results/provider-verification/trusted/local-gate.json",
      subject: `test-results/provider-verification/${candidate}/local/audit.json`,
      subjectName: "provider-verification-local-gate.json",
    });
  }
  if (lane === "media-rc") {
    return Object.freeze({
      job: "provider-verification-media-rc",
      output: "test-results/provider-verification/trusted/media-rc.json",
      subject: "test-results/provider-verification/trusted/media-subject.json",
      subjectName: "provider-verification-media-subject.json",
    });
  }
  invalid();
}

export async function writeProviderVerificationTrustedRecord(options, dependencies = {}) {
  const root = resolve(dependencies.repositoryRoot ?? repositoryRootDefault);
  const environment = dependencies.environment ?? process.env;
  const candidate = requiredEnvironment(environment, "ONEPIX_PROVIDER_VERIFICATION_CANDIDATE");
  const workflowRef = requiredEnvironment(environment, "GITHUB_WORKFLOW_REF");
  const workflowSha = requiredEnvironment(environment, "GITHUB_WORKFLOW_SHA");
  const runId = requiredEnvironment(environment, "GITHUB_RUN_ID");
  const runAttempt = requiredEnvironment(environment, "GITHUB_RUN_ATTEMPT");
  const job = requiredEnvironment(environment, "GITHUB_JOB");
  const producerResult = requiredEnvironment(
    environment,
    "ONEPIX_PROVIDER_VERIFICATION_PRODUCER_RESULT",
  );
  if (!isProviderCoreCandidate(candidate)) invalid();
  const policy = lanePolicy(options?.lane, candidate);
  if (
    workflowSha !== candidate ||
    producerResult !== "success" ||
    job !== policy.job ||
    options?.output !== policy.output ||
    options?.subject !== policy.subject
  ) invalid();
  const repository =
    /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/\.github\/workflows\/desktop-build\.yml@/u
      .exec(workflowRef)?.[1];
  if (repository === undefined) invalid();

  const output = containedPath(root, options.output);
  const subject = containedPath(root, options.subject);
  const store = await createProviderCoreEvidenceStore(root);
  const subjectBytes = await store.readRegularBounded(
    subject.relativePath,
    1 * 1_024 * 1_024,
  );
  const value = parseJsonExact(subjectBytes, 1 * 1_024 * 1_024);
  if (options.lane === "local-gate") {
    const parsed = parseProviderVerificationAuditRecord(value);
    if (parsed.candidate !== candidate || parsed.status !== "PASS") invalid();
  } else {
    const parsed = parseProviderVerificationMediaSubject(value);
    if (
      parsed.candidate !== candidate ||
      !["PASSED", "BUDGET_BLOCKED"].includes(parsed.terminal_status)
    ) {
      invalid();
    }
  }
  const secret = environment.ONEPIX_RC_DASHSCOPE_API_KEY;
  assertProviderVerificationSafeEvidenceBytes([{
    bytes: subjectBytes,
    name: policy.subjectName,
  }], {
    forbiddenValues:
      typeof secret === "string" && secret.length >= 4 ? [secret] : [],
  });
  const record = parseProviderVerificationTrustedWrapper({
    candidate,
    created_at: (dependencies.now?.() ?? new Date()).toISOString(),
    invocation_id:
      `https://github.com/${repository}/actions/runs/${runId}/attempts/${runAttempt}`,
    job,
    lane: options.lane,
    producer_result: producerResult,
    repository,
    run_attempt: runAttempt,
    run_id: runId,
    schema_version: 1,
    source_digest: candidate,
    status: "PASS",
    subject_path: policy.subjectName,
    subject_sha256: sha256(subjectBytes),
    trust_scope: "github-actions-attested-v1",
    workflow_ref: workflowRef,
    workflow_sha: workflowSha,
  });
  await writeProviderCoreEvidenceAtomic(store, output.relativePath, record);
  return record;
}

export function parseProviderVerificationTrustedRecordArgs(args) {
  const options = {};
  const seen = new Set();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (
      typeof name !== "string" ||
      typeof value !== "string" ||
      seen.has(name)
    ) invalid();
    seen.add(name);
    if (name === "--lane") options.lane = value;
    else if (name === "--output") options.output = value;
    else if (name === "--subject") options.subject = value;
    else invalid();
  }
  if (
    args.length !== 6 ||
    options.lane === undefined ||
    options.output === undefined ||
    options.subject === undefined
  ) invalid();
  return Object.freeze(options);
}

if (process.argv[1] === scriptPath) {
  try {
    await writeProviderVerificationTrustedRecord(
      parseProviderVerificationTrustedRecordArgs(process.argv.slice(2)),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
