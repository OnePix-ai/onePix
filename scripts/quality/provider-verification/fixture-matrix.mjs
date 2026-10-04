import {
  createProviderVerificationFixtureMatrixRecord as createLocalFixtureMatrixRecord,
} from "./local-evidence.mjs";

const file = Object.freeze({
  comfyUi: "packages/provider-adapters/test/comfyui-workflow.test.ts",
  dashscopeImage: "packages/provider-adapters/test/dashscope-image.test.ts",
  dashscopeVideo: "packages/provider-adapters/test/dashscope-video.test.ts",
  dashscopeVision: "packages/provider-adapters/test/dashscope-vision.test.ts",
  directAsync: "packages/provider-adapters/test/direct-media-async-runtime.test.ts",
  directSchema: "packages/provider-adapters/test/direct-media-schema-hardening.test.ts",
  directTtsMatrix: "packages/provider-adapters/test/direct-tts-provider-matrix.test.ts",
  download: "packages/media/test/download-adapter.test.ts",
  downloadPolicy: "packages/resources/test/download-policy.test.ts",
  fixture: "packages/testing/test/provider-fixture.test.ts",
  http: "packages/provider-adapters/test/http-transport.test.ts",
  llmBindingCatalog: "packages/provider-adapters/test/llm-binding-catalog.test.ts",
  llmFixed: "packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts",
  llmLocalProxy: "packages/provider-adapters/test/llm-local-proxy-providers.test.ts",
  llmMatrix: "tests/contract/llm-provider-matrix.test.ts",
  llmSpecial: "packages/provider-adapters/test/llm-special-policy-providers.test.ts",
  mediaHttp: "packages/provider-adapters/test/media-http-transport.test.ts",
  openAiText: "packages/provider-adapters/test/openai-compatible-text.test.ts",
  providerHttp: "tests/contract/provider-http.contract.test.ts",
  runningHubPolicy: "packages/provider-adapters/test/runninghub-policy.test.ts",
  runningHubWorkflow: "packages/provider-adapters/test/runninghub-workflow.test.ts",
  seedanceVideo: "packages/provider-adapters/test/seedance-video.test.ts",
  speechIntegration: "tests/integration/speech-providers-runtime.test.ts",
  speechModel: "packages/model-ports/test/speech.test.ts",
  structuralMedia: "packages/resources/test/bundle-loader.test.ts",
  workflowSpeech: "packages/provider-adapters/test/workflow-speech-adapter.test.ts",
});

export const PROVIDER_VERIFICATION_FIXTURE_TEST_FILES = Object.freeze([
  file.fixture,
  file.providerHttp,
  file.http,
  file.mediaHttp,
  file.directSchema,
  file.directAsync,
  file.runningHubPolicy,
  file.runningHubWorkflow,
  file.dashscopeImage,
  file.dashscopeVideo,
  file.dashscopeVision,
  file.seedanceVideo,
  file.openAiText,
  file.comfyUi,
  file.workflowSpeech,
  file.download,
  file.structuralMedia,
  file.downloadPolicy,
  file.speechModel,
  file.speechIntegration,
  file.llmBindingCatalog,
  file.llmFixed,
  file.llmSpecial,
  file.llmLocalProxy,
  file.llmMatrix,
  file.directTtsMatrix,
]);

function requirement(capability, id, phase, testFile, testName) {
  return Object.freeze({
    capability,
    id,
    phase,
    test_file: testFile,
    test_name: testName,
  });
}

