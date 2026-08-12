import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { canonicalJson } from "../../scripts/release/canonical-json.mjs";
import {
  lifecyclePhaseOrder,
  parseLifecycleReport,
} from "../../scripts/quality/release-hardening/lifecycle-policy.mjs";
import {
  createLongRunReport,
  createLongRunSchedule,
} from "../../scripts/quality/release-hardening/long-run.mjs";
import {
  createPerformanceReport,
} from "../../scripts/quality/release-hardening/performance-report.mjs";
import { createStartupReport } from "../../scripts/quality/release-hardening/startup.mjs";
import {
  createReleaseHardeningTrustedTargetRecord,
  createReleaseHardeningTargetEvidenceBundle,
  RELEASE_HARDENING_TRUSTED_TARGETS,
  validateReleaseHardeningTrustedTargetSet,
  verifyReleaseHardeningPublicationArtifacts,
} from "../../scripts/quality/release-hardening/trusted-evidence.mjs";
import {
  createReleaseHardeningAggregateAudit,
  validateReleaseHardeningAggregateAudit,
} from "../../scripts/quality/release-hardening/aggregate-audit.mjs";
import { createUpdateFixtureReport } from "../../scripts/quality/release-hardening/update-report.mjs";

const candidateSha = "a".repeat(40);
const createdAt = "2026-08-04T12:00:00.000Z";
const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(import.meta.dirname, "../..");
const trustedEvidenceScript = join(repositoryRoot, "scripts/quality/release-hardening/trusted-evidence.mjs");
const aggregateAuditScript = join(repositoryRoot, "scripts/quality/release-hardening/aggregate-audit.mjs");
const typescriptLoader = join(
  repositoryRoot,
  "scripts/register-typescript-relative-loader.mjs",
);

