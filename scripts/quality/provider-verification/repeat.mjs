import { canonicalJson, sha256 } from "../provider-core/evidence-schema.mjs";
import { WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES } from "../workflow-providers/evidence.mjs";
import { DIRECT_MEDIA_PROVIDERS_REPEAT_TEST_NAMES } from "../direct-media-providers/evidence.mjs";
import { SPEECH_PROVIDERS_REPEAT_TEST_NAMES } from "../speech-providers/evidence.mjs";

export const PROVIDER_VERIFICATION_REPEAT_TEST_NAMES = Object.freeze([
  ...WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES,
  ...DIRECT_MEDIA_PROVIDERS_REPEAT_TEST_NAMES,
  ...SPEECH_PROVIDERS_REPEAT_TEST_NAMES,
]);

export const PROVIDER_VERIFICATION_REPEAT_SCENARIOS = Object.freeze([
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

export const PROVIDER_VERIFICATION_REPEAT_TEST_FILES = Object.freeze([
  "packages/provider-adapters/test/comfyui-workflow.test.ts",
  "packages/provider-adapters/test/runninghub-workflow.test.ts",
  "packages/provider-adapters/test/direct-media-async-runtime.test.ts",
  "tests/integration/speech-providers-runtime.test.ts",
]);

const safeResult = Object.freeze(PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.map((name) =>
  Object.freeze({ name, status: "passed" })
));
export const PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256 = sha256(Buffer.from(
  `${canonicalJson(safeResult)}\n`,
));

export function parseProviderVerificationRepeatReport(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 2 || bytes.length > 64 * 1_024 * 1_024) {
    throw new TypeError("ProviderVerification repeat JSON result is invalid");
  }
  let report;
  try {
    const source = bytes.toString("utf8");
    if (!Buffer.from(source, "utf8").equals(bytes)) {
      throw new TypeError("ProviderVerification repeat JSON result is invalid");
    }
    report = JSON.parse(source);
  } catch {
    throw new TypeError("ProviderVerification repeat JSON result is invalid");
  }
  if (
    report?.success !== true ||
    !Array.isArray(report.testResults) ||
    report.testResults.length < 1 ||
    report.testResults.length > 64
  ) throw new TypeError("ProviderVerification repeat JSON result is invalid");

  const selected = new Set(PROVIDER_VERIFICATION_REPEAT_TEST_NAMES);
  const observed = [];
  for (const result of report.testResults) {
    if (
      !Array.isArray(result?.assertionResults) ||
      result.assertionResults.length > 10_000
    ) throw new TypeError("ProviderVerification repeat JSON result is invalid");
    for (const assertion of result.assertionResults) {
      if (selected.has(assertion?.fullName)) {
        observed.push({ name: assertion.fullName, status: assertion.status });
      }
    }
  }
  if (observed.length !== PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.length) {
    throw new TypeError("ProviderVerification repeat must pass all eleven exact scenarios once");
  }
  for (const expected of PROVIDER_VERIFICATION_REPEAT_TEST_NAMES) {
    const matches = observed.filter(({ name, status }) =>
      name === expected && status === "passed"
    );
    if (matches.length !== 1) {
      throw new TypeError("ProviderVerification repeat must pass all eleven exact scenarios once");
    }
  }
  return safeResult;
}
