import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as providerCoreAuditModule from "../../scripts/quality/provider-core/audit.runtime.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as evidenceSchemaModule from "../../scripts/quality/provider-core/evidence-schema.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as evidenceStoreModule from "../../scripts/quality/provider-core/evidence-store.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as sensitiveSourcePolicyModule from "../../scripts/quality/provider-core/sensitive-source-policy.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as packageVerifierModule from "../../scripts/verify-package.runtime.mjs";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/workflow-providers/provider-source-paths.mjs";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/direct-media-providers/provider-source-paths.mjs";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/speech-providers/provider-source-paths.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { PROVIDER_CORE_CANONICAL_COMMANDS, canonicalCommandSetSha256 } from "../../scripts/run-provider-core-canonical.runtime.mjs";

const {
  auditProviderCore,
  collectProviderCoreEvidenceTree,
  markGenerationAudited,
  runProviderCoreAudit,
  validateProviderCoreEvidence: validateProviderCoreEvidenceRaw,
  validateProviderCorePackageOutput,
  validateProviderCoreTrustedEvidence,
  verifyProviderCoreAttestation,
} = providerCoreAuditModule;
const {
  canonicalJson,
  parseProviderCoreAttemptRecord,
  parseProviderCoreCanonicalRecord,
  parseProviderCoreGenerationRecord,
  parseProviderCoreRepeatSummaryRecord,
  parseProviderCoreTrustedRecord,
} = evidenceSchemaModule;
const { PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS } = evidenceStoreModule;
const { PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST } = sensitiveSourcePolicyModule;
const { assertNoProviderTestMaterial } = packageVerifierModule;
const execFileAsync = promisify(execFile);

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const candidate = "a".repeat(40);
const gitIndexFixture =
  "100644 1111111111111111111111111111111111111111 0\tpackage.json";
const snapshotHash = createHash("sha256").update(gitIndexFixture).digest("hex");
const safeSnapshotId = `provider-core_safe_snapshot_${snapshotHash}`;
const generationId = "provider-core-generation-11111111-1111-4111-8111-111111111111";
const canonicalBaseMs = Date.parse("2026-07-29T01:00:00.000Z");
const summaryStartedMs = Date.parse("2026-07-29T01:09:59.000Z");
const attemptSpacingMs = 20_000;
const now = new Date("2026-07-29T02:00:00.000Z");
const roots: string[] = [];
const trustedWorkflowRef =
  "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main";
const trustedInvocation =
  "https://github.com/OnePix-ai/onePix/actions/runs/424242/attempts/2";
const repositoryToolchainPolicy = Object.freeze({
  actionSetupSha: "f40ffcd9367d9f12939873eb1018b921a783ffaa",
  candidate,
  kind: "provider-core-repository-toolchain-policy",
  packageJsonBlob: "1".repeat(40),
  pnpmLockBlob: "2".repeat(40),
  policyManifestBlob: "3".repeat(40),
  policySourceSha256: "4".repeat(64),
  pnpmVersion: "11.7.0",
  schemaVersion: 2,
  workflowSetupCount: 6,
  workflowTreeSha256: "5".repeat(64),
});
const lockfileSha = createHash("sha256")
  .update(repositoryToolchainPolicy.pnpmLockBlob)
  .digest("hex");
const versionOutput = [
  "$ node scripts/quality/provider-core/toolchain-policy.mjs --candidate-source-stdin",
  JSON.stringify(repositoryToolchainPolicy),
  "",
].join("\n");