export const PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS = Object.freeze([
  requirement("provider-transport", "transport.auth.401", "authentication", file.providerHttp,
    "OpenAI-compatible HTTP contract maps HTTP 401 to AUTHENTICATION_FAILED"),
  requirement("provider-transport", "transport.auth.403", "authentication", file.providerHttp,
    "OpenAI-compatible HTTP contract maps HTTP 403 to PERMISSION_DENIED"),
  requirement("provider-transport", "transport.rate.429", "request", file.providerHttp,
    "OpenAI-compatible HTTP contract maps HTTP 429 to RATE_LIMITED"),
  requirement("provider-transport", "transport.reject.4xx", "request", file.runningHubPolicy,
    "RunningHub provider boundary policy maps HTTP 400 to UPSTREAM_REJECTED"),
  requirement("provider-transport", "transport.upstream.5xx", "request", file.providerHttp,
    "OpenAI-compatible HTTP contract maps HTTP 500 to UPSTREAM_UNAVAILABLE"),
  requirement("provider-transport", "transport.close-before-headers", "transport", file.providerHttp,
    "OpenAI-compatible HTTP contract maps close-before-headers to retryable network unavailability"),
  requirement("provider-transport", "transport.partial-body", "transport", file.providerHttp,
    "OpenAI-compatible HTTP contract maps a partial response close without retaining partial bytes"),
  requirement("provider-transport", "transport.stalled-body", "transport", file.providerHttp,
    "OpenAI-compatible HTTP contract maps a stalled body to TIMEOUT"),
  requirement("provider-transport", "transport.total-timeout", "transport", file.providerHttp,
    "OpenAI-compatible HTTP contract enforces the total deadline across request and retry"),
  requirement("provider-transport", "transport.cancel-backoff", "transport", file.providerHttp,
    "OpenAI-compatible HTTP contract propagates probe identity during concrete GET retry backoff cancellation"),
  requirement("provider-transport", "transport.malformed-json", "decode", file.providerHttp,
    "OpenAI-compatible HTTP contract rejects malformed JSON from the real transport"),
  requirement("provider-transport", "transport.duplicate-key", "decode", file.providerHttp,
    "OpenAI-compatible HTTP contract rejects duplicate sensitive key from the real transport"),
  requirement("provider-transport", "transport.excessive-depth", "decode", file.openAiText,
    "hostile provider JSON accepts depth 64 and rejects depth 65 without recursive overflow"),
  requirement("provider-transport", "transport.oversized-body", "decode", file.providerHttp,
    "OpenAI-compatible HTTP contract rejects an OpenAI JSON body larger than the adapter bound"),
  requirement("provider-transport", "transport.redirect-submit-replay", "transport", file.mediaHttp,
    "provider media HTTP transport rejects every submit redirect without replaying a media request"),
  requirement("provider-transport", "transport.redirect-cross-origin", "transport", file.providerHttp,
    "OpenAI-compatible HTTP contract preserves transport rejection for a cross-origin redirect without following it"),
  requirement("provider-transport", "transport.dns-rebind", "transport", file.http,
    "provider HTTP transport uses only the pinned authorization answers when DNS changes before connect"),
  requirement("provider-transport", "transport.proxy-rebind", "transport", file.http,
    "provider HTTP transport rejects proxy rebinding when any resolved proxy address is private"),

  requirement("async-media", "async.submit.accepted", "submit", file.directAsync,
    "async direct media runtime submits once, persists the accepted task, then materializes a terminal result"),
  requirement("async-media", "async.submit.persisted", "submit", file.directAsync,
    "async direct media runtime submits once, persists the accepted task, then materializes a terminal result"),
  requirement("async-media", "async.submit.ambiguous", "submit", file.directAsync,
    "async direct media runtime uses exact external-ID reconciliation after an ambiguous submit without resubmitting"),
  requirement("async-media", "async.poll.queued", "poll", file.runningHubWorkflow,
    "RunningHub workflow execution polls queued 813 and running 804 until strict success, then materializes only through the injected port"),
  requirement("async-media", "async.poll.running", "poll", file.runningHubWorkflow,
    "RunningHub workflow execution polls queued 813 and running 804 until strict success, then materializes only through the injected port"),
  requirement("async-media", "async.poll.transient", "poll", file.directAsync,
    "async direct media runtime retries transient polling but never the accepted submission"),
  requirement("async-media", "async.poll.failed", "poll", file.dashscopeImage,
    "DashScope Image adapter maps the official asynchronous FAILED body to a confirmed rejection"),
  requirement("async-media", "async.poll.task-mismatch", "poll", file.dashscopeImage,
    "DashScope Image adapter rejects FAILED output with a mismatched task"),
  requirement("async-media", "async.recover.no-resubmit", "recover", file.directAsync,
    "async direct media runtime restarts from the persisted recovery envelope without submitting again"),
  requirement("async-media", "async.cancel.owned", "cancel", file.directAsync,
    "async direct media runtime cancels an owned queued task and completes only after a durable safe failure"),
  requirement("async-media", "async.cancel.unsafe", "cancel", file.directAsync,
    "async direct media runtime detaches a running task and reports CANCEL_UNSAFE"),
  requirement("async-media", "async.deadline.exhausted", "poll", file.directAsync,
    "async direct media runtime stops before a second pending poll when its interval reaches the deadline"),

  requirement("provider-output", "output.url.missing", "decode", file.seedanceVideo,
    "Seedance Video rejects malformed success without content with redacted OUTPUT_INVALID"),
  requirement("provider-output", "output.url.malformed", "decode", file.dashscopeImage,
    "DashScope Image adapter validates result URLs before invoking the materializer"),
  requirement("provider-output", "output.url.credentials", "download", file.dashscopeImage,
    "DashScope Image adapter does not publish a DashScope output rejected for credentials"),
  requirement("provider-output", "output.origin.disallowed", "download", file.downloadPolicy,
    "RunningHub reviewed output origin policy rejects https://unreviewed.example/outputs/result.png before transport review"),
  requirement("provider-output", "output.address.private", "download", file.download,
    "VerifiedDownloadAdapter policy and transport rejects a private or mixed DNS answer before transport"),
  requirement("provider-output", "output.redirect.rejected", "download", file.download,
    "VerifiedDownloadAdapter policy and transport rejects redirect host changes before a second request"),
  requirement("provider-output", "output.download.closed", "download", file.download,
    "VerifiedDownloadAdapter policy and transport stops an injected response stream after cancellation and cleans the partial"),
  requirement("provider-output", "output.bytes.oversized", "download", file.download,
    "VerifiedDownloadAdapter media verification enforces declared and observed byte ceilings before publication"),
  requirement("provider-output", "output.mime.mismatch", "decode", file.download,
    "VerifiedDownloadAdapter policy and transport rejects a retrieved MIME from another media kind before returning bytes"),
  requirement("provider-output", "output.container.truncated", "decode", file.structuralMedia,
    "immutable template bundle loading rejects a truncated MP4 header/container"),
  requirement("provider-output", "output.metadata.invalid", "decode", file.download,
    "VerifiedDownloadAdapter media verification rejects MIME, signature, dimensions, and output-role mismatches"),
  requirement("provider-output", "output.task-ownership.mismatch", "materialize", file.download,
    "VerifiedDownloadAdapter policy and transport rejects provider output publication for another task before transport"),

  requirement("text", "text.choice.invalid", "decode", file.openAiText,
    "strict Chat Completions output maps zero choices to OUTPUT_INVALID"),
  requirement("text", "text.json.invalid", "decode", file.openAiText,
    "strict Chat Completions output rejects malformed JSON without parser diagnostics"),
  requirement("workflow", "workflow.output.invalid", "collect", file.comfyUi,
    "ComfyUI workflow adapter rejects unowned tasks, unbound output nodes, unsafe filenames, and excess outputs"),
  requirement("workflow", "workflow.cancel.exact-owned", "cancel", file.comfyUi,
    "ComfyUI workflow adapter deletes only the exact owned pending prompt"),
  requirement("image", "image.sync.success", "execute", file.dashscopeImage,
    "DashScope Image adapter routes wan2.6-t2i through its exact synchronous binding and maps one output"),
  requirement("image", "image.async.success", "execute", file.dashscopeImage,
    "DashScope Image adapter submits wan2.7-image-pro asynchronously, binds before polling, and completes durably"),
  requirement("video", "video.async.success", "execute", file.dashscopeVideo,
    "DashScope Video adapter submits, persists, polls, and materializes immutable wan2.7-t2v exactly once"),
  requirement("vision", "vision.decode.invalid", "decode", file.dashscopeVision,
    "DashScope Vision hostile output and registration maps missing choice to a redacted OUTPUT_INVALID"),
  requirement("speech", "speech.edge.frame-invalid", "decode", file.speechModel,
    "optional speech adapters rejects out-of-order Edge protocol events"),
  requirement("speech", "speech.edge.cancel", "cancel", file.speechIntegration,
    "Speech providers offline runtime integration closes an active Edge client exactly once when synthesis is cancelled"),
  requirement("speech", "speech.workflow.output-invalid", "collect", file.workflowSpeech,
    "WorkflowSpeechAdapter rejects collected non-audio artifact"),
  requirement("diagnostics", "diagnostics.redacted", "failure", file.openAiText,
    "strict Chat Completions output does not expose duplicate keys, prompt, body, URL, path, or parser text"),
  ...[
    "aihubmix", "aimlapi", "alibaba-qwen", "azure-openai",
    "cloudflare-workers-ai", "deepseek", "evolink", "google-gemini",
    "groq", "litellm-proxy", "minimax", "modelscope", "moonshot",
    "ollama", "oneapi", "openai", "pollinations", "volcengine-ark",
    "xai", "xiaomi-mimo",
  ].flatMap((providerId) => [
    "success", "bad-request", "auth", "permission", "rate-limit",
    "server", "malformed", "oversized", "timeout", "cancelled",
  ].map((matrixCase) => requirement(
    "text",
    `llm.${providerId}.${matrixCase}`,
    matrixCase,
    file.llmMatrix,
    `LLM provider matrix seals ${providerId} ${matrixCase}`,
  ))),
  ...[
    "azure-ai-speech", "chatterbox-local", "elevenlabs",
    "google-gemini-tts", "minimax-tts", "siliconflow-speech",
    "xiaomi-mimo-tts",
  ].flatMap((providerId) => [
    "success", "bad-request", "authentication", "permission", "rate-limit",
    "server", "malformed-response", "oversized-response", "invalid-audio",
    "timeout-before-acceptance", "cancellation-before-request",
    "cancellation-during-body", "cancellation-during-finalization",
  ].map((matrixCase) => requirement(
    "speech",
    `tts.${providerId}.${matrixCase}`,
    matrixCase,
    file.directTtsMatrix,
    `repository-owned direct TTS provider matrix runs ${providerId} / ${matrixCase} without external I/O`,
  ))),
]);

