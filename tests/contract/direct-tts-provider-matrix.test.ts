import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { listTtsProviderBindings } from "@onepix/provider-adapters";

// @ts-expect-error Executable runner authority intentionally has no declaration file.
import { PROVIDER_CORE_TESTS } from "../../scripts/run-provider-core-tests.runtime.mjs";
// @ts-expect-error Executable runner authority intentionally has no declaration file.
import { SPEECH_PROVIDERS_SPEECH_CONTRACT_TESTS } from "../../scripts/run-speech-providers-tests.runtime.mjs";
// @ts-expect-error Executable Fixture matrix policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS, PROVIDER_VERIFICATION_FIXTURE_TEST_FILES } from "../../scripts/quality/provider-verification/fixture-matrix.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const PROVIDER_IDS = [
  "aliyun-token-plan",
  "azure-ai-speech",
  "chatterbox-local",
  "dashscope",
  "edge-speech",
  "elevenlabs",
  "google-gemini-tts",
  "minimax-tts",
  "siliconflow-speech",
  "xiaomi-mimo-tts",
] as const;
const FIXTURE_PROVIDER_IDS = PROVIDER_IDS.filter((providerId) =>
  providerId !== "aliyun-token-plan" && providerId !== "dashscope" && providerId !== "edge-speech"
);
const CASE_IDS = [
  "success",
  "bad-request",
  "authentication",
  "permission",
  "rate-limit",
  "server",
  "malformed-response",
  "oversized-response",
  "invalid-audio",
  "timeout-before-acceptance",
  "cancellation-before-request",
  "cancellation-during-body",
  "cancellation-during-finalization",
] as const;
const DIRECT_TTS_TESTS = [
  "packages/provider-adapters/test/tts-binding-catalog.test.ts",
  "packages/provider-adapters/test/tts-request-codecs.test.ts",
  "packages/provider-adapters/test/tts-response-codecs.test.ts",
  "packages/provider-adapters/test/speech-http-transport.test.ts",
  "packages/provider-adapters/test/direct-tts-adapter.test.ts",
  "packages/provider-adapters/test/direct-tts-provider-matrix.test.ts",
  "tests/contract/direct-tts-provider-matrix.test.ts",
] as const;

describe("Direct TTS provider program matrix", () => {
  it("contains both Alibaba profiles, Edge, and the seven standalone direct providers exactly once", () => {
    const bindings = listTtsProviderBindings();
    expect(bindings.map(({ provider_id }) => provider_id)).toEqual(PROVIDER_IDS);
    expect(bindings.filter(({ kind }) => kind === "edge-existing")).toHaveLength(1);
    expect(bindings.filter(({ kind }) => kind === "direct-http")).toHaveLength(9);
    expect(bindings.find(binding => binding.provider_id === "dashscope")).toMatchObject({
      template_id: "dashscope-media", request_codec: "dashscope-tts", response_codec: "json-audio-url",
    });
  });

  it.each(FIXTURE_PROVIDER_IDS)("owns the complete offline fixture matrix for %s", async (providerId) => {
    const fixture = JSON.parse(await readFile(join(
      repositoryRoot,
      "tests",
      "fixtures",
      "providers",
      "tts",
      providerId,
      "manifest.json",
    ), "utf8")) as { readonly cases?: readonly string[]; readonly template_id?: string };
    expect(fixture.template_id).toBe(providerId);
    expect(fixture.cases).toEqual(CASE_IDS);
  });

  it("runs the same exact matrix in provider-core and Speech gates", () => {
    for (const file of DIRECT_TTS_TESTS) {
      expect(PROVIDER_CORE_TESTS).toContain(file);
      expect(SPEECH_PROVIDERS_SPEECH_CONTRACT_TESTS).toContain(file);
    }
    expect(SPEECH_PROVIDERS_SPEECH_CONTRACT_TESTS)
      .toContain("packages/provider-adapters/test/edge-speech-registration.test.ts");
  });

  it("adds every direct provider case to machine-complete verification", () => {
    expect(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES)
      .toContain("packages/provider-adapters/test/direct-tts-provider-matrix.test.ts");
    const ids = new Set(PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.map(
      ({ id }: { readonly id: string }) => id,
    ));
    for (const providerId of FIXTURE_PROVIDER_IDS) {
      for (const caseId of CASE_IDS) {
        expect(ids).toContain(`tts.${providerId}.${caseId}`);
      }
    }
  });
});
