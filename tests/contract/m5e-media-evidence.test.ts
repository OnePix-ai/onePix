import { describe, expect, it } from "vitest";

// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { M5E_MEDIA_PHASES, M5E_MEDIA_TERMINAL_STATUSES, createM5EMediaSubject, parseM5EMediaSubject, parseM5ETrustedWrapper } from "../../scripts/m5e/media-evidence.mjs";

const candidate = "a".repeat(40);

function phases(statuses: readonly string[]) {
  return M5E_MEDIA_PHASES.map((name: string, index: number) => ({
    elapsed_ms: statuses[index] === "NOT_RUN" ? 0 : index + 1,
    name,
    status: statuses[index],
  }));
}

function subject(overrides: Record<string, unknown> = {}) {
  return createM5EMediaSubject({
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
  return createM5EMediaSubject({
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

describe("M5E safe media and trusted wrapper evidence", () => {
  it("fixes the media phase and terminal contracts", () => {
    expect(M5E_MEDIA_PHASES).toEqual([
      "preflight",
      "authentication",
      "submission",
      "polling",
      "download",
      "decode",
      "cleanup",
    ]);
    expect(M5E_MEDIA_TERMINAL_STATUSES).toEqual([
      "PASSED",
      "FAILED",
      "SKIPPED",
      "BUDGET_BLOCKED",
    ]);
    expect(Object.isFrozen(M5E_MEDIA_PHASES)).toBe(true);
    expect(Object.isFrozen(M5E_MEDIA_TERMINAL_STATUSES)).toBe(true);
  });

  it("accepts only the fixed DashScope media release-candidate identity", () => {
    const passed = subject();
    expect(parseM5EMediaSubject(passed)).toMatchObject({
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
    ]) expect(() => parseM5EMediaSubject({ ...passed, ...mutation })).toThrow(/media/iu);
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
        ? createM5EMediaSubject({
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
      expect(parseM5EMediaSubject(evidence).terminal_status).toBe(terminal_status);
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
    expect(() => parseM5EMediaSubject({ ...passed, paid_operations: 0 }))
      .toThrow(/media/iu);
    expect(() => parseM5EMediaSubject({ ...passed, external_connections: 0 }))
      .toThrow(/media/iu);
    expect(() => parseM5EMediaSubject({ ...passed, phases: passed.phases.slice(1) }))
      .toThrow(/phase|media/iu);
    expect(() => parseM5EMediaSubject({
      ...passed,
      phases: passed.phases.map((phase: Record<string, unknown>, index: number) =>
        index === 1 ? { ...phase, status: "NOT_RUN", elapsed_ms: 0 } : phase
      ),
    })).toThrow(/media/iu);
    expect(() => parseM5EMediaSubject({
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
    ]) expect(() => parseM5EMediaSubject({ ...passed, ...forbidden })).toThrow(/media/iu);
    expect(() => parseM5EMediaSubject({
      ...passed,
      output: { ...passed.output, url: "https://example.invalid/video.mp4" },
    })).toThrow(/output|media/iu);
  });

  it("parses only exact candidate-bound GitHub wrappers", () => {
    const wrapper = {
      candidate,
      created_at: "2026-08-03T01:01:00.000Z",
      invocation_id: "https://github.com/OnePix-ai/onePix/actions/runs/123/attempts/1",
      job: "m5e-media-rc",
      lane: "media-rc",
      producer_result: "success",
      repository: "OnePix-ai/onePix",
      run_attempt: "1",
      run_id: "123",
      schema_version: 1,
      source_digest: candidate,
      status: "PASS",
      subject_path: "m5e-media-subject.json",
      subject_sha256: "c".repeat(64),
      trust_scope: "github-actions-attested-v1",
      workflow_ref: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/codex/m2-deterministic-core",
      workflow_sha: candidate,
    };
    expect(parseM5ETrustedWrapper(wrapper)).toEqual(wrapper);
    expect(Object.isFrozen(parseM5ETrustedWrapper(wrapper))).toBe(true);

    const local = {
      ...wrapper,
      job: "m5e-local-gate",
      lane: "local-gate",
      subject_path: "m5e-local-gate.json",
    };
    expect(parseM5ETrustedWrapper(local).lane).toBe("local-gate");
    for (const mutation of [
      { workflow_sha: "b".repeat(40) },
      { workflow_ref: "OnePix-ai/onePix/.github/workflows/other.yml@main" },
      { repository: "fork/onePix" },
      { run_attempt: 1 },
      { lane: "package" },
      { subject_path: "../subject.json" },
    ]) expect(() => parseM5ETrustedWrapper({ ...wrapper, ...mutation }))
      .toThrow(/wrapper/iu);
  });
});