if (
  new Set(PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.map(({ id }) => id)).size !==
    PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.length ||
  new Set(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES).size !== PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.length ||
  PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.some(({ test_file: testFile }) =>
    !PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.includes(testFile))
) throw new Error("ProviderVerification Fixture matrix declaration is invalid");

function selectedTestFile(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 4_096) return null;
  const normalized = value.replaceAll("\\", "/");
  const matches = PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.filter((testFile) =>
    normalized === testFile || normalized.endsWith(`/${testFile}`)
  );
  return matches.length === 1 ? matches[0] : null;
}

function boundedAssertion(value) {
  return value !== null &&
    typeof value === "object" &&
    typeof value.fullName === "string" &&
    value.fullName.length >= 1 &&
    value.fullName.length <= 1_024 &&
    typeof value.status === "string" &&
    value.status.length <= 32;
}

function parseVitestJson(bytes) {
  const source = bytes.toString("utf8");
  if (!Buffer.from(source, "utf8").equals(bytes)) {
    throw new TypeError("ProviderVerification Fixture Vitest report is invalid");
  }
  try {
    return JSON.parse(source);
  } catch {
    throw new TypeError("ProviderVerification Fixture Vitest report is invalid");
  }
}

export function parseProviderVerificationFixtureVitestReport(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 2 || bytes.length > 128 * 1_024 * 1_024) {
    throw new TypeError("ProviderVerification Fixture Vitest report is invalid");
  }
  const report = parseVitestJson(bytes);
  if (
    report?.success !== true ||
    !Array.isArray(report.testResults) ||
    report.testResults.length !== PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.length
  ) throw new TypeError("ProviderVerification Fixture Vitest report is invalid");

  const assertions = [];
  const observedFiles = [];
  for (const result of report.testResults) {
    const testFile = selectedTestFile(result?.name);
    if (
      testFile === null ||
      result.status !== "passed" ||
      !Array.isArray(result.assertionResults) ||
      result.assertionResults.length < 1 ||
      result.assertionResults.length > 10_000 ||
      result.assertionResults.some((assertion) => !boundedAssertion(assertion))
    ) throw new TypeError("ProviderVerification Fixture Vitest report file is invalid");
    if (observedFiles.includes(testFile)) {
      throw new TypeError("ProviderVerification Fixture Vitest report file is duplicated");
    }
    observedFiles.push(testFile);
    for (const assertion of result.assertionResults) {
      assertions.push(Object.freeze({
        fullName: assertion.fullName,
        status: assertion.status,
        testFile,
      }));
    }
  }
  if (
    observedFiles.length !== PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.length ||
    PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.some((testFile) => !observedFiles.includes(testFile))
  ) throw new TypeError("ProviderVerification Fixture Vitest report file set is invalid");

  const tests = PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.map((required) => {
    const matches = assertions.filter(({ fullName, testFile }) =>
      testFile === required.test_file && fullName === required.test_name
    );
    if (matches.length < 1 || matches.some(({ status }) => status !== "passed")) {
      throw new TypeError(`ProviderVerification Fixture requirement ${required.id} is not satisfied`);
    }
    return Object.freeze({
      id: required.id,
      status: "passed",
      test_file: required.test_file,
      test_name: required.test_name,
    });
  });

  return Object.freeze({
    requirements: Object.freeze(PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.map(({ id }) => id)),
    test_files: PROVIDER_VERIFICATION_FIXTURE_TEST_FILES,
    tests: Object.freeze(tests),
  });
}

export function createProviderVerificationFixtureMatrixRecord(input) {
  return createLocalFixtureMatrixRecord({
    ...input,
    requirements: PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.map(({ id }) => id).sort(),
  });
}
