import { describe, expect, it } from "vitest";

// @ts-expect-error Executable repeat policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256, PROVIDER_VERIFICATION_REPEAT_SCENARIOS, PROVIDER_VERIFICATION_REPEAT_TEST_FILES, PROVIDER_VERIFICATION_REPEAT_TEST_NAMES, parseProviderVerificationRepeatReport } from "../../scripts/quality/provider-verification/repeat.mjs";
// @ts-expect-error Executable local evidence policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_REPEAT_ATTEMPTS, createProviderVerificationAttemptRecord, createProviderVerificationRepeatRecord, parseProviderVerificationAttemptRecord, parseProviderVerificationRepeatRecord } from "../../scripts/quality/provider-verification/local-evidence.mjs";
// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { canonicalJson, sha256 } from "../../scripts/quality/provider-core/evidence-schema.mjs";

const candidate = "a".repeat(40);
const identity = Object.freeze({
  candidate,
  generationId: "provider-core-generation-11111111-1111-4111-8111-111111111111",
  safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
  safeSnapshotSha256: "c".repeat(64),
});
const exactNames = [
  "ComfyUI workflow adapter clones the pinned graph, binds exact parameters and upload results, and submits once",
  "ComfyUI workflow adapter collects a matching HTTP history and materializes only validated bound outputs",
  "ComfyUI workflow adapter deletes only the exact owned pending prompt",
  "RunningHub workflow execution submits exactly once and maps transmitted failures or malformed success to non-retryable SUBMISSION_UNKNOWN",
  "async direct media runtime submits once, persists the accepted task, then materializes a terminal result",
  "async direct media runtime restarts from the persisted recovery envelope without submitting again",
  "async direct media runtime retries transient polling but never the accepted submission",
  "async direct media runtime cancels an owned queued task and completes only after a durable safe failure",
  "Speech providers offline runtime integration keeps task leases isolated, restores A, and repeats Edge safely without external connections",
  "Speech providers offline runtime integration executes only reviewed ComfyUI tts-edge Speech and preserves explicit Workflow",
  "Speech providers offline runtime integration closes an active Edge client exactly once when synthesis is cancelled",
];

function tests() {
  return exactNames.map((name) => ({ name, status: "passed" }));
}

function report() {
  return Buffer.from(JSON.stringify({
    success: true,
    testResults: PROVIDER_VERIFICATION_REPEAT_TEST_FILES.map((file: string) => ({
      assertionResults: exactNames
        .filter((name) =>
          file.includes("comfyui")
            ? name.startsWith("ComfyUI")
            : file.includes("runninghub")
              ? name.startsWith("RunningHub")
              : file.includes("direct-media")
                ? name.startsWith("async direct media")
                : name.startsWith("Speech providers offline runtime"))
        .map((fullName) => ({ fullName, status: "passed" })),
      name: `/workspace/onePix/${file}`,
      status: "passed",
    })),
  }));
}

function attempts() {
  return Array.from({ length: PROVIDER_VERIFICATION_REPEAT_ATTEMPTS }, (_value, index) => ({
    attempt: index + 1,
    external_connections: 0,
    paid_operations: 0,
    safe_result_sha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
    scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
    status: "PASS",
  }));
}

