import { describe, expect, it } from "vitest";

// @ts-expect-error Executable Fixture matrix policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS, PROVIDER_VERIFICATION_FIXTURE_TEST_FILES, createProviderVerificationFixtureMatrixRecord, parseProviderVerificationFixtureVitestReport } from "../../scripts/quality/provider-verification/fixture-matrix.mjs";
// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { sha256 } from "../../scripts/quality/provider-core/evidence-schema.mjs";

const requiredIds = [
  "transport.auth.401", "transport.auth.403", "transport.rate.429",
  "transport.reject.4xx", "transport.upstream.5xx",
  "transport.close-before-headers", "transport.partial-body",
  "transport.stalled-body", "transport.total-timeout",
  "transport.cancel-backoff", "transport.malformed-json",
  "transport.duplicate-key", "transport.excessive-depth",
  "transport.oversized-body", "transport.redirect-submit-replay",
  "transport.redirect-cross-origin", "transport.dns-rebind",
  "transport.proxy-rebind",
  "async.submit.accepted", "async.submit.persisted",
  "async.submit.ambiguous", "async.poll.queued", "async.poll.running",
  "async.poll.transient", "async.poll.failed", "async.poll.task-mismatch",
  "async.recover.no-resubmit", "async.cancel.owned",
  "async.cancel.unsafe", "async.deadline.exhausted",
  "output.url.missing", "output.url.malformed",
  "output.url.credentials", "output.origin.disallowed",
  "output.address.private", "output.redirect.rejected",
  "output.download.closed", "output.bytes.oversized",
  "output.mime.mismatch", "output.container.truncated",
  "output.metadata.invalid", "output.task-ownership.mismatch",
  "text.choice.invalid", "text.json.invalid",
  "workflow.output.invalid", "workflow.cancel.exact-owned",
  "image.sync.success", "image.async.success",
  "video.async.success", "vision.decode.invalid",
  "speech.edge.frame-invalid", "speech.edge.cancel",
  "speech.workflow.output-invalid", "diagnostics.redacted",
  ...[
    "aihubmix", "aimlapi", "alibaba-qwen", "azure-openai",
    "cloudflare-workers-ai", "deepseek", "evolink", "google-gemini",
    "groq", "litellm-proxy", "minimax", "modelscope", "moonshot",
    "ollama", "oneapi", "openai", "pollinations", "volcengine-ark",
    "xai", "xiaomi-mimo",
  ].flatMap((providerId) => [
    "success", "bad-request", "auth", "permission", "rate-limit",
    "server", "malformed", "oversized", "timeout", "cancelled",
  ].map((matrixCase) => `llm.${providerId}.${matrixCase}`)),
  ...[
    "azure-ai-speech", "chatterbox-local", "elevenlabs",
    "google-gemini-tts", "minimax-tts", "siliconflow-speech",
    "xiaomi-mimo-tts",
  ].flatMap((providerId) => [
    "success", "bad-request", "authentication", "permission", "rate-limit",
    "server", "malformed-response", "oversized-response", "invalid-audio",
    "timeout-before-acceptance", "cancellation-before-request",
    "cancellation-during-body", "cancellation-during-finalization",
  ].map((matrixCase) => `tts.${providerId}.${matrixCase}`)),
];

function machineReport() {
  const assertionsByFile = new Map<string, Map<string, string>>();
  for (const file of PROVIDER_VERIFICATION_FIXTURE_TEST_FILES) assertionsByFile.set(file, new Map());
  for (const requirement of PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS) {
    assertionsByFile.get(requirement.test_file)?.set(requirement.test_name, "passed");
  }
  return {
    success: true,
    testResults: [...assertionsByFile].map(([file, assertions]) => ({
      assertionResults: assertions.size === 0
        ? [{ fullName: "fixture selection sentinel", status: "passed" }]
        : [...assertions].map(([fullName, status]) => ({ fullName, status })),
      name: `/workspace/onePix/${file}`,
      status: "passed",
    })),
  };
}

function reportBytes(report = machineReport()) {
  return Buffer.from(JSON.stringify(report));
}

