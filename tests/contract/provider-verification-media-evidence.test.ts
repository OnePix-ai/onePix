import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_MEDIA_PHASES, PROVIDER_VERIFICATION_MEDIA_TERMINAL_STATUSES, createProviderVerificationMediaSubject, parseProviderVerificationMediaSubject, parseProviderVerificationTrustedWrapper } from "../../scripts/quality/provider-verification/media-evidence.mjs";
// @ts-expect-error Executable local evidence policy intentionally has no declaration file.
import { createProviderVerificationAuditRecord } from "../../scripts/quality/provider-verification/local-evidence.mjs";
// @ts-expect-error Executable redaction policy intentionally has no declaration file.
import { assertProviderVerificationSafeEvidenceBytes } from "../../scripts/quality/provider-verification/redaction.mjs";
// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { canonicalJson, sha256 } from "../../scripts/quality/provider-core/evidence-schema.mjs";
// @ts-expect-error Executable writer intentionally has no declaration file.
import { parseProviderVerificationTrustedRecordArgs, writeProviderVerificationTrustedRecord } from "../../scripts/write-provider-verification-trusted-record.mjs";

const candidate = "a".repeat(40);

function canonicalBytes(value: unknown) {
  return Buffer.from(`${canonicalJson(value)}\n`);
}

function phases(statuses: readonly string[]) {
  return PROVIDER_VERIFICATION_MEDIA_PHASES.map((name: string, index: number) => ({
    elapsed_ms: statuses[index] === "NOT_RUN" ? 0 : index + 1,
    name,
    status: statuses[index],
  }));
}

function subject(overrides: Record<string, unknown> = {}) {
  return createProviderVerificationMediaSubject({
    candidate,
    completedAt: "2026-08-03T01:00:02.000Z",
    externalConnections: 7,
    output: {
      bytes: 1,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      duration_ms: 2_000,
      height: 720,
      mime_type: "video/mp4",
      sha256: "b".repeat(64),
      video_codec: "h264",
      width: 1_280,
    },
    paidOperations: 1,
    phases: phases(Array(7).fill("PASSED")),
    safeReason: null,
    startedAt: "2026-08-03T01:00:00.000Z",
    terminalStatus: "PASSED",
    ...overrides,
  });
}