function validateProviderCoreEvidence(options: Record<string, unknown>) {
  return validateProviderCoreEvidenceRaw({
    ...options,
    readCandidateToolchainPolicy:
      options.readCandidateToolchainPolicy ??
      (async () => ({ policy: repositoryToolchainPolicy })),
  });
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

const evidenceIdentity = Object.freeze({
  candidate,
  command_set_sha256: canonicalCommandSetSha256(),
  generation_id: generationId,
  lockfile_sha256: lockfileSha,
  safe_snapshot_id: safeSnapshotId,
  safe_snapshot_sha256: snapshotHash,
  schema_version: 2,
  toolchain_policy_sha256: sha256(canonicalJson(repositoryToolchainPolicy)),
  trust_scope: "local-controlled-checkout-v1",
});

function commandHash(executable: string, args: readonly string[]): string {
  return sha256(JSON.stringify([executable, args]));
}

function runStartedMs(runId: string): number {
  const match = /^repeat-(\d{2})$/u.exec(runId);
  return match === null
    ? canonicalBaseMs
    : summaryStartedMs + 1_000 + (Number(match[1]) - 1) * attemptSpacingMs;
}

function at(runId: string, offsetSeconds: number): string {
  return new Date(runStartedMs(runId) + offsetSeconds * 1_000).toISOString();
}

function commandRecord(index: number, runId: string) {
  const [executable, args] = PROVIDER_CORE_CANONICAL_COMMANDS[index] as [
    string,
    readonly string[],
  ];
  const output = `attempt ${runId} command ${index + 1}\n`;
  return {
    command: {
      args,
      commandSha256: commandHash(executable, args),
      completedAt: at(runId, 4 + index * 2),
      executable,
      exitCode: 0,
      externalConnections: 0,
      loopbackConnections: index === 0 ? 4 : 0,
      nestedSessions: index < 2 ? 1 : 0,
      outputSha256: sha256(output),
      startedAt: at(runId, 3 + index * 2),
    },
    output,
  };
}

async function writeAttempt(
  root: string,
  attempt: number | undefined,
  overrides: Record<string, unknown> = {},
) {
  const runId = typeof overrides.runId === "string"
    ? overrides.runId
    : attempt === undefined
      ? "canonical-unique"
      : `repeat-${String(attempt).padStart(2, "0")}`;
  const commandFixtures = PROVIDER_CORE_CANONICAL_COMMANDS.map((_entry: unknown, index: number) =>
    commandRecord(index, runId));
  const evidence = [];
  const versionRelativePath = [
    "test-results",
    "provider-core",
    candidate,
    "local",
    "runs",
    runId,
    "version.log",
  ].join("/");
  const versionPath = join(root, versionRelativePath);
  await mkdir(dirname(versionPath), { recursive: true });
  await writeFile(versionPath, versionOutput, "utf8");
  for (const [index, fixture] of commandFixtures.entries()) {
    const relativePath = [
      "test-results",
      "provider-core",
      candidate,
      "local",
      "runs",
      runId,
      `command-${String(index + 1).padStart(2, "0")}.log`,
    ].join("/");
    const path = join(root, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, fixture.output, "utf8");
    evidence.push({ path: relativePath, sha256: sha256(fixture.output) });
  }
  const baseRecord = {
    architecture: "arm64",
    commands: commandFixtures.map(
      ({ command }: { readonly command: Readonly<Record<string, unknown>> }) =>
        command,
    ),
    completedAt: at(runId, 18),
    dirty: false,
    evidence,
    ...evidenceIdentity,
    nodeVersion: "v24.0.0",
    platform: "darwin",
    pnpmVersion: "11.7.0",
    pnpmVersionSource: "repository-policy",
    runId,
    startedAt: at(runId, 0),
    status: "PASS",
    toolchainPolicy: repositoryToolchainPolicy,
    versionEvidence: {
      path: versionRelativePath,
      sha256: sha256(versionOutput),
    },
    versionProbe: {
      actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
      args: ["scripts/quality/provider-core/toolchain-policy.mjs", "--candidate-source-stdin"],
      commandSha256: commandHash(
        "node",
        ["scripts/quality/provider-core/toolchain-policy.mjs", "--candidate-source-stdin"],
      ),
      completedAt: at(runId, 2),
      executable: "node",
      exitCode: 0,
      externalConnections: 0,
      kind: "repository-policy",
      loopbackConnections: 0,
      nestedSessions: 0,
      outputSha256: sha256(versionOutput),
      policySourceSha256: repositoryToolchainPolicy.policySourceSha256,
      startedAt: at(runId, 1),
      workflowSetupCount: repositoryToolchainPolicy.workflowSetupCount,
    },
    ...(attempt === undefined ? {} : { repeatAttempt: attempt }),
  };
  const validatedBase = attempt === undefined
    ? parseProviderCoreCanonicalRecord(baseRecord)
    : parseProviderCoreAttemptRecord(baseRecord);
  const record = {
    ...validatedBase,
    ...overrides,
    ...(overrides.versionProbe === undefined
      ? {}
      : {
          versionProbe: {
            ...validatedBase.versionProbe,
            ...overrides.versionProbe as Record<string, unknown>,
          },
        }),
  };
  const relativePath = attempt === undefined
    ? `test-results/provider-core/${candidate}/local/canonical.json`
    : `test-results/provider-core/${candidate}/local/attempt-${String(attempt).padStart(2, "0")}.json`;
  const path = join(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  const bytes = `${canonicalJson(record)}\n`;
  await writeFile(path, bytes, "utf8");
  return {
    attempt,
    candidate,
    commandOutputHashes: evidence.map(({ sha256: digest }) => digest),
    evidenceSha256: sha256(bytes),
    runId,
    status: "PASS",
  };
}

async function writeCompleteEvidence(root: string) {
  await writeAttempt(root, undefined);
  const attempts = [];
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    attempts.push(await writeAttempt(root, attempt));
  }
  const summary = {
    attemptSetSha256: sha256(JSON.stringify(attempts)),
    attempts,
    completedAt: new Date(
      runStartedMs("repeat-20") + 19_000,
    ).toISOString(),
    ...evidenceIdentity,
    startedAt: new Date(summaryStartedMs).toISOString(),
    status: "PASS",
  };
  const path = join(
    root,
    "test-results",
    "provider-core",
    candidate,
    "local",
    "repeat-summary.json",
  );
  await writeFile(
    path,
    `${canonicalJson(parseProviderCoreRepeatSummaryRecord(summary))}\n`,
    "utf8",
  );
  const generationPath = join(dirname(path), "generation.json");
  await writeFile(generationPath, `${canonicalJson(
    parseProviderCoreGenerationRecord({
      ...evidenceIdentity,
      claimed_at: new Date(canonicalBaseMs - 1_000).toISOString(),
      status: "repeat-passed",
      updated_at: new Date(
      runStartedMs("repeat-20") + 20_000,
    ).toISOString(),
    }),
  )}\n`, "utf8");
  return { path, summary };
}

function auditedGeneration(
  current: Readonly<Record<string, unknown>>,
) {
  return parseProviderCoreGenerationRecord({
    ...current,
    status: "audited",
    updated_at: new Date(
      Date.parse(String(current.updated_at)) + 1_000,
    ).toISOString(),
  });
}

function transitionOwnerRecord(
  current: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  overrides: Record<string, unknown> = {},
) {
  return {
    candidate: current.candidate,
    createdAtMs: 1,
    expectedSha256: sha256(
      Buffer.from(`${canonicalJson(current)}\n`, "utf8"),
    ),
    generationId: current.generation_id,
    nextSha256: sha256(
      Buffer.from(`${canonicalJson(next)}\n`, "utf8"),
    ),
    ownerToken: "audit-orphan-owner",
    pid: 44,
    ...overrides,
  };
}

function transitionOwnerTemporaryName(
  record: Readonly<Record<string, unknown>>,
) {
  return `..generation-transition.lock.${String(record.pid)}.${
    sha256(String(record.ownerToken))
  }.tmp`;
}

async function auditGeneration(root: string) {
  const localRoot = join(
    root,
    "test-results",
    "provider-core",
    candidate,
    "local",
  );
  const current = parseProviderCoreGenerationRecord(JSON.parse(await readFile(
    join(localRoot, "generation.json"),
    "utf8",
  )));
  return {
    current,
    localRoot,
    next: auditedGeneration(current),
  };
}

async function leaveAuditOwnerTemporaryByProcessDeath(root: string) {
  const { current, localRoot, next } = await auditGeneration(root);
  const crashPath = join(root, "crash-before-audit-lock-publication.mjs");
  await writeFile(crashPath, `
    const storeModule = await import(${JSON.stringify(
      pathToFileURL(join(
        repositoryRoot,
        "scripts",
        "quality",
        "provider-core",
        "evidence-store.mjs",
      )).href,
    )});
    const schemaModule = await import(${JSON.stringify(
      pathToFileURL(join(
        repositoryRoot,
        "scripts",
        "quality",
        "provider-core",
        "evidence-schema.mjs",
      )).href,
    )});
    const current = schemaModule.parseProviderCoreGenerationRecord(
      ${JSON.stringify(current)}
    );
    const next = schemaModule.parseProviderCoreGenerationRecord(
      ${JSON.stringify(next)}
    );
    const store = await storeModule.createProviderCoreEvidenceStore(
      ${JSON.stringify(localRoot)},
      {
        link: async () => process.exit(86),
        now: () => 1,
        ownerToken: () => "audit-process-death-owner",
        pid: process.pid,
      },
    );
    await storeModule.transitionProviderCoreGeneration(store, current, next);
    process.exit(87);
  `, "utf8");

  await expect(execFileAsync(process.execPath, [crashPath], {
    cwd: repositoryRoot,
  })).rejects.toMatchObject({ code: 86 });
  const names = (await readdir(localRoot)).filter((name) =>
    name.startsWith("..generation-transition.lock."));
  expect(names).toHaveLength(1);
  return join(localRoot, names[0]!);
}

async function validBuildInputManifest(): Promise<Buffer> {
  const inputs: Array<{ path: string; sha256: string }> = await Promise.all(
    [
      ...PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST,
      ...WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS,
      ...DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS,
      ...SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS,
    ].map(
      async (path: string) => ({
        path,
        sha256: sha256(await readFile(join(repositoryRoot, path))),
      }),
    ),
  );
  inputs.sort((left, right) =>
    Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return Buffer.from(JSON.stringify({ inputs, schemaVersion: 1 }), "utf8");
}

async function rewriteAttemptPolicy(
  root: string,
  attempt: number | undefined,
  policy: Readonly<Record<string, unknown>>,
) {
  const recordPath = join(
    root,
    "test-results",
    "provider-core",
    candidate,
    "local",
    attempt === undefined
      ? "canonical.json"
      : `attempt-${String(attempt).padStart(2, "0")}.json`,
  );
  const record = JSON.parse(await readFile(recordPath, "utf8"));
  const output = [
    "$ node scripts/quality/provider-core/toolchain-policy.mjs --candidate-source-stdin",
    JSON.stringify(policy),
    "",
  ].join("\n");
  const outputHash = sha256(output);
  record.pnpmVersion = policy.pnpmVersion;
  record.toolchainPolicy = policy;
  record.toolchain_policy_sha256 = sha256(canonicalJson(policy));
  record.versionProbe.actionSetupSha = policy.actionSetupSha;
  record.versionProbe.outputSha256 = outputHash;
  record.versionProbe.policySourceSha256 = policy.policySourceSha256;
  record.versionProbe.workflowSetupCount = policy.workflowSetupCount;
  record.versionEvidence.sha256 = outputHash;
  await writeFile(
    join(root, record.versionEvidence.path),
    output,
    "utf8",
  );
  const bytes = `${canonicalJson(record)}\n`;
  await writeFile(recordPath, bytes, "utf8");
  return sha256(bytes);
}

async function rewriteSummaryEvidenceHash(
  root: string,
  attempt: number,
  evidenceSha256: string,
) {
  const path = join(
    root,
    "test-results",
    "provider-core",
    candidate,
    "local",
    "repeat-summary.json",
  );
  const summary = JSON.parse(await readFile(path, "utf8"));
  summary.attempts[attempt - 1].evidenceSha256 = evidenceSha256;
  summary.attemptSetSha256 = sha256(JSON.stringify(summary.attempts));
  await writeFile(path, `${canonicalJson(summary)}\n`, "utf8");
}

async function replaceSummaryAttempt(
  root: string,
  attempt: number,
  replacement: Record<string, unknown>,
) {
  const path = join(
    root,
    "test-results",
    "provider-core",
    candidate,
    "local",
    "repeat-summary.json",
  );
  const summary = JSON.parse(await readFile(path, "utf8"));
  summary.attempts[attempt - 1] = replacement;
  summary.attemptSetSha256 = sha256(JSON.stringify(summary.attempts));
  await writeFile(path, `${canonicalJson(summary)}\n`, "utf8");
}

async function writeTrustedEvidence(root: string) {
  const sourceRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-trusted-source-"));
  roots.push(sourceRoot);
  const { path: sourceSummaryPath } = await writeCompleteEvidence(sourceRoot);
  const summaryPath =
    `test-results/provider-core/${candidate}/local/repeat-summary.json`;
  await cp(
    dirname(sourceSummaryPath),
    dirname(join(root, summaryPath)),
    { recursive: true },
  );
  const summaryBytes = await readFile(join(root, summaryPath));
  const records = [];
  const contract = parseProviderCoreTrustedRecord({
    candidate,
    created_at: "2026-07-30T01:00:00.000Z",
    job: "provider-core-contract",
    invocation_id: trustedInvocation,
    lane: "contract",
    platform: "darwin-x64",
    producer_result: "success",
    repository: "OnePix-ai/onePix",
    run_attempt: "2",
    run_id: "424242",
    runtime_target: null,
    schema_version: 2,
    source_digest: candidate,
    status: "PASS",
    subject_path: summaryPath,
    subject_sha256: sha256(summaryBytes),
    trust_scope: "github-actions-attested-v1",
    workflow_ref: trustedWorkflowRef,
    workflow_sha: candidate,
  });
  records.push(contract);
  for (const runtimeTarget of [
    "darwin-x64",
    "darwin-arm64",
    "win32-x64",
  ]) {
    const packagePath = `release/${runtimeTarget}/app.asar`;
    const packageBytes = Buffer.from(`package ${runtimeTarget}\n`);
    await mkdir(dirname(join(root, packagePath)), { recursive: true });
    await writeFile(join(root, packagePath), packageBytes);
    const scanPath = `test-results/provider-core/package-${runtimeTarget}-scan.json`;
    const scan = {
      candidate,
      completed_at: "2026-07-30T01:00:00.000Z",
      inventory_sha256: sha256(`inventory ${runtimeTarget}`),
      package_path: packagePath,
      package_sha256: sha256(packageBytes),
      runtime_target: runtimeTarget,
      schema_version: 2,
      status: "PASS",
      trust_scope: "local-controlled-checkout-v1",
    };
    const scanBytes = Buffer.from(`${canonicalJson(scan)}\n`);
    await mkdir(dirname(join(root, scanPath)), { recursive: true });
    await writeFile(join(root, scanPath), scanBytes);
    records.push(parseProviderCoreTrustedRecord({
      candidate,
      created_at: "2026-07-30T01:00:00.000Z",
      job: "package",
      invocation_id: trustedInvocation,
      lane: "package",
      platform: runtimeTarget,
      producer_result: "success",
      repository: "OnePix-ai/onePix",
      run_attempt: "2",
      run_id: "424242",
      runtime_target: runtimeTarget,
      schema_version: 2,
      source_digest: candidate,
      status: "PASS",
      subject_path: scanPath,
      subject_sha256: sha256(scanBytes),
      trust_scope: "github-actions-attested-v1",
      workflow_ref: trustedWorkflowRef,
      workflow_sha: candidate,
    }));
  }
  const wrapperRoot = join(root, "test-results", "provider-core", "trusted");
  await mkdir(wrapperRoot, { recursive: true });
  for (const record of records) {
    const name = record.lane === "contract"
      ? "contract.json"
      : `package-${record.runtime_target}.json`;
    await writeFile(join(wrapperRoot, name), `${canonicalJson(record)}\n`);
  }
  return { records, trustedRoot: root, wrapperRoot };
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("PROVIDER_CORE evidence audit", () => {
  it("reports independent local and trusted evidence dimensions", () => {
    expect(auditProviderCore({
      local: "pass",
      packageScan: "pass",
      trusted: "missing",
    })).toEqual({
      blockers: ["PROVIDER_CORE_TRUSTED_EVIDENCE_MISSING"],
      local_status: "LOCAL_PASS",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
  });

  it("never reports trusted PASS when the local dimension failed", () => {
    expect(auditProviderCore({
      local: "invalid",
      packageScan: "pass",
      trusted: "pass",
    })).toEqual({
      blockers: ["PROVIDER_CORE_LOCAL_EVIDENCE_INVALID"],
      local_status: "LOCAL_FAILED",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
  });

  it("verifies an exact subject digest and signer repository from structured attestation output", async () => {
    const record = parseProviderCoreTrustedRecord({
      candidate,
      created_at: "2026-07-30T01:00:00.000Z",
      job: "provider-core-contract",
      invocation_id:
        "https://github.com/OnePix-ai/onePix/actions/runs/424242/attempts/1",
      lane: "contract",
      platform: "darwin-x64",
      producer_result: "success",
      repository: "OnePix-ai/onePix",
      run_attempt: "1",
      run_id: "424242",
      runtime_target: null,
      schema_version: 2,
      source_digest: candidate,
      status: "PASS",
      subject_path:
        `test-results/provider-core/${candidate}/local/repeat-summary.json`,
      subject_sha256: "f".repeat(64),
      trust_scope: "github-actions-attested-v1",
      workflow_ref: trustedWorkflowRef,
      workflow_sha: candidate,
    });
    const calls: unknown[] = [];
    const verified = await verifyProviderCoreAttestation(
      "/tmp/repeat-summary.json",
      record.subject_sha256,
      record,
      {
        ghExecutable: "/trusted/bin/gh",
        execute: async (executable: string, args: readonly string[]) => {
          calls.push({ args, executable });
          return {
            stdout: JSON.stringify([{
              verificationResult: {
                signature: {
                  certificate: {
                    githubWorkflowRef: trustedWorkflowRef,
                    githubWorkflowRepository: "OnePix-ai/onePix",
                    githubWorkflowRunAttempt: "1",
                    githubWorkflowRunID: "424242",
                    githubWorkflowSha: candidate,
                  },
                },
                statement: {
                  predicate: {
                    runDetails: {
                      metadata: {
                        invocationId:
                          "https://github.com/OnePix-ai/onePix/actions/runs/424242/attempts/1",
                      },
                    },
                  },
                  subject: [{
                    digest: { sha256: record.subject_sha256 },
                    name: "repeat-summary.json",
                  }],
                },
              },
            }]),
          };
        },
      },
    );

    expect(verified).toBe(true);
    expect(calls).toEqual([{
      executable: "/trusted/bin/gh",
      args: [
        "attestation",
        "verify",
        "/tmp/repeat-summary.json",
        "--repo",
        "OnePix-ai/onePix",
        "--signer-workflow",
        "github.com/OnePix-ai/onePix/.github/workflows/desktop-build.yml",
        "--signer-digest",
        candidate,
        "--source-digest",
        candidate,
        "--deny-self-hosted-runners",
        "--format",
        "json",
      ],
    }]);

    await expect(verifyProviderCoreAttestation(
      "/tmp/repeat-summary.json",
      "0".repeat(64),
      record,
      {
        execute: async () => ({
          stdout: JSON.stringify([{
            verificationResult: {
              signature: {
                certificate: {
                  githubWorkflowRepository: "other/repository",
                },
              },
              statement: {
                subject: [{ digest: { sha256: record.subject_sha256 } }],
              },
            },
          }]),
        }),
      },
    )).resolves.toBe(false);
  });

  it("requires one exact contract lane, every package lane, and every subject attestation", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-trusted-set-"));
    roots.push(root);
    const { trustedRoot, wrapperRoot } = await writeTrustedEvidence(root);
    const verifiedPaths: string[] = [];
    const options = {
      candidate,
      repository: "OnePix-ai/onePix",
      runAttempt: "2",
      runId: "424242",
      producerResults: { contract: "success", package: "success" },
      trustedRoot,
      workflowRef: trustedWorkflowRef,
      workflowSha: candidate,
      verifyAttestation: async (path: string) => {
        verifiedPaths.push(path);
        return true;
      },
    };

    await expect(validateProviderCoreTrustedEvidence(options)).resolves.toBe("pass");
    expect(verifiedPaths).toHaveLength(11);

    await rm(join(wrapperRoot, "package-win32-x64.json"));
    await expect(validateProviderCoreTrustedEvidence(options)).resolves.toBe("invalid");
  }, 15_000);

  it("blocks a complete trusted set when one subject attestation fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-unattested-set-"));
    roots.push(root);
    const { trustedRoot } = await writeTrustedEvidence(root);
    let calls = 0;

    await expect(validateProviderCoreTrustedEvidence({
      candidate,
      repository: "OnePix-ai/onePix",
      runAttempt: "2",
      runId: "424242",
      producerResults: { contract: "success", package: "success" },
      trustedRoot,
      workflowRef: trustedWorkflowRef,
      workflowSha: candidate,
      verifyAttestation: async () => {
        calls += 1;
        return calls !== 4;
      },
    })).resolves.toBe("attestation-invalid");
  }, 15_000);

  it.each(["contract", "package"] as const)(
    "blocks trusted PASS when the %s producer result is not success",
    async (producer) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-producer-result-"));
      roots.push(root);
      const { trustedRoot } = await writeTrustedEvidence(root);

      await expect(validateProviderCoreTrustedEvidence({
        candidate,
        repository: "OnePix-ai/onePix",
        runAttempt: "2",
        runId: "424242",
        producerResults: {
          contract: producer === "contract" ? "failure" : "success",
          package: producer === "package" ? "cancelled" : "success",
        },
        trustedRoot,
        workflowRef: trustedWorkflowRef,
        workflowSha: candidate,
        verifyAttestation: async () => true,
      })).resolves.toBe("invalid");
    },
    15_000,
  );

  it("derives audit policy from the repository root when evidence is elsewhere", async () => {
    const repositoryRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-repository-"));
    const evidenceRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-evidence-"));
    roots.push(repositoryRoot, evidenceRoot);
    let observedRepositoryRoot: string | undefined;
    const previousExitCode = process.exitCode;
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await runProviderCoreAudit({
        evidenceRoot,
        git: async (args: readonly string[]) => {
          if (args[0] === "rev-parse") return candidate;
          if (args[0] === "status") return "";
          return "100644 1111111111111111111111111111111111111111 0\tpackage.json";
        },
        packageOutputRoot: join(repositoryRoot, "missing-output"),
        readCandidateToolchainPolicy: async (options: { repositoryRoot: string }) => {
          observedRepositoryRoot = options.repositoryRoot;
          return { policy: repositoryToolchainPolicy };
        },
        repositoryRoot,
      });
    } finally {
      process.exitCode = previousExitCode;
      consoleSpy.mockRestore();
    }

    expect(observedRepositoryRoot).toBe(await realpath(repositoryRoot));
  });

  it("passes the one frozen execution context into candidate policy derivation", async () => {
    const repositoryRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-frozen-audit-"));
    const evidenceRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-frozen-evidence-"));
    roots.push(repositoryRoot, evidenceRoot);
    const executionContext = Object.freeze({
      environment: Object.freeze({ PATH: "/captured/path" }),
      gitEnvironment: Object.freeze({ LANG: "C", LC_ALL: "C" }),
      gitExecutable: "/captured/git",
      nodeExecutable: "/captured/node",
      repositoryRoot,
    });
    let observed: Record<string, unknown> | undefined;
    const previousExitCode = process.exitCode;
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await runProviderCoreAudit({
        evidenceRoot,
        executionContext,
        packageOutputRoot: join(repositoryRoot, "missing-output"),
        readCandidateToolchainPolicy: async (options: Record<string, unknown>) => {
          observed = options;
          return { policy: repositoryToolchainPolicy };
        },
        runGit: async ({ args }: { args: readonly string[] }) => {
          if (args.includes("rev-parse")) return Buffer.from(candidate);
          if (args.includes("status")) return Buffer.from("");
          return Buffer.from(gitIndexFixture);
        },
      });
    } finally {
      process.exitCode = previousExitCode;
      consoleSpy.mockRestore();
    }

    expect(observed).toMatchObject({
      candidate,
      gitEnvironment: executionContext.gitEnvironment,
      gitExecutable: executionContext.gitExecutable,
      repositoryRoot,
    });
  });

  it("audits both dimensions from a downloaded trusted artifact bundle", async () => {
    const repositoryRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-checkout-"));
    const bundleRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-bundle-"));
    roots.push(repositoryRoot, bundleRoot);
    await writeTrustedEvidence(bundleRoot);
    const packageOutput = join(bundleRoot, "apps", "desktop", "out");
    await mkdir(packageOutput, { recursive: true });
    await writeFile(
      join(packageOutput, "main.js"),
      "export const production = true;\n",
      "utf8",
    );
    const previousExitCode = process.exitCode;
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(runProviderCoreAudit({
        attestationDependencies: {},
        git: async (args: readonly string[]) => {
          if (args[0] === "rev-parse") return candidate;
          if (args[0] === "status") return "";
          return gitIndexFixture;
        },
        now,
        readCandidateToolchainPolicy: async () => ({
          policy: repositoryToolchainPolicy,
        }),
        repository: "OnePix-ai/onePix",
        repositoryRoot,
        runAttempt: "2",
        runId: "424242",
        producerResults: { contract: "success", package: "success" },
        trustedRoot: bundleRoot,
        verifyAttestation: async () => true,
        workflowRef: trustedWorkflowRef,
        workflowSha: candidate,
      })).resolves.toEqual({
        blockers: [],
        local_status: "LOCAL_PASS",
        trusted_evidence_status: "TRUSTED_EVIDENCE_PASS",
      });
    } finally {
      process.exitCode = previousExitCode;
      consoleSpy.mockRestore();
    }
    const generation = JSON.parse(await readFile(
      join(
        bundleRoot,
        "test-results",
        "provider-core",
        candidate,
        "local",
        "generation.json",
      ),
      "utf8",
    ));
    expect(generation.status).toBe("audited");
  }, 15_000);

  it("marks only the candidate local generation and never local/local", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audited-root-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const localRoot = join(
      root,
      "test-results",
      "provider-core",
      candidate,
      "local",
    );
    const generationPath = join(localRoot, "generation.json");
    const nestedGenerationPath = join(localRoot, "local", "generation.json");
    await mkdir(dirname(nestedGenerationPath), { recursive: true });
    await writeFile(nestedGenerationPath, await readFile(generationPath));

    await expect(markGenerationAudited(root, candidate)).resolves.toBeUndefined();

    expect(JSON.parse(await readFile(generationPath, "utf8")).status).toBe("audited");
    expect(JSON.parse(
      await readFile(nestedGenerationPath, "utf8"),
    ).status).toBe("repeat-passed");
  });

  it("accepts one fresh candidate-bound canonical record and exactly 20 unique attempts", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audit-"));
    roots.push(root);
    await writeCompleteEvidence(root);

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("pass");
    expect(auditProviderCore({
      local: "pass",
      packageScan: "pass",
      trusted: "missing",
    })).toEqual({
      blockers: ["PROVIDER_CORE_TRUSTED_EVIDENCE_MISSING"],
      local_status: "LOCAL_PASS",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
  });

  it("recovers a process-death owner temporary through the exported repository audit", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audit-orphan-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const temporary = await leaveAuditOwnerTemporaryByProcessDeath(root);

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      evidenceStoreDependencies: {
        now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
      },
      now,
      safeSnapshotId,
    })).resolves.toBe("pass");
    await expect(readFile(temporary))
      .rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);

  it.each([
    "live",
    "malformed",
    "young",
    "foreign",
    "replaced",
    "identity-changed",
    "over-bound",
    "unrelated",
  ] as const)(
    "keeps the %s audit entry untouched and fails closed",
    async (kind) => {
      const root = await mkdtemp(
        join(tmpdir(), `onepix-provider-core-audit-orphan-${kind}-`),
      );
      roots.push(root);
      await writeCompleteEvidence(root);
      const { current, localRoot, next } = await auditGeneration(root);
      const record = transitionOwnerRecord(current, next, {
        ...(kind === "young" ? { createdAtMs: 2 } : {}),
        ...(kind === "foreign"
          ? { candidate: "f".repeat(40) }
          : {}),
      });
      const name = kind === "unrelated"
        ? "unrelated-audit-entry.txt"
        : transitionOwnerTemporaryName(record);
      const source = kind === "malformed"
        ? "{\"candidate\":"
        : kind === "unrelated"
          ? "unrelated audit entry\n"
          : canonicalJson(record);
      const temporary = join(localRoot, name);
      await writeFile(temporary, source, "utf8");

      let recoveryHookRan = false;
      const evidenceStoreDependencies: Record<string, unknown> = {
        isProcessActive: () => kind === "live",
        now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
      };
      if (kind === "replaced") {
        const displaced = join(root, "displaced-audit-owner.tmp");
        evidenceStoreDependencies.beforeOrphanedTransitionRecovery =
          async () => {
            await rename(temporary, displaced);
            await writeFile(temporary, source, "utf8");
            recoveryHookRan = true;
          };
      }
      if (kind === "identity-changed") {
        evidenceStoreDependencies.beforeOrphanedTransitionRecovery =
          async () => {
            recoveryHookRan = true;
          };
        evidenceStoreDependencies.identifyPath = async (
          path: string,
          identify: (
            path: string,
          ) => Promise<Record<string, unknown>>,
        ) => {
          const identified = await identify(path);
          if (recoveryHookRan && path === localRoot) {
            return {
              ...identified,
              ino: Number(identified.ino) + 1,
            };
          }
          return identified;
        };
      }
      if (kind === "over-bound") {
        const names = await readdir(localRoot);
        expect(names.length).toBeLessThan(513);
        await Promise.all(Array.from(
          { length: 513 - names.length },
          (_value, index) => writeFile(
            join(
              localRoot,
              `over-bound-${String(index).padStart(3, "0")}.txt`,
            ),
            "x",
            "utf8",
          ),
        ));
      }

      await expect(validateProviderCoreEvidence({
        candidate,
        evidenceRoot: root,
        evidenceStoreDependencies,
        now,
        safeSnapshotId,
      })).resolves.toBe("invalid");
      await expect(readFile(temporary, "utf8")).resolves.toBe(source);
      if (kind === "replaced" || kind === "identity-changed") {
        expect(recoveryHookRan).toBe(true);
      }
    },
  );

  it.each([
    ["more than 512 empty directories", "entries"],
    ["more than 64 nested directories", "depth"],
  ])("bounds evidence traversal before descending into %s", async (_name, shape) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audit-bounds-"));
    roots.push(root);
    if (shape === "entries") {
      await Promise.all(Array.from(
        { length: 513 },
        (_value, index) => mkdir(
          join(root, `entry-${index.toString().padStart(3, "0")}`),
        ),
      ));
      await symlink(root, join(root, "entry-512", "nested-link"), "dir");
    } else {
      let current = root;
      for (let depth = 1; depth <= 65; depth += 1) {
        current = join(current, `d${depth}`);
        await mkdir(current);
      }
    }

    await expect(collectProviderCoreEvidenceTree(root))
      .rejects.toThrow("PROVIDER_CORE evidence set exceeds bounds");
  });

  it.each([
    ["one of 21", false],
    ["all 21", true],
  ])(
    "rejects a fully rehashed policy forgery across %s records",
    async (_name, forgeAll) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-policy-forgery-"));
      roots.push(root);
      await writeCompleteEvidence(root);
      const forged = Object.freeze({
        ...repositoryToolchainPolicy,
        actionSetupSha: "0".repeat(40),
        packageJsonBlob: "6".repeat(40),
        pnpmLockBlob: "7".repeat(40),
        policyManifestBlob: "8".repeat(40),
        policySourceSha256: "9".repeat(64),
        pnpmVersion: "99.0.0",
        workflowSetupCount: 9,
        workflowTreeSha256: "a".repeat(64),
      });
      if (forgeAll) {
        await rewriteAttemptPolicy(root, undefined, forged);
        for (let attempt = 1; attempt <= 20; attempt += 1) {
          const digest = await rewriteAttemptPolicy(root, attempt, forged);
          await rewriteSummaryEvidenceHash(root, attempt, digest);
        }
      } else {
        const digest = await rewriteAttemptPolicy(root, 20, forged);
        await rewriteSummaryEvidenceHash(root, 20, digest);
      }
      let derivations = 0;

      await expect(validateProviderCoreEvidence({
        candidate,
        evidenceRoot: root,
        now,
        readCandidateToolchainPolicy: async () => {
          derivations += 1;
          return { policy: repositoryToolchainPolicy };
        },
        safeSnapshotId,
      })).resolves.toBe("invalid");
      expect(derivations).toBe(1);
    },
  );

  it("rejects old canonical policy schema evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-old-policy-schema-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const path = join(
      root,
      "test-results",
      "provider-core",
      candidate,
      "local",
      "canonical.json",
    );
    const record = JSON.parse(await readFile(path, "utf8"));
    record.schema_version = 1;
    record.toolchainPolicy = {
      actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
      kind: repositoryToolchainPolicy.kind,
      pnpmVersion: repositoryToolchainPolicy.pnpmVersion,
      schemaVersion: 1,
      workflowSetupCount: repositoryToolchainPolicy.workflowSetupCount,
    };
    await writeFile(path, `${canonicalJson(record)}\n`, "utf8");

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it.each(["generation", "summary", "canonical"] as const)(
    "rejects prior %s evidence formats without conversion",
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-prior-schema-"));
      roots.push(root);
      await writeCompleteEvidence(root);
      const localRoot = join(
        root,
        "test-results",
        "provider-core",
        candidate,
        "local",
      );
      const path = join(
        localRoot,
        kind === "generation"
          ? "generation.json"
          : kind === "summary"
            ? "repeat-summary.json"
            : "canonical.json",
      );
      const record = JSON.parse(await readFile(path, "utf8"));
      if (kind === "generation") {
        record.schema_version = 1;
        record.status = "COMPLETE";
      } else if (kind === "summary") {
        record.schema_version = 1;
      } else {
        delete record.lockfile_sha256;
        record.schemaVersion = 2;
      }
      await writeFile(path, `${canonicalJson(record)}\n`, "utf8");

      await expect(validateProviderCoreEvidence({
        candidate,
        evidenceRoot: root,
        now,
        safeSnapshotId,
      })).resolves.toBe("invalid");
    },
  );

  it("rejects a failed command even when every surrounding hash is fabricated as PASS", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-fabricated-pass-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const attemptPath = join(
      root,
      "test-results",
      "provider-core",
      candidate,
      "local",
      "attempt-08.json",
    );
    const attempt = JSON.parse(await readFile(attemptPath, "utf8"));
    attempt.commands[3].exitCode = 1;
    attempt.status = "PASS";
    const bytes = `${canonicalJson(attempt)}\n`;
    await writeFile(attemptPath, bytes, "utf8");
    await rewriteSummaryEvidenceHash(root, 8, sha256(bytes));

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("ignores files outside the candidate-local evidence directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audit-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const decoyRoot = join(root, "unrelated");
    await mkdir(decoyRoot);
    await Promise.all(
      Array.from({ length: 257 }, (_value, index) =>
        writeFile(join(decoyRoot, `decoy-${index}.txt`), "not evidence\n", "utf8")),
    );

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("pass");
  });

  it.each([
    ["dirty", { dirty: true }],
    ["failed", { status: "FAIL" }],
    ["ambient pnpm source", { pnpmVersionSource: "ambient" }],
    ["wrong candidate", { candidate: "c".repeat(40) }],
    ["forged snapshot", {
      safe_snapshot_id: `provider-core_safe_snapshot_${"c".repeat(64)}`,
    }],
    ["command drift", {
      commands: PROVIDER_CORE_CANONICAL_COMMANDS.map(([executable, args]: [string, string[]], index: number) => ({
        ...commandRecord(index, "canonical-unique").command,
        ...(index === 0 ? { args: [...args, "--changed"], executable } : {}),
      })),
    }],
  ])("rejects %s canonical evidence", async (_name, overrides) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audit-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    await writeAttempt(root, undefined, overrides);

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("rejects missing output and output hash mismatch", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audit-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const missing = join(
      root,
      "test-results",
      "provider-core",
      candidate,
      "local",
      "runs",
      "canonical-unique",
      "command-01.log",
    );
    await rm(missing);
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");

    await writeFile(missing, "tampered\n", "utf8");
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("rejects reused attempts and a summary whose attempt hash binding changed", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audit-"));
    roots.push(root);
    const { path, summary } = await writeCompleteEvidence(root);

    const reused = {
      ...summary,
      attempts: summary.attempts.map((attempt, index) =>
        index === 19 ? { ...attempt, runId: summary.attempts[0]!.runId } : attempt),
    };
    await writeFile(path, `${canonicalJson({
      ...reused,
      attemptSetSha256: sha256(JSON.stringify(reused.attempts)),
    })}\n`, "utf8");
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");

    await writeFile(path, `${canonicalJson({
      ...summary,
      attemptSetSha256: "f".repeat(64),
    })}\n`, "utf8");
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("fails closed for missing or stale evidence and a changed candidate/worktree", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-audit-"));
    roots.push(root);
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("missing");

    await writeCompleteEvidence(root);
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now: new Date("2026-08-01T02:00:00.000Z"),
      safeSnapshotId,
    })).resolves.toBe("invalid");
    expect(auditProviderCore({
      local: "invalid",
      packageScan: "pass",
      trusted: "missing",
    })).toEqual({
      blockers: [
        "PROVIDER_CORE_LOCAL_EVIDENCE_INVALID",
        "PROVIDER_CORE_TRUSTED_EVIDENCE_MISSING",
      ],
      local_status: "LOCAL_FAILED",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
    expect(auditProviderCore({
      candidateClean: false,
      local: "pass",
      packageScan: "pass",
      trusted: "missing",
    })).toEqual({
      blockers: [
        "PROVIDER_CORE_CANDIDATE_DIRTY_OR_CHANGED",
        "PROVIDER_CORE_TRUSTED_EVIDENCE_MISSING",
      ],
      local_status: "LOCAL_FAILED",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
  });

  it("rejects a stale attempt even when canonical and summary timestamps are fresh", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-stale-attempt-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const staleStartedAt = "2026-07-26T00:00:00.000Z";
    const staleCompletedAt = "2026-07-26T00:10:00.000Z";
    const replacement = await writeAttempt(root, 7, {
      commands: PROVIDER_CORE_CANONICAL_COMMANDS.map((_entry: unknown, index: number) => ({
        ...commandRecord(index, "repeat-07").command,
        completedAt: staleCompletedAt,
        startedAt: staleStartedAt,
      })),
      completedAt: staleCompletedAt,
      startedAt: staleStartedAt,
      versionProbe: {
        actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
        args: ["scripts/quality/provider-core/toolchain-policy.mjs", "--candidate-source-stdin"],
        commandSha256: commandHash(
          "node",
          ["scripts/quality/provider-core/toolchain-policy.mjs", "--candidate-source-stdin"],
        ),
        completedAt: staleCompletedAt,
        executable: "node",
        exitCode: 0,
        externalConnections: 0,
        kind: "repository-policy",
        loopbackConnections: 0,
        nestedSessions: 0,
        outputSha256: sha256(versionOutput),
        startedAt: staleStartedAt,
        workflowSetupCount: repositoryToolchainPolicy.workflowSetupCount,
      },
    });
    await replaceSummaryAttempt(root, 7, replacement);

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("rejects future and out-of-record command timestamps independently", async () => {
    for (const [name, timestamp] of [
      ["future", "2026-07-29T03:00:00.000Z"],
      ["out-of-record", "2026-07-29T01:30:00.000Z"],
    ] as const) {
      const root = await mkdtemp(join(tmpdir(), `onepix-provider-core-${name}-`));
      roots.push(root);
      await writeCompleteEvidence(root);
      const commands = PROVIDER_CORE_CANONICAL_COMMANDS.map((_entry: unknown, index: number) => ({
        ...commandRecord(index, "canonical-unique").command,
        ...(index === 0
          ? { completedAt: timestamp, startedAt: timestamp }
          : {}),
      }));
      await writeAttempt(root, undefined, { commands });
      await expect(validateProviderCoreEvidence({
        candidate,
        evidenceRoot: root,
        now,
        safeSnapshotId,
      })).resolves.toBe("invalid");
    }
  });

  it("rejects overlapping canonical command intervals", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-command-order-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const commands = PROVIDER_CORE_CANONICAL_COMMANDS.map(
      (_entry: unknown, index: number) => ({
        ...commandRecord(index, "canonical-unique").command,
        ...(index === 1
          ? { startedAt: at("canonical-unique", 3) }
          : {}),
      }),
    );
    await writeAttempt(root, undefined, { commands });

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it.each([
    ["equality", at("canonical-unique", 18), "pass"],
    ["overlap", at("canonical-unique", 17), "invalid"],
    ["reversed", at("canonical-unique", -1), "invalid"],
  ])(
    "enforces canonical completion before repeat summary start: %s",
    async (_name, summaryStartedAt, expected) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-phase-order-"));
      roots.push(root);
      const { path, summary } = await writeCompleteEvidence(root);
      await writeFile(path, `${canonicalJson({
        ...summary,
        startedAt: summaryStartedAt,
      })}\n`, "utf8");

      await expect(validateProviderCoreEvidence({
        candidate,
        evidenceRoot: root,
        now,
        safeSnapshotId,
      })).resolves.toBe(expected);
    },
  );

  it("rejects overlapping or reversed repeat attempt intervals", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-attempt-order-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const recordRunId = "repeat-02";
    const replacement = await writeAttempt(root, 2, {
      commands: PROVIDER_CORE_CANONICAL_COMMANDS.map(
        (_entry: unknown, index: number) => ({
          ...commandRecord(index, recordRunId).command,
          completedAt: at("repeat-01", 4 + index * 2),
          startedAt: at("repeat-01", 3 + index * 2),
        }),
      ),
      completedAt: at("repeat-01", 18),
      startedAt: at("repeat-01", 0),
      versionProbe: {
        actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
        args: ["scripts/quality/provider-core/toolchain-policy.mjs", "--candidate-source-stdin"],
        commandSha256: commandHash(
          "node",
          ["scripts/quality/provider-core/toolchain-policy.mjs", "--candidate-source-stdin"],
        ),
        completedAt: at("repeat-01", 2),
        executable: "node",
        exitCode: 0,
        externalConnections: 0,
        kind: "repository-policy",
        loopbackConnections: 0,
        nestedSessions: 0,
        outputSha256: sha256(versionOutput),
        startedAt: at("repeat-01", 1),
        workflowSetupCount: repositoryToolchainPolicy.workflowSetupCount,
      },
    });
    await replaceSummaryAttempt(root, 2, replacement);

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");

    await writeCompleteEvidence(root);
    const reversed = await writeAttempt(root, 2, {
      completedAt: at(recordRunId, 0),
      startedAt: at(recordRunId, 18),
    });
    await replaceSummaryAttempt(root, 2, reversed);
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("requires the canonical run id to differ from all 20 attempt run ids", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-run-id-set-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    await rm(join(
      root,
      "test-results",
      "provider-core",
      candidate,
      "local",
      "runs",
      "canonical-unique",
    ), { recursive: true });
    await writeAttempt(root, undefined, { runId: "repeat-01" });

    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it.each([
    ["extra attempt", "attempt"],
    ["unexpected file", "file"],
    ["stale run directory", "directory"],
  ])("rejects an exact-set violation: %s", async (_name, kind) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-exact-set-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const localRoot = join(
      root,
      "test-results",
      "provider-core",
      candidate,
      "local",
    );
    if (kind === "attempt") {
      await writeFile(join(localRoot, "attempt-21.json"), "{}\n", "utf8");
    } else if (kind === "file") {
      await writeFile(join(localRoot, "unexpected.txt"), "stale\n", "utf8");
    } else {
      await mkdir(join(localRoot, "runs", "stale-run"));
    }
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("rejects symlinked evidence roots and candidate-local ancestors", async () => {
    const target = await mkdtemp(join(tmpdir(), "onepix-provider-core-link-target-"));
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-link-root-"));
    roots.push(target, root);
    await writeCompleteEvidence(target);
    const linkedRoot = join(root, "linked-evidence");
    await symlink(target, linkedRoot);
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: linkedRoot,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");

    const candidateRoot = join(
      root,
      "test-results",
      "provider-core",
      candidate,
    );
    await mkdir(candidateRoot, { recursive: true });
    await symlink(
      join(target, "test-results", "provider-core", candidate, "local"),
      join(candidateRoot, "local"),
    );
    await expect(validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("fails closed when package output is absent or contains provider test capability", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-package-audit-"));
    roots.push(root);
    expect(await validateProviderCorePackageOutput(join(root, "missing"))).toBe("missing");

    const outputRoot = join(root, "out");
    const bundle = join(outputRoot, "main", "index.js");
    await mkdir(dirname(bundle), { recursive: true });
    await writeFile(bundle, "export const production = true;\n", "utf8");
    expect(await validateProviderCorePackageOutput(outputRoot)).toBe("pass");

    await writeFile(
      bundle,
      "export const createTestOnlyProviderHttpGrant = () => undefined;\n",
      "utf8",
    );
    expect(await validateProviderCorePackageOutput(outputRoot)).toBe("invalid");
    expect(auditProviderCore({
      local: "pass",
      packageScan: "invalid",
      trusted: "missing",
    })).toEqual({
      blockers: [
        "PROVIDER_CORE_PACKAGE_SCAN_INVALID",
        "PROVIDER_CORE_TRUSTED_EVIDENCE_MISSING",
      ],
      local_status: "LOCAL_FAILED",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
    expect(auditProviderCore({ local: "pass", trusted: "missing" })).toEqual({
      blockers: [
        "PROVIDER_CORE_PACKAGE_SCAN_MISSING",
        "PROVIDER_CORE_TRUSTED_EVIDENCE_MISSING",
      ],
      local_status: "LOCAL_FAILED",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
  });

  it("bounds package output entries incrementally before retaining the overflow name", async () => {
    let yielded = 0;
    let overflowNameReads = 0;
    const overflowEntry = Object.defineProperty({}, "name", {
      get() {
        overflowNameReads += 1;
        return "overflow";
      },
    });
    const directory = {
      async *[Symbol.asyncIterator]() {
        for (let index = 0; index < 512; index += 1) {
          yielded += 1;
          yield { name: `entry-${index}` };
        }
        yielded += 1;
        yield overflowEntry;
      },
    };

    await expect(validateProviderCorePackageOutput("/virtual/package-output", {
      openDirectory: async () => directory,
    })).resolves.toBe("invalid");
    expect(yielded).toBe(513);
    expect(overflowNameReads).toBe(0);
  });

  it.each([
    ["directories", 513],
    ["depth", 65],
  ] as const)("bounds package output traversal by %s", async (shape, count) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-package-bounds-"));
    roots.push(root);
    const outputRoot = join(root, "out");
    await mkdir(outputRoot);
    if (shape === "directories") {
      await Promise.all(Array.from({ length: count }, (_value, index) =>
        mkdir(join(outputRoot, `entry-${index.toString().padStart(3, "0")}`))));
    } else {
      let current = outputRoot;
      for (let depth = 1; depth <= count; depth += 1) {
        current = join(current, `d${depth}`);
        await mkdir(current);
      }
      await writeFile(join(current, "index.js"), "export {};\n", "utf8");
    }

    await expect(validateProviderCorePackageOutput(outputRoot)).resolves.toBe("invalid");
  });

  it("validates the exact build-input manifest before excluding it from the generic source scan", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-build-input-audit-"));
    roots.push(root);
    const outputRoot = join(root, "out");
    const manifestPath = join(outputRoot, "main", "provider-core-build-inputs.json");
    await mkdir(dirname(manifestPath), { recursive: true });
    await writeFile(
      join(outputRoot, "main", "index.js"),
      "export const production = true;\n",
      "utf8",
    );
    const validManifest = await validBuildInputManifest();
    expect(() => assertNoProviderTestMaterial(
      "main/provider-core-build-inputs.json",
      validManifest,
    )).toThrow(/forbidden provider test material/u);
    await writeFile(manifestPath, validManifest);
    await expect(validateProviderCorePackageOutput(outputRoot)).resolves.toBe("pass");

    const valid = JSON.parse(validManifest.toString("utf8")) as {
      inputs: Array<{ path: string; sha256: string }>;
      schemaVersion: number;
    };
    const ungovernedPath =
      "packages/provider-adapters/src/json-dup-key-validator.d.ts";
    const invalidManifests = [
      {
        ...valid,
        unexpected: true,
      },
      {
        ...valid,
        inputs: [
          { ...valid.inputs[0], path: "../outside.ts" },
          ...valid.inputs.slice(1),
        ],
      },
      {
        ...valid,
        inputs: [
          { ...valid.inputs[0], sha256: "0".repeat(64) },
          ...valid.inputs.slice(1),
        ],
      },
      {
        ...valid,
        inputs: valid.inputs.slice(0, -1),
      },
      {
        ...valid,
        inputs: [
          ...valid.inputs,
          {
            path: ungovernedPath,
            sha256: sha256(await readFile(join(repositoryRoot, ungovernedPath))),
          },
        ].sort((left, right) =>
          Buffer.compare(Buffer.from(left.path), Buffer.from(right.path))),
      },
    ];
    for (const invalidManifest of invalidManifests) {
      await writeFile(manifestPath, JSON.stringify(invalidManifest), "utf8");
      await expect(validateProviderCorePackageOutput(outputRoot)).resolves.toBe("invalid");
    }

    await writeFile(manifestPath, validManifest);
    const wrongPath = join(outputRoot, "metadata", "provider-core-build-inputs.json");
    await mkdir(dirname(wrongPath), { recursive: true });
    await writeFile(wrongPath, validManifest);
    await expect(validateProviderCorePackageOutput(outputRoot)).resolves.toBe("invalid");
  });
});