describe("ProviderVerification machine-complete Fixture matrix", () => {
  it("commits the exact semantic requirement IDs in review order", () => {
    expect(PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.map(({ id }: { id: string }) => id)).toEqual(requiredIds);
    expect(new Set(requiredIds).size).toBe(requiredIds.length);
    expect(Object.isFrozen(PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS)).toBe(true);
    for (const requirement of PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS) {
      expect(Object.keys(requirement).sort()).toEqual([
        "capability",
        "id",
        "phase",
        "test_file",
        "test_name",
      ]);
      expect(Object.isFrozen(requirement)).toBe(true);
      expect(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES).toContain(requirement.test_file);
    }
  });

  it("selects the exact owning test files without wildcard ambiguity", () => {
    expect(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES).toEqual([
      "packages/testing/test/provider-fixture.test.ts",
      "tests/contract/provider-http.contract.test.ts",
      "packages/provider-adapters/test/http-transport.test.ts",
      "packages/provider-adapters/test/media-http-transport.test.ts",
      "packages/provider-adapters/test/direct-media-schema-hardening.test.ts",
      "packages/provider-adapters/test/direct-media-async-runtime.test.ts",
      "packages/provider-adapters/test/runninghub-policy.test.ts",
      "packages/provider-adapters/test/runninghub-workflow.test.ts",
      "packages/provider-adapters/test/dashscope-image.test.ts",
      "packages/provider-adapters/test/dashscope-video.test.ts",
      "packages/provider-adapters/test/dashscope-vision.test.ts",
      "packages/provider-adapters/test/seedance-video.test.ts",
      "packages/provider-adapters/test/openai-compatible-text.test.ts",
      "packages/provider-adapters/test/comfyui-workflow.test.ts",
      "packages/provider-adapters/test/workflow-speech-adapter.test.ts",
      "packages/media/test/download-adapter.test.ts",
      "packages/resources/test/bundle-loader.test.ts",
      "packages/resources/test/download-policy.test.ts",
      "packages/model-ports/test/speech.test.ts",
      "tests/integration/speech-providers-runtime.test.ts",
      "packages/provider-adapters/test/llm-binding-catalog.test.ts",
      "packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts",
      "packages/provider-adapters/test/llm-special-policy-providers.test.ts",
      "packages/provider-adapters/test/llm-local-proxy-providers.test.ts",
      "tests/contract/llm-provider-matrix.test.ts",
      "packages/provider-adapters/test/direct-tts-provider-matrix.test.ts",
    ]);
    expect(Object.isFrozen(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES)).toBe(true);
    expect(new Set(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES).size).toBe(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.length);
  });

  it("accounts for every exact passed assertion in a machine report", () => {
    const parsed = parseProviderVerificationFixtureVitestReport(reportBytes());
    expect(parsed.requirements).toEqual(requiredIds);
    expect(parsed.test_files).toEqual(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES);
    expect(parsed.tests).toHaveLength(requiredIds.length);
    expect(parsed.tests.every(({ status }: { status: string }) => status === "passed"))
      .toBe(true);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.tests)).toBe(true);
  });

  it("rejects omitted, skipped, failed, duplicate-file, and unexpected-file reports", () => {
    const omitted = machineReport();
    const provider = omitted.testResults.find(({ name }) =>
      name.endsWith("tests/contract/provider-http.contract.test.ts")
    )!;
    provider.assertionResults = provider.assertionResults.filter(({ fullName }) =>
      fullName !== "OpenAI-compatible HTTP contract maps HTTP 401 to AUTHENTICATION_FAILED"
    );
    expect(() => parseProviderVerificationFixtureVitestReport(reportBytes(omitted))).toThrow(/requirement/iu);

    for (const status of ["skipped", "failed"]) {
      const report = machineReport();
      const result = report.testResults.find(({ name }) =>
        name.endsWith("tests/contract/provider-http.contract.test.ts")
      )!;
      result.assertionResults.find(({ fullName }) => fullName.includes("HTTP 401"))!.status = status;
      expect(() => parseProviderVerificationFixtureVitestReport(reportBytes(report))).toThrow(/requirement|report/iu);
    }

    const duplicate = machineReport();
    duplicate.testResults.push(duplicate.testResults[0]!);
    expect(() => parseProviderVerificationFixtureVitestReport(reportBytes(duplicate))).toThrow(/file|report/iu);

    const unexpected = machineReport();
    unexpected.testResults.push({
      assertionResults: [{ fullName: "unexpected", status: "passed" }],
      name: "/workspace/onePix/tests/unexpected.test.ts",
      status: "passed",
    });
    expect(() => parseProviderVerificationFixtureVitestReport(reportBytes(unexpected))).toThrow(/file|report/iu);
  });

  it("creates the exact sorted local matrix record from the committed set", () => {
    const bytes = reportBytes();
    const record = createProviderVerificationFixtureMatrixRecord({
      candidate: "a".repeat(40),
      completedAt: "2026-08-03T00:04:00.000Z",
      externalConnections: 0,
      generationId: "provider-core-generation-11111111-1111-4111-8111-111111111111",
      paidOperations: 0,
      reportPath: "fixture-matrix-result.json",
      reportSha256: sha256(bytes),
      safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
      safeSnapshotSha256: "c".repeat(64),
    });
    expect(record.requirements).toEqual([...requiredIds].sort());
    expect(Object.isFrozen(record.requirements)).toBe(true);
  });
});