function blocked(terminalStatus: "BUDGET_BLOCKED" | "SKIPPED") {
  return createProviderVerificationMediaSubject({
    candidate,
    completedAt: "2026-08-03T01:00:00.001Z",
    externalConnections: 0,
    output: null,
    paidOperations: 0,
    phases: phases(["PASSED", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN"]),
    safeReason: terminalStatus === "BUDGET_BLOCKED"
      ? "budget-not-approved"
      : "credential-unavailable",
    startedAt: "2026-08-03T01:00:00.000Z",
    terminalStatus,
  });
}

describe("ProviderVerification safe media and trusted wrapper evidence", () => {
  it("fixes the media phase and terminal contracts", () => {
    expect(PROVIDER_VERIFICATION_MEDIA_PHASES).toEqual([
      "preflight",
      "authentication",
      "submission",
      "polling",
      "download",
      "decode",
      "cleanup",
    ]);
    expect(PROVIDER_VERIFICATION_MEDIA_TERMINAL_STATUSES).toEqual([
      "PASSED",
      "FAILED",
      "SKIPPED",
      "BUDGET_BLOCKED",
    ]);
    expect(Object.isFrozen(PROVIDER_VERIFICATION_MEDIA_PHASES)).toBe(true);
    expect(Object.isFrozen(PROVIDER_VERIFICATION_MEDIA_TERMINAL_STATUSES)).toBe(true);
  });

  it("accepts only the fixed DashScope media release-candidate identity", () => {
    const passed = subject();
    expect(parseProviderVerificationMediaSubject(passed)).toMatchObject({
      adapter_id: "dashscope-media",
      adapter_version: "1.0.0",
      capability: "video",
      lane: "media-rc",
      model_id: "wan2.7-t2v-2026-06-12",
      model_version: "2026-06-12",
      protocol: "dashscope-video-text",
      provider_id: "dashscope",
      repository: "OnePix-ai/onePix",
      terminal_status: "PASSED",
    });
    expect(Object.isFrozen(passed)).toBe(true);
    expect(Object.isFrozen(passed.phases)).toBe(true);
    expect(Object.isFrozen(passed.output)).toBe(true);

    for (const mutation of [
      { provider_id: "kling" },
      { adapter_version: "latest" },
      { model_id: "wan2.7-t2v-latest" },
      { protocol: "openai-video" },
      { repository: "fork/onePix" },
    ]) expect(() => parseProviderVerificationMediaSubject({ ...passed, ...mutation })).toThrow(/media/iu);
  });

  it("keeps budget and credential terminal evidence zero-cost and incomplete", () => {
    expect(blocked("BUDGET_BLOCKED")).toMatchObject({
      external_connections: 0,
      output: null,
      paid_operations: 0,
      safe_reason: "budget-not-approved",
      terminal_status: "BUDGET_BLOCKED",
    });
    expect(blocked("SKIPPED")).toMatchObject({
      external_connections: 0,
      output: null,
      paid_operations: 0,
      safe_reason: "credential-unavailable",
      terminal_status: "SKIPPED",
    });
    for (const terminal_status of ["FAILED", "SKIPPED", "BUDGET_BLOCKED"] as const) {
      const evidence = terminal_status === "FAILED"
        ? createProviderVerificationMediaSubject({
            candidate,
            completedAt: "2026-08-03T01:00:00.003Z",
            externalConnections: 1,
            output: null,
            paidOperations: 0,
            phases: phases(["PASSED", "FAILED", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "PASSED"]),
            safeReason: "phase-failed",
            startedAt: "2026-08-03T01:00:00.000Z",
            terminalStatus: terminal_status,
          })
        : blocked(terminal_status);
      expect(parseProviderVerificationMediaSubject(evidence).terminal_status).toBe(terminal_status);
    }
  });

  it("binds accepted authentication, submission, cost, output, and ordered phases", () => {
    const passed = subject();
    expect(passed.output).toEqual({
      bytes: 1,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      duration_ms: 2_000,
      height: 720,
      mime_type: "video/mp4",
      sha256: "b".repeat(64),
      video_codec: "h264",
      width: 1_280,
    });
    expect(() => parseProviderVerificationMediaSubject({ ...passed, paid_operations: 0 }))
      .toThrow(/media/iu);
    expect(() => parseProviderVerificationMediaSubject({ ...passed, external_connections: 0 }))
      .toThrow(/media/iu);
    expect(() => parseProviderVerificationMediaSubject({ ...passed, phases: passed.phases.slice(1) }))
      .toThrow(/phase|media/iu);
    expect(() => parseProviderVerificationMediaSubject({
      ...passed,
      phases: passed.phases.map((phase: Record<string, unknown>, index: number) =>
        index === 1 ? { ...phase, status: "NOT_RUN", elapsed_ms: 0 } : phase
      ),
    })).toThrow(/media/iu);
    expect(() => parseProviderVerificationMediaSubject({
      ...passed,
      output: { ...passed.output, width: 1_920 },
    })).toThrow(/output|media/iu);
  });

  it("has no schema position for secrets, prompts, ids, URLs, paths, or diagnostics", () => {
    const passed = subject();
    for (const forbidden of [
      { api_key: "secret" },
      { prompt: "constant prompt" },
      { task_id: "provider-task" },
      { url: "https://example.invalid/video.mp4" },
      { path: "/private/tmp/video.mp4" },
      { diagnostics: "provider response" },
    ]) expect(() => parseProviderVerificationMediaSubject({ ...passed, ...forbidden })).toThrow(/media/iu);
    expect(() => parseProviderVerificationMediaSubject({
      ...passed,
      output: { ...passed.output, url: "https://example.invalid/video.mp4" },
    })).toThrow(/output|media/iu);
  });

  it("parses only exact candidate-bound GitHub wrappers", () => {
    const wrapper = {
      candidate,
      created_at: "2026-08-03T01:01:00.000Z",
      invocation_id: "https://github.com/OnePix-ai/onePix/actions/runs/123/attempts/1",
      job: "provider-verification-media-rc",
      lane: "media-rc",
      producer_result: "success",
      repository: "OnePix-ai/onePix",
      run_attempt: "1",
      run_id: "123",
      schema_version: 1,
      source_digest: candidate,
      status: "PASS",
      subject_path: "provider-verification-media-subject.json",
      subject_sha256: "c".repeat(64),
      trust_scope: "github-actions-attested-v1",
      workflow_ref: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/codex/m2-deterministic-core",
      workflow_sha: candidate,
    };
    expect(parseProviderVerificationTrustedWrapper(wrapper)).toEqual(wrapper);
    expect(Object.isFrozen(parseProviderVerificationTrustedWrapper(wrapper))).toBe(true);

    const local = {
      ...wrapper,
      job: "provider-verification-local",
      lane: "local-gate",
      subject_path: "provider-verification-local-gate.json",
    };
    expect(parseProviderVerificationTrustedWrapper(local).lane).toBe("local-gate");
    for (const mutation of [
      { workflow_sha: "b".repeat(40) },
      { workflow_ref: "OnePix-ai/onePix/.github/workflows/other.yml@main" },
      { repository: "fork/onePix" },
      { run_attempt: 1 },
      { lane: "package" },
      { subject_path: "../subject.json" },
    ]) expect(() => parseProviderVerificationTrustedWrapper({ ...wrapper, ...mutation }))
      .toThrow(/wrapper/iu);
  });

  it("accepts only canonical bounded subject bytes without private material", () => {
    const entries = [
      {
        bytes: canonicalBytes({ candidate, status: "PASS" }),
        name: "provider-verification-local-gate.json",
      },
      {
        bytes: canonicalBytes(subject()),
        name: "provider-verification-media-subject.json",
      },
    ];
    expect(() => assertProviderVerificationSafeEvidenceBytes(entries, {
      forbiddenValues: ["dashscope-private-key"],
    })).not.toThrow();
    expect(() => assertProviderVerificationSafeEvidenceBytes([
      ...entries,
      { bytes: canonicalBytes({ status: "PASS" }), name: "unknown.json" },
    ])).toThrow(/file|evidence/iu);
    expect(() => assertProviderVerificationSafeEvidenceBytes([{
      bytes: Buffer.from(`{"status":"PASS","candidate":"${candidate}"}\n`),
      name: "provider-verification-local-gate.json",
    }])).toThrow(/canonical|evidence/iu);
  });

  it.each([
    ["raw API key", "dashscope-private-key"],
    ["Base64 API key", Buffer.from("dashscope-private-key").toString("base64")],
    ["hex API key", Buffer.from("dashscope-private-key").toString("hex")],
    ["prompt fragment", "white square moves slowly"],
    ["HTTP URL", "http://127.0.0.1/private"],
    ["HTTPS URL", "https://provider.invalid/private"],
    ["signed query", "signature=private"],
    ["authorization", "Authorization: Bearer private"],
    ["Provider task id", "task-video-private-1"],
    ["Provider request id", "request_id=private-1"],
    ["POSIX absolute path", "/private/tmp/onepix/video.mp4"],
    ["Windows absolute path", "C:\\Users\\runner\\video.mp4"],
    ["temporary root", "onepix-provider-verification-media-private"],
  ])("rejects %s from decoded and raw evidence strings", (_name, privateValue) => {
    const entry = {
      bytes: canonicalBytes({ note: privateValue, status: "PASS" }),
      name: "provider-verification-local-gate.json",
    };
    expect(() => assertProviderVerificationSafeEvidenceBytes([entry], {
      forbiddenValues: ["dashscope-private-key"],
    })).toThrow(/private|safe|evidence/iu);
  });

  it("writes only deterministic candidate-bound media wrappers", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-writer-"));
    const subjectPath = join(root, "test-results", "provider-verification", "trusted", "media-subject.json");
    const outputPath = join(root, "test-results", "provider-verification", "trusted", "media-rc.json");
    await mkdir(join(root, "test-results", "provider-verification", "trusted"), { recursive: true });
    const media = canonicalBytes(subject());
    await writeFile(subjectPath, media);
    const environment = {
      GITHUB_JOB: "provider-verification-media-rc",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "123",
      GITHUB_WORKFLOW_REF: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/codex/m2-deterministic-core",
      GITHUB_WORKFLOW_SHA: candidate,
      ONEPIX_PROVIDER_VERIFICATION_CANDIDATE: candidate,
      ONEPIX_PROVIDER_VERIFICATION_PRODUCER_RESULT: "success",
      ONEPIX_RC_DASHSCOPE_API_KEY: "dashscope-private-key",
    };
    try {
      const record = await writeProviderVerificationTrustedRecord({
        lane: "media-rc",
        output: "test-results/provider-verification/trusted/media-rc.json",
        subject: "test-results/provider-verification/trusted/media-subject.json",
      }, {
        environment,
        now: () => new Date("2026-08-03T01:01:00.000Z"),
        repositoryRoot: root,
      });

      expect(record).toMatchObject({
        candidate,
        job: "provider-verification-media-rc",
        lane: "media-rc",
        subject_path: "provider-verification-media-subject.json",
        subject_sha256: sha256(media),
      });
      expect(JSON.parse(await readFile(outputPath, "utf8"))).toEqual(record);
      expect(await readFile(outputPath, "utf8")).not.toContain("dashscope-private-key");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("wraps a budget-blocked media subject without Provider authority", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-budget-wrapper-"));
    const trustedRoot = join(root, "test-results", "provider-verification", "trusted");
    await mkdir(trustedRoot, { recursive: true });
    await writeFile(
      join(trustedRoot, "media-subject.json"),
      canonicalBytes(blocked("BUDGET_BLOCKED")),
    );
    try {
      await expect(writeProviderVerificationTrustedRecord({
        lane: "media-rc",
        output: "test-results/provider-verification/trusted/media-rc.json",
        subject: "test-results/provider-verification/trusted/media-subject.json",
      }, {
        environment: {
          GITHUB_JOB: "provider-verification-media-rc",
          GITHUB_RUN_ATTEMPT: "1",
          GITHUB_RUN_ID: "123",
          GITHUB_WORKFLOW_REF: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/codex/m2-deterministic-core",
          GITHUB_WORKFLOW_SHA: candidate,
          ONEPIX_PROVIDER_VERIFICATION_CANDIDATE: candidate,
          ONEPIX_PROVIDER_VERIFICATION_PRODUCER_RESULT: "success",
        },
        repositoryRoot: root,
      })).resolves.toMatchObject({ lane: "media-rc", status: "PASS" });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("writes only the fixed local-gate subject and wrapper paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-local-writer-"));
    const localRoot = join(root, "test-results", "provider-verification", candidate, "local");
    const trustedRoot = join(root, "test-results", "provider-verification", "trusted");
    await mkdir(localRoot, { recursive: true });
    await mkdir(trustedRoot, { recursive: true });
    const audit = canonicalBytes(createProviderVerificationAuditRecord({
      candidate,
      completedAt: "2026-08-03T01:00:02.000Z",
      gateSha256: "d".repeat(64),
      generationId: "provider-core-generation-22222222-2222-4222-8222-222222222222",
      safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
      safeSnapshotSha256: "c".repeat(64),
    }));
    await writeFile(join(localRoot, "audit.json"), audit);
    const environment = {
      GITHUB_JOB: "provider-verification-local",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "123",
      GITHUB_WORKFLOW_REF: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/codex/m2-deterministic-core",
      GITHUB_WORKFLOW_SHA: candidate,
      ONEPIX_PROVIDER_VERIFICATION_CANDIDATE: candidate,
      ONEPIX_PROVIDER_VERIFICATION_PRODUCER_RESULT: "success",
    };
    try {
      const record = await writeProviderVerificationTrustedRecord({
        lane: "local-gate",
        output: "test-results/provider-verification/trusted/local-gate.json",
        subject: `test-results/provider-verification/${candidate}/local/audit.json`,
      }, {
        environment,
        now: () => new Date("2026-08-03T01:01:00.000Z"),
        repositoryRoot: root,
      });

      expect(record).toMatchObject({
        candidate,
        job: "provider-verification-local",
        lane: "local-gate",
        subject_path: "provider-verification-local-gate.json",
        subject_sha256: sha256(audit),
      });
      expect(JSON.parse(await readFile(join(trustedRoot, "local-gate.json"), "utf8")))
        .toEqual(record);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects ambiguous trusted-writer arguments and untrusted workflow authority", async () => {
    expect(parseProviderVerificationTrustedRecordArgs([
      "--lane", "media-rc",
      "--subject", "test-results/provider-verification/trusted/media-subject.json",
      "--output", "test-results/provider-verification/trusted/media-rc.json",
    ])).toEqual({
      lane: "media-rc",
      output: "test-results/provider-verification/trusted/media-rc.json",
      subject: "test-results/provider-verification/trusted/media-subject.json",
    });
    for (const args of [
      [],
      ["--lane", "media-rc", "--lane", "local-gate"],
      ["--subject", "subject.json"],
      ["--unknown", "value"],
    ]) expect(() => parseProviderVerificationTrustedRecordArgs(args)).toThrow(/options|arguments|evidence/iu);

    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-writer-invalid-"));
    const trustedRoot = join(root, "test-results", "provider-verification", "trusted");
    await mkdir(trustedRoot, { recursive: true });
    await writeFile(join(trustedRoot, "media-subject.json"), canonicalBytes(subject()));
    const baseEnvironment = {
      GITHUB_JOB: "provider-verification-media-rc",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "123",
      GITHUB_WORKFLOW_REF: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@main",
      GITHUB_WORKFLOW_SHA: candidate,
      ONEPIX_PROVIDER_VERIFICATION_CANDIDATE: candidate,
      ONEPIX_PROVIDER_VERIFICATION_PRODUCER_RESULT: "success",
    };
    try {
      for (const mutation of [
        { GITHUB_JOB: "package" },
        { GITHUB_WORKFLOW_REF: "fork/onePix/.github/workflows/desktop-build.yml@main" },
        { GITHUB_WORKFLOW_SHA: "b".repeat(40) },
        { ONEPIX_PROVIDER_VERIFICATION_PRODUCER_RESULT: "failure" },
      ]) await expect(writeProviderVerificationTrustedRecord({
        lane: "media-rc",
        output: "test-results/provider-verification/trusted/media-rc.json",
        subject: "test-results/provider-verification/trusted/media-subject.json",
      }, {
        environment: { ...baseEnvironment, ...mutation },
        repositoryRoot: root,
      })).rejects.toThrow(/evidence|options/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