describe("ProviderVerification consolidated cross-slice repeats", () => {
  it("reuses the exact eleven WorkflowProviders, Direct media providers, and Speech providers assertions", () => {
    expect(PROVIDER_VERIFICATION_REPEAT_TEST_NAMES).toEqual(exactNames);
    expect(PROVIDER_VERIFICATION_REPEAT_SCENARIOS).toEqual([
      "workflow-submit",
      "workflow-collect",
      "workflow-cancel",
      "workflow-ambiguous-submission",
      "direct-media-submit",
      "direct-media-recover",
      "direct-media-poll",
      "direct-media-cancel",
      "speech-edge-lease-resume",
      "speech-comfyui-workflow",
      "speech-edge-cancel",
    ]);
    expect(new Set(PROVIDER_VERIFICATION_REPEAT_TEST_NAMES).size).toBe(11);
    expect(new Set(PROVIDER_VERIFICATION_REPEAT_SCENARIOS).size).toBe(11);
    expect(PROVIDER_VERIFICATION_REPEAT_TEST_FILES).toEqual([
      "packages/provider-adapters/test/comfyui-workflow.test.ts",
      "packages/provider-adapters/test/runninghub-workflow.test.ts",
      "packages/provider-adapters/test/direct-media-async-runtime.test.ts",
      "tests/integration/speech-providers-runtime.test.ts",
    ]);
  });

  it("derives one canonical safe-result digest and parses a machine report", () => {
    expect(PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256).toBe(sha256(Buffer.from(
      `${canonicalJson(tests())}\n`,
    )));
    expect(parseProviderVerificationRepeatReport(report())).toEqual(tests());
    expect(Object.isFrozen(parseProviderVerificationRepeatReport(report()))).toBe(true);
  });

  it("rejects omitted, duplicate, skipped, failed, and malformed report assertions", () => {
    const valid = JSON.parse(report().toString("utf8"));
    const first = valid.testResults[0].assertionResults[0];
    for (const mutate of [
      (value: typeof valid) => value.testResults[0].assertionResults.shift(),
      (value: typeof valid) => value.testResults[0].assertionResults.push(first),
      (value: typeof valid) => { value.testResults[0].assertionResults[0].status = "skipped"; },
      (value: typeof valid) => { value.testResults[0].assertionResults[0].status = "failed"; },
      (value: typeof valid) => { value.success = false; },
    ]) {
      const changed = structuredClone(valid);
      mutate(changed);
      expect(() => parseProviderVerificationRepeatReport(Buffer.from(JSON.stringify(changed))))
        .toThrow(/repeat/iu);
    }
    expect(() => parseProviderVerificationRepeatReport(Buffer.from("not-json"))).toThrow(/repeat/iu);
  });

  it("requires twenty exact zero-network and zero-cost attempt summaries", () => {
    const repeated = createProviderVerificationRepeatRecord({
      ...identity,
      attempts: attempts(),
      completedAt: "2026-08-03T00:06:00.000Z",
      externalConnections: 0,
      paidOperations: 0,
    });
    expect(parseProviderVerificationRepeatRecord(repeated).attempts).toHaveLength(20);
    expect(() => parseProviderVerificationRepeatRecord({
      ...repeated,
      attempts: repeated.attempts.slice(0, 19),
    })).toThrow(/20/iu);
    for (const mutation of [
      { external_connections: 1 },
      { paid_operations: 1 },
      { safe_result_sha256: "f".repeat(64) },
      { scenarios: repeated.attempts[0].scenarios.slice().reverse() },
    ]) expect(() => parseProviderVerificationRepeatRecord({
      ...repeated,
      attempts: repeated.attempts.map((attempt: Record<string, unknown>, index: number) =>
        index === 0 ? { ...attempt, ...mutation } : attempt
      ),
    })).toThrow(/repeat|attempt/iu);
  });

  it("binds every persisted attempt to all eleven exact passed assertions", () => {
    const attempt = createProviderVerificationAttemptRecord({
      ...identity,
      attempt: 1,
      externalConnections: 0,
      outputSha256: "b".repeat(64),
      paidOperations: 0,
      safeResultSha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
      scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
      tests: tests(),
    });
    expect(parseProviderVerificationAttemptRecord(attempt).tests).toEqual(tests());
    expect(() => parseProviderVerificationAttemptRecord({
      ...attempt,
      tests: attempt.tests.slice(1),
    })).toThrow(/attempt/iu);
    expect(() => parseProviderVerificationAttemptRecord({
      ...attempt,
      tests: attempt.tests.map((test: Record<string, unknown>, index: number) =>
        index === 0 ? { ...test, name: "different" } : test
      ),
    })).toThrow(/attempt/iu);
  });
});