function sha(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function candidate() {
  return {
    candidate_sha: candidateSha,
    channel: "rc" as const,
    created_at: createdAt,
    schema_version: 1 as const,
    version: "0.1.0-rc.1",
  };
}

function artifactManifest(target: (typeof RELEASE_HARDENING_TRUSTED_TARGETS)[number]) {
  const artifactPath = target === "win32-x64"
    ? "onePix-0.1.0-rc.1-win-x64.exe"
    : `onePix-0.1.0-rc.1-mac-${target.endsWith("arm64") ? "arm64" : "x64"}.dmg`;
  return {
    artifacts: [{
      bytes: 4,
      path: artifactPath,
      sha256: sha("data"),
      signature: {
        authority: target === "win32-x64"
          ? "windows_authenticode" as const
          : "apple_developer_id" as const,
        identity: target === "win32-x64" ? "CN=OnePix" : "Developer ID Application: OnePix",
        schema_version: 1 as const,
        state: "verified" as const,
      },
    }],
    candidate_sha: candidateSha,
    channel: "rc" as const,
    inventory_sha256: sha("inventory"),
    runtime_target: target,
    schema_version: 1 as const,
    update_metadata_sha256: sha(`metadata:${target}`),
    version: "0.1.0-rc.1",
  };
}

function targetRecord(
  target: (typeof RELEASE_HARDENING_TRUSTED_TARGETS)[number],
  recordCreatedAt = createdAt,
) {
  const artifact = artifactManifest(target);
  const artifactManifestSha = sha(`${canonicalJson(artifact)}\n`);
  const targetVerificationSha = sha(`verification:${target}`);
  return createReleaseHardeningTrustedTargetRecord({
    artifact_manifest: artifact,
    attestation_subjects: [
      { name: artifact.artifacts[0]!.path, sha256: artifact.artifacts[0]!.sha256 },
      { name: `manifests/${target}.json`, sha256: artifactManifestSha },
      { name: `verification/${target}.json`, sha256: targetVerificationSha },
    ],
    candidate_manifest: candidate(),
    created_at: recordCreatedAt,
    github: {
      environment: "onepix-release-approval",
      event: "workflow_dispatch",
      job: "package-target",
      ref: "refs/heads/main",
      repository: "OnePix-ai/onePix",
      run_attempt: 1,
      run_id: 42,
      sha: candidateSha,
      workflow_ref:
        "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
    },
    notarization: target === "win32-x64"
      ? { schema_version: 1, state: "not_applicable" }
      : { authority: "apple_notary", schema_version: 1, state: "verified" },
    reports: {
      lifecycle_sha256: sha(`lifecycle:${target}`),
      performance_sha256: sha(`performance:${target}`),
      stability_sha256: sha(`stability:${target}`),
      startup_sha256: sha(`startup:${target}`),
      update_sha256: sha(`update:${target}`),
    },
    target_verification_sha256: targetVerificationSha,
  });
}

function completeRecords(recordCreatedAt = createdAt) {
  return RELEASE_HARDENING_TRUSTED_TARGETS.map((target) => targetRecord(target, recordCreatedAt));
}

function localGate() {
  return {
    candidate_sha: candidateSha,
    local_status: "LOCAL_PASS",
    phases: [
      "formatting",
      "typecheck",
      "release-contracts",
      "supply-chain",
      "update-fixture",
      "recovery-drills",
      "paired-performance",
      "long-run-stability",
      "build",
      "package-current",
      "lifecycle-current",
      "production-scan",
    ].map((phase) => ({ phase, status: "PASS" as const })),
    schema_version: 1 as const,
    trusted_status: "TRUSTED_DEFERRED" as const,
  } as const;
}

function startupReport(reportCandidate = candidateSha) {
  const launch = (kind: "cold" | "warm", launchIndex: number) => {
    const started = 1_000_000_000n + BigInt(launchIndex) * 30_000_000_000n;
    const durationMs = 1_000 + launchIndex;
    return {
      duration_ms: durationMs,
      launch_index: launchIndex,
      profile_mode: kind === "cold" ? "fresh" : "retained",
      readiness: {
        closed_preload_health: true,
        production_template_catalog: true,
        trusted_renderer_mount: true,
        utility_ready: true,
      },
      ready_ns: String(started + BigInt(durationMs) * 1_000_000n),
      started_ns: String(started),
    };
  };
  return createStartupReport({
    candidate_sha: reportCandidate,
    cold_launches: Array.from({ length: 10 }, (_, index) => launch("cold", index)),
    external_request_count: 0,
    orphan_process_count: 0,
    paid_operation_count: 0,
    runtime_target: "darwin-x64",
    warm_launches: Array.from({ length: 10 }, (_, index) => launch("warm", index)),
  });
}

function stabilityReport() {
  return createLongRunReport({
    baseline_metrics: { active_handles: 80, pid: 401, rss_bytes: 400 * 1024 * 1024 },
    candidate_sha: candidateSha,
    external_request_count: 0,
    final_metrics: { active_handles: 90, pid: 404, rss_bytes: 450 * 1024 * 1024 },
    orphan_process_count: 0,
    paid_operation_count: 0,
    runtime_target: "darwin-x64",
    store_validation: {
      artifacts: true,
      checkpoints: true,
      events: true,
      history: true,
    },
    tasks: createLongRunSchedule().measured.map((entry) => ({
      index: entry.index,
      lifecycle: entry.lifecycle,
      pipeline_id: entry.pipeline_id,
      restart_utility: entry.restart_utility,
      status: entry.lifecycle === "cancel" ? "cancelled" : "completed",
    })),
  });
}

function performanceReport() {
  const timing = (duration: number, offset: number) => ({
    completed_ns: String(offset + duration),
    duration_ns: String(duration),
    started_ns: String(offset),
  });
  const identity = () => ({
    executable_sha256: "b".repeat(64),
    implementation: "typescript" as const,
    version: "v24.13.0",
  });
  const samples = (count: number, duration: number, outputSha256: string) =>
    Array.from({ length: count }, (_, sampleIndex) => ({
      output_sha256: outputSha256,
      sample_index: sampleIndex,
      typescript: timing(duration + sampleIndex, 2_000_000 + sampleIndex * 10_000),
    }));
  const subject = (
    id: "offline_pipeline" | "ffmpeg_path",
    typescriptDuration: number,
  ) => {
    const outputSha256 = id === "offline_pipeline"
      ? "2d8866232cdb88fac7a0acce6a646619b0eac32ab1e6939fe145880362075d4f"
      : "3b99292c3ad6eca6c334445d81c8876c26fc21d0e35b2d28ce74b2260c900195";
    return {
      external_request_count: 0,
      fixture_sha256: (id === "offline_pipeline" ? "c" : "d").repeat(64),
      id,
      paid_operation_count: 0,
      samples: samples(30, typescriptDuration, outputSha256),
      shared_runtime: id === "ffmpeg_path" ? {
        configuration_sha256: "f".repeat(64),
        ffmpeg_sha256: "1".repeat(64),
        ffprobe_sha256: "2".repeat(64),
        target: "darwin-x64",
        version: "8.0.1",
      } : null,
      typescript_runtime: identity(),
      warmups: samples(5, typescriptDuration, outputSha256),
    };
  };
  return createPerformanceReport({
    candidate_sha: candidateSha,
    host: {
      architecture: "x64",
      cpu: "Fixture CPU",
      os_platform: "darwin",
      os_release: "25.0.0",
    },
    subjects: [
      subject("offline_pipeline", 6_500_000),
      subject("ffmpeg_path", 108_000_000),
    ],
  });
}

function lifecycleReport(
  mode: "current_unsigned_simulation" | "protected_candidate_simulation" =
    "protected_candidate_simulation",
) {
  return parseLifecycleReport({
    candidate_sha: candidateSha,
    channel: "rc",
    local_status: "PASS",
    mode,
    phases: lifecyclePhaseOrder.map((phase) => ({ phase, status: "PASS" })),
    retention: {
      credential_reference: true,
      history: true,
      imported_resource: true,
      provider_metadata: true,
      settings: true,
      task: true,
      template: true,
    },
    schema_version: 1,
    target: "darwin-x64",
    trusted_status: "TRUSTED_DEFERRED",
    version: "0.1.0-rc.1",
  });
}

async function writeTrustedReports(root: string) {
  const values = {
    lifecycle: lifecycleReport(),
    performance: performanceReport(),
    stability: stabilityReport(),
    startup: startupReport(),
    update: createUpdateFixtureReport({
      candidate_sha: candidateSha,
      external_request_count: 0,
      fixture_transport: "loopback_https",
      paid_operation_count: 0,
      phases: [
        { phase: "integration", status: "PASS" },
        { phase: "renderer", status: "PASS" },
      ],
      runtime_target: "darwin-x64",
    }),
  };
  return Object.fromEntries(await Promise.all(Object.entries(values).map(
    async ([name, value]) => {
      const path = join(root, `${name}.json`);
      await writeFile(path, `${canonicalJson(value)}\n`);
      return [`${name}_path`, path];
    },
  )));
}

describe("ReleaseHardening trusted target evidence", () => {
  it("CLI collects one strict manifest-bound target bundle from real files", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-target-collect-cli-"));
    const releaseRoot = join(root, "release");
    const evidenceRoot = join(root, "evidence");
    const candidatePath = join(root, "candidate.json");
    const inventoryPath = join(root, "inventory.json");
    const verificationPath = join(root, "target-verification.json");
    const requestPath = join(root, "target-request.json");
    await Promise.all([
      mkdir(releaseRoot, { recursive: true }),
      mkdir(evidenceRoot, { recursive: true }),
    ]);
    const reports = await writeTrustedReports(root);
    const request = {
      artifact_paths: ["onePix.dmg", "onePix.zip"],
      candidate_manifest_path: candidatePath,
      created_at: new Date().toISOString(),
      github: {
        environment: "onepix-release-approval",
        event: "workflow_dispatch",
        job: "package-target",
        ref: "refs/heads/main",
        repository: "OnePix-ai/onePix",
        run_attempt: 1,
        run_id: 42,
        sha: candidateSha,
        workflow_ref:
          "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
      },
      inventory_path: inventoryPath,
      output_root: evidenceRoot,
      release_root: releaseRoot,
      report_paths: reports,
      runtime_target: "darwin-x64",
      verification_path: verificationPath,
      update_metadata_paths: ["latest-mac.yml"],
    };
    const signature = {
      authority: "apple_developer_id",
      identity: "Developer ID Application: OnePix",
      schema_version: 1,
      state: "verified",
    } as const;
    const verification = {
      artifact_sha256: {
        "onePix.dmg": sha("data"),
        "onePix.zip": sha("zip-data"),
      },
      native_observation: {
        architecture: "x86_64",
        artifact_sha256: sha("data"),
        certificate_identity: signature.identity,
        checked_at: new Date().toISOString(),
        entitlements_sha256: sha("entitlements"),
        hardened_runtime: true,
        notarized: true,
        schema_version: 1,
        stapled: true,
        target: "darwin-x64",
        team_id: "PUBLICONEPIX",
      },
      notarization: {
        authority: "apple_notary",
        schema_version: 1,
        state: "verified",
      },
      schema_version: 1,
      signatures: {
        "onePix.dmg": signature,
        "onePix.zip": signature,
      },
      target: "darwin-x64",
    } as const;
    await Promise.all([
      writeFile(candidatePath, `${canonicalJson(candidate())}\n`),
      writeFile(inventoryPath, '{"bomFormat":"CycloneDX"}\n'),
      writeFile(join(releaseRoot, "onePix.dmg"), "data"),
      writeFile(join(releaseRoot, "onePix.zip"), "zip-data"),
      writeFile(join(releaseRoot, "latest-mac.yml"), "version: 0.1.0-rc.1\n"),
      writeFile(verificationPath, `${canonicalJson(verification)}\n`),
      writeFile(requestPath, `${JSON.stringify(request)}\n`),
    ]);
    try {
      const valid = await execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        trustedEvidenceScript,
        "collect-target",
        requestPath,
      ], { cwd: repositoryRoot, encoding: "utf8" });
      expect(valid.stdout).toBe(
        "RELEASE_HARDENING_TARGET_EVIDENCE_PASS target=darwin-x64 artifacts=2\n",
      );
      const collected = JSON.parse(await readFile(
        join(evidenceRoot, "target.json"),
        "utf8",
      ));
      expect(collected.runtime_target).toBe("darwin-x64");
      expect(collected.target_verification_sha256).toBe(
        sha(`${canonicalJson(verification)}\n`),
      );
      expect(collected.attestation_subjects).toContainEqual({
        name: "verification/darwin-x64.json",
        sha256: sha(`${canonicalJson(verification)}\n`),
      });

      await writeFile(requestPath, `${JSON.stringify({
        ...request,
        api_token: "must-not-enter-evidence",
      })}\n`);
      await expect(execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        trustedEvidenceScript,
        "collect-target",
        requestPath,
      ], { cwd: repositoryRoot, encoding: "utf8" })).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);

  it("CLI verifies a complete candidate-bound record and rejects a status-only forgery", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-target-cli-"));
    const candidatePath = join(root, "candidate.json");
    const recordPath = join(root, "target.json");
    const forgedPath = join(root, "forged.json");
    const freshCreatedAt = new Date().toISOString();
    await Promise.all([
      writeFile(candidatePath, `${canonicalJson(candidate())}\n`),
      writeFile(
        recordPath,
        `${canonicalJson(targetRecord("darwin-x64", freshCreatedAt))}\n`,
      ),
      writeFile(
        forgedPath,
        '{"runtime_target":"darwin-x64","status":"PASS"}\n',
      ),
    ]);
    try {
      const valid = await execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        trustedEvidenceScript,
        "verify-record",
        candidatePath,
        recordPath,
      ], { cwd: repositoryRoot, encoding: "utf8" });
      expect(valid.stdout).toBe("RELEASE_HARDENING_TRUSTED_RECORD_VALID target=darwin-x64\n");
      await expect(execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        trustedEvidenceScript,
        "verify-record",
        candidatePath,
        forgedPath,
      ], { cwd: repositoryRoot, encoding: "utf8" })).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);

  it("CLI writes a canonical shasum-compatible subject list from a validated target", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-target-checksums-"));
    const candidatePath = join(root, "candidate.json");
    const recordPath = join(root, "target.json");
    const outputPath = join(root, "subjects.sha256");
    const freshCreatedAt = new Date().toISOString();
    const record = targetRecord("darwin-x64", freshCreatedAt);
    await Promise.all([
      writeFile(candidatePath, `${canonicalJson(candidate())}\n`),
      writeFile(recordPath, `${canonicalJson(record)}\n`),
    ]);
    try {
      const valid = await execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        trustedEvidenceScript,
        "write-checksums",
        candidatePath,
        recordPath,
        outputPath,
      ], { cwd: repositoryRoot, encoding: "utf8" });
      expect(valid.stdout).toBe(
        "RELEASE_HARDENING_ATTESTATION_CHECKSUMS_PASS target=darwin-x64 subjects=3\n",
      );
      expect(await readFile(outputPath, "utf8")).toBe(
        record.attestation_subjects
          .map(({ name, sha256 }) => `${sha256} *${name}\n`)
          .join(""),
      );
      expect((await stat(outputPath)).mode & 0o777).toBe(0o600);

      await writeFile(recordPath, '{"runtime_target":"darwin-x64","status":"PASS"}\n');
      await expect(execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        trustedEvidenceScript,
        "write-checksums",
        candidatePath,
        recordPath,
        join(root, "forged.sha256"),
      ], { cwd: repositoryRoot, encoding: "utf8" })).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);

  it("CLI verifies downloaded publication bytes and rejects replacement bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-publication-cli-"));
    const candidatePath = join(root, "candidate.json");
    const requestPath = join(root, "publication-request.json");
    const freshCreatedAt = new Date().toISOString();
    const records = completeRecords(freshCreatedAt);
    const recordPaths: string[] = [];
    const files: Array<{
      path: string;
      runtime_target: (typeof RELEASE_HARDENING_TRUSTED_TARGETS)[number];
      source_path: string;
    }> = [];
    await writeFile(candidatePath, `${canonicalJson(candidate())}\n`);
    for (const record of records) {
      const recordPath = join(root, `${record.runtime_target}.json`);
      const sourcePath = join(root, `${record.runtime_target}.bin`);
      await Promise.all([
        writeFile(recordPath, `${canonicalJson(record)}\n`),
        writeFile(sourcePath, "data"),
      ]);
      recordPaths.push(recordPath);
      files.push({
        path: record.artifact_manifest.artifacts[0]!.path,
        runtime_target: record.runtime_target,
        source_path: sourcePath,
      });
    }
    await writeFile(requestPath, `${JSON.stringify({
      candidate_manifest_path: candidatePath,
      files,
      record_paths: recordPaths,
    })}\n`);
    try {
      const valid = await execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        trustedEvidenceScript,
        "verify-publication",
        requestPath,
      ], { cwd: repositoryRoot, encoding: "utf8" });
      expect(valid.stdout).toBe(
        "RELEASE_HARDENING_PUBLICATION_BYTES_VALID artifacts=3 targets=3\n",
      );

      await writeFile(files[2]!.source_path, "replacement");
      await expect(execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        trustedEvidenceScript,
        "verify-publication",
        requestPath,
      ], { cwd: repositoryRoot, encoding: "utf8" })).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);

  it("writes one manifest-bound target bundle atomically with private modes", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-target-bundle-"));
    const releaseRoot = join(root, "release");
    const evidenceRoot = join(root, "evidence");
    await mkdir(releaseRoot, { recursive: true });
    await mkdir(evidenceRoot, { recursive: true });
    const reports = await writeTrustedReports(root);
    await writeFile(join(releaseRoot, "onePix.dmg"), "data");
    await writeFile(join(releaseRoot, "latest-mac.yml"), "version: 0.1.0-rc.1\n");
    try {
      const bundle = await createReleaseHardeningTargetEvidenceBundle({
        artifact_paths: ["onePix.dmg"],
        candidate_manifest: candidate(),
        created_at: createdAt,
        github: {
          environment: "onepix-release-approval",
          event: "workflow_dispatch",
          job: "package-target",
          ref: "refs/heads/main",
          repository: "OnePix-ai/onePix",
          run_attempt: 1,
          run_id: 42,
          sha: candidateSha,
          workflow_ref:
            "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
        },
        inventory_sha256: sha("inventory"),
        notarization: {
          authority: "apple_notary",
          schema_version: 1,
          state: "verified",
        },
        output_root: evidenceRoot,
        release_root: releaseRoot,
        report_paths: reports as Record<
          "lifecycle_path" | "performance_path" | "stability_path" | "startup_path" | "update_path",
          string
        >,
        runtime_target: "darwin-x64",
        signatures: {
          "onePix.dmg": {
            authority: "apple_developer_id",
            identity: "Developer ID Application: OnePix",
            schema_version: 1,
            state: "verified",
          },
        },
        target_verification_sha256: sha("target-verification"),
        update_metadata_paths: ["latest-mac.yml"],
      });

      const artifactManifestBytes = await readFile(
        join(evidenceRoot, "artifact-manifest.json"),
      );
      expect(bundle.record.artifact_manifest_sha256).toBe(sha(artifactManifestBytes));
      expect(bundle.record.attestation_subjects).toContainEqual({
        name: "manifests/darwin-x64.json",
        sha256: sha(artifactManifestBytes),
      });
      for (const file of ["artifact-manifest.json", "target.json"]) {
        expect((await stat(join(evidenceRoot, file))).mode & 0o777).toBe(0o600);
        expect(await readFile(join(evidenceRoot, file), "utf8")).toMatch(/\n$/u);
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects a trusted report bound to a different release candidate", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-report-candidate-"));
    const releaseRoot = join(root, "release");
    const evidenceRoot = join(root, "evidence");
    await Promise.all([
      mkdir(releaseRoot, { recursive: true }),
      mkdir(evidenceRoot, { recursive: true }),
    ]);
    const reports = await writeTrustedReports(root) as Record<string, string>;
    await Promise.all([
      writeFile(join(releaseRoot, "onePix.dmg"), "data"),
      writeFile(join(releaseRoot, "latest-mac.yml"), "version: 0.1.0-rc.1\n"),
      writeFile(
        reports.startup_path!,
        `${canonicalJson(startupReport("b".repeat(40)))}\n`,
      ),
    ]);
    try {
      await expect(createReleaseHardeningTargetEvidenceBundle({
        artifact_paths: ["onePix.dmg"],
        candidate_manifest: candidate(),
        created_at: createdAt,
        github: targetRecord("darwin-x64").github,
        inventory_sha256: sha("inventory"),
        notarization: {
          authority: "apple_notary",
          schema_version: 1,
          state: "verified",
        },
        output_root: evidenceRoot,
        release_root: releaseRoot,
        report_paths: reports as Record<
          "lifecycle_path" | "performance_path" | "stability_path" | "startup_path" | "update_path",
          string
        >,
        runtime_target: "darwin-x64",
        signatures: {
          "onePix.dmg": artifactManifest("darwin-x64").artifacts[0]!.signature,
        },
        target_verification_sha256: sha("target-verification"),
        update_metadata_paths: ["latest-mac.yml"],
      })).rejects.toThrow(/candidate|report|startup/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects trusted performance evidence bound to a different frozen baseline", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-report-baseline-"));
    const releaseRoot = join(root, "release");
    const evidenceRoot = join(root, "evidence");
    await Promise.all([
      mkdir(releaseRoot, { recursive: true }),
      mkdir(evidenceRoot, { recursive: true }),
    ]);
    const reports = await writeTrustedReports(root) as Record<string, string>;
    const performance = JSON.parse(await readFile(reports.performance_path!, "utf8"));
    const wrongOutput = "7".repeat(64);
    performance.identities.legacy_baseline.subjects[0].output_sha256 = wrongOutput;
    for (const sample of [
      ...performance.subjects[0].warmups,
      ...performance.subjects[0].samples,
    ]) sample.output_sha256 = wrongOutput;
    await Promise.all([
      writeFile(join(releaseRoot, "onePix.dmg"), "data"),
      writeFile(join(releaseRoot, "latest-mac.yml"), "version: 0.1.0-rc.1\n"),
      writeFile(reports.performance_path!, `${canonicalJson(performance)}\n`),
    ]);
    try {
      await expect(createReleaseHardeningTargetEvidenceBundle({
        artifact_paths: ["onePix.dmg"],
        candidate_manifest: candidate(),
        created_at: createdAt,
        github: targetRecord("darwin-x64").github,
        inventory_sha256: sha("inventory"),
        notarization: {
          authority: "apple_notary",
          schema_version: 1,
          state: "verified",
        },
        output_root: evidenceRoot,
        release_root: releaseRoot,
        report_paths: reports as Record<
          "lifecycle_path" | "performance_path" | "stability_path" | "startup_path" | "update_path",
          string
        >,
        runtime_target: "darwin-x64",
        signatures: {
          "onePix.dmg": artifactManifest("darwin-x64").artifacts[0]!.signature,
        },
        target_verification_sha256: sha("target-verification"),
        update_metadata_paths: ["latest-mac.yml"],
      })).rejects.toThrow(/baseline|frozen|performance/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects unsigned lifecycle evidence from a trusted target bundle", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-report-mode-"));
    const releaseRoot = join(root, "release");
    const evidenceRoot = join(root, "evidence");
    await Promise.all([
      mkdir(releaseRoot, { recursive: true }),
      mkdir(evidenceRoot, { recursive: true }),
    ]);
    const reports = await writeTrustedReports(root) as Record<string, string>;
    await Promise.all([
      writeFile(join(releaseRoot, "onePix.dmg"), "data"),
      writeFile(join(releaseRoot, "latest-mac.yml"), "version: 0.1.0-rc.1\n"),
      writeFile(
        reports.lifecycle_path!,
        `${canonicalJson(lifecycleReport("current_unsigned_simulation"))}\n`,
      ),
    ]);
    try {
      await expect(createReleaseHardeningTargetEvidenceBundle({
        artifact_paths: ["onePix.dmg"],
        candidate_manifest: candidate(),
        created_at: createdAt,
        github: targetRecord("darwin-x64").github,
        inventory_sha256: sha("inventory"),
        notarization: {
          authority: "apple_notary",
          schema_version: 1,
          state: "verified",
        },
        output_root: evidenceRoot,
        release_root: releaseRoot,
        report_paths: reports as Record<
          "lifecycle_path" | "performance_path" | "stability_path" | "startup_path" | "update_path",
          string
        >,
        runtime_target: "darwin-x64",
        signatures: {
          "onePix.dmg": artifactManifest("darwin-x64").artifacts[0]!.signature,
        },
        target_verification_sha256: sha("target-verification"),
        update_metadata_paths: ["latest-mac.yml"],
      })).rejects.toThrow(/lifecycle|protected|unsigned/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("requires exactly one fresh record for every ordered runtime target", () => {
    expect(RELEASE_HARDENING_TRUSTED_TARGETS).toEqual(["darwin-x64", "darwin-arm64", "win32-x64"]);
    expect(validateReleaseHardeningTrustedTargetSet(completeRecords(), {
      candidate_manifest: candidate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
    })).toHaveLength(3);

    expect(() => validateReleaseHardeningTrustedTargetSet(completeRecords().slice(1), {
      candidate_manifest: candidate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
    })).toThrow(/target.*complete|three/iu);
    expect(() => validateReleaseHardeningTrustedTargetSet([
      ...completeRecords(),
      targetRecord("darwin-x64"),
    ], {
      candidate_manifest: candidate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
    })).toThrow(/target.*complete|three/iu);
    expect(() => validateReleaseHardeningTrustedTargetSet(completeRecords(), {
      candidate_manifest: candidate(),
      now: new Date("2026-08-06T12:00:01.000Z"),
    })).toThrow(/stale|expired/iu);
  });

  it("rejects identity, artifact digest, attestation, and unsafe evidence drift", () => {
    const records = completeRecords();
    const wrongVersion = structuredClone(records);
    wrongVersion[0]!.version = "0.1.1-rc.1";
    expect(() => validateReleaseHardeningTrustedTargetSet(wrongVersion, {
      candidate_manifest: candidate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
    })).toThrow(/version|identity/iu);

    const wrongDigest = structuredClone(records);
    wrongDigest[0]!.artifact_manifest_sha256 = sha("different manifest");
    expect(() => validateReleaseHardeningTrustedTargetSet(wrongDigest, {
      candidate_manifest: candidate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
    })).toThrow(/manifest.*digest/iu);

    const missingSubject = structuredClone(records);
    missingSubject[0]!.attestation_subjects.pop();
    expect(() => validateReleaseHardeningTrustedTargetSet(missingSubject, {
      candidate_manifest: candidate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
    })).toThrow(/attestation/iu);

    const unsafe = structuredClone(records) as unknown as Array<Record<string, unknown>>;
    unsafe[0]!.api_token = "release-secret";
    expect(() => validateReleaseHardeningTrustedTargetSet(unsafe, {
      candidate_manifest: candidate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
    })).toThrow(/invalid|unsafe|secret/iu);
  });

  it("verifies publication bytes against the already attested artifact manifests", () => {
    const records = completeRecords();
    const files = records.map((record) => ({
      bytes: Buffer.from("data"),
      path: record.artifact_manifest.artifacts[0]!.path,
      runtime_target: record.runtime_target,
    }));
    expect(verifyReleaseHardeningPublicationArtifacts(records, files)).toEqual({
      artifacts: 3,
      targets: RELEASE_HARDENING_TRUSTED_TARGETS,
    });
    expect(() => verifyReleaseHardeningPublicationArtifacts(records, [
      ...files.slice(0, 2),
      { ...files[2]!, bytes: Buffer.from("new bytes") },
    ])).toThrow(/digest/iu);
    expect(() => verifyReleaseHardeningPublicationArtifacts(records, [
      ...files,
      { ...files[0]!, path: "unexpected.exe" },
    ])).toThrow(/complete|unexpected/iu);
  });
});

describe("ReleaseHardening aggregate trusted audit", () => {
  it("CLI creates one canonical aggregate from all required evidence files", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-aggregate-cli-"));
    const candidatePath = join(root, "candidate.json");
    const gatePath = join(root, "gate.json");
    const priorPath = join(root, "prior.json");
    const requestPath = join(root, "aggregate-request.json");
    const outputPath = join(root, "aggregate.json");
    const checksumPath = join(root, "subjects.sha256");
    const freshCreatedAt = new Date().toISOString();
    const records = completeRecords(freshCreatedAt);
    const targetRecordPaths: string[] = [];
    for (const record of records) {
      const path = join(root, `${record.runtime_target}.json`);
      await writeFile(path, `${canonicalJson(record)}\n`);
      targetRecordPaths.push(path);
    }
    const prior = {
      media_resources_sha256: sha("media-resources"),
      standard_pipeline_sha256: sha("standard-pipeline"),
      provider_platform_sha256: sha("provider-platform"),
      specialized_pipelines_sha256: sha("specialized-pipelines"),
      desktop_workflows_sha256: sha("desktop-workflows"),
    };
    const request = {
      attestation_checksum_path: checksumPath,
      candidate_manifest_path: candidatePath,
      created_at: freshCreatedAt,
      github: {
        environment: "onepix-release-approval",
        event: "workflow_dispatch",
        job: "aggregate-audit",
        ref: "refs/heads/main",
        repository: "OnePix-ai/onePix",
        run_attempt: 1,
        run_id: 42,
        sha: candidateSha,
        workflow_ref:
          "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
      },
      local_gate_path: gatePath,
      output_path: outputPath,
      prior_evidence_path: priorPath,
      target_record_paths: targetRecordPaths,
    };
    await Promise.all([
      writeFile(candidatePath, `${canonicalJson(candidate())}\n`),
      writeFile(gatePath, `${canonicalJson(localGate())}\n`),
      writeFile(priorPath, `${canonicalJson(prior)}\n`),
      writeFile(requestPath, `${JSON.stringify(request)}\n`),
    ]);
    try {
      const valid = await execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        aggregateAuditScript,
        "create",
        requestPath,
      ], { cwd: repositoryRoot, encoding: "utf8" });
      expect(valid.stdout).toBe(
        "RELEASE_HARDENING_AGGREGATE_AUDIT_PASS targets=3 trusted=TRUSTED_PASS\n",
      );
      const source = await readFile(outputPath, "utf8");
      expect(source).toBe(`${canonicalJson(JSON.parse(source))}\n`);
      expect((await stat(outputPath)).mode & 0o777).toBe(0o600);
      const aggregate = JSON.parse(source);
      for (const [index, target] of RELEASE_HARDENING_TRUSTED_TARGETS.entries()) {
        expect(aggregate.target_record_sha256[target]).toBe(
          sha(await readFile(targetRecordPaths[index]!)),
        );
      }
      expect(await readFile(checksumPath, "utf8")).toBe(
        aggregate.attestation_subjects
          .toSorted((left: { name: string }, right: { name: string }) =>
            Buffer.compare(Buffer.from(left.name), Buffer.from(right.name))
          )
          .map(({ name, sha256 }: { name: string; sha256: string }) =>
            `${sha256} *${name}\n`
          )
          .join(""),
      );
      expect((await stat(checksumPath)).mode & 0o777).toBe(0o600);

      await writeFile(requestPath, `${JSON.stringify({
        ...request,
        target_record_paths: targetRecordPaths.slice(1),
      })}\n`);
      await expect(execFileAsync(process.execPath, [
        "--import",
        typescriptLoader,
        aggregateAuditScript,
        "create",
        requestPath,
      ], { cwd: repositoryRoot, encoding: "utf8" })).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);

  it("cross-binds local, prior, target, GitHub, and aggregate attestation evidence", () => {
    const records = completeRecords();
    const aggregate = createReleaseHardeningAggregateAudit({
      candidate_manifest: candidate(),
      created_at: createdAt,
      github: {
        environment: "onepix-release-approval",
        event: "workflow_dispatch",
        job: "aggregate-audit",
        ref: "refs/heads/main",
        repository: "OnePix-ai/onePix",
        run_attempt: 1,
        run_id: 42,
        sha: candidateSha,
        workflow_ref:
          "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
      },
      local_gate: localGate(),
      prior_evidence: {
        media_resources_sha256: sha("media-resources"),
        standard_pipeline_sha256: sha("standard-pipeline"),
        provider_platform_sha256: sha("provider-platform"),
        specialized_pipelines_sha256: sha("specialized-pipelines"),
        desktop_workflows_sha256: sha("desktop-workflows"),
      },
      target_records: records,
    });

    expect(validateReleaseHardeningAggregateAudit(aggregate, {
      candidate_manifest: candidate(),
      local_gate: localGate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
      target_records: records,
    }).trusted_status).toBe("TRUSTED_PASS");

    const missingAttestation = structuredClone(aggregate);
    missingAttestation.attestation_subjects.pop();
    expect(() => validateReleaseHardeningAggregateAudit(missingAttestation, {
      candidate_manifest: candidate(),
      local_gate: localGate(),
      now: new Date("2026-08-04T12:30:00.000Z"),
      target_records: records,
    })).toThrow(/attestation/iu);
  });
});
