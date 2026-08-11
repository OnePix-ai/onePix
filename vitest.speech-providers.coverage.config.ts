import { defineConfig } from "vitest/config";

// @ts-expect-error The executable runner intentionally has no declaration file.
import { SPEECH_PROVIDERS_SPEECH_CONTRACT_TESTS, SPEECH_PROVIDERS_TESTS } from "./scripts/run-speech-providers-tests.runtime.mjs";

export const SPEECH_PROVIDERS_COVERAGE_INCLUDE = Object.freeze([
  "apps/desktop/src/main/provider-settings-catalog.ts",
  "apps/desktop/src/main/provider-settings-service.ts",
  "apps/desktop/src/utility/provider/host.ts",
  "apps/desktop/src/utility/speech/**/*.ts",
  "apps/desktop/src/utility/standard/services.ts",
  "packages/media/src/node/probe-adapter.ts",
  "packages/media/src/node/speech-audio-processor.ts",
  "packages/provider-adapters/src/comfyui/registration.ts",
  "packages/provider-adapters/src/speech/**/*.ts",
]);

export const SPEECH_PROVIDERS_COVERAGE_THRESHOLDS = Object.freeze({
  branches: 80,
  functions: 85,
  lines: 85,
  statements: 85,
});

export const SPEECH_PROVIDERS_COVERAGE_TESTS = Object.freeze([
  ...new Set([...SPEECH_PROVIDERS_SPEECH_CONTRACT_TESTS, ...SPEECH_PROVIDERS_TESTS]),
]);

export default defineConfig({
  server: { host: "127.0.0.1" },
  test: {
    coverage: {
      enabled: true,
      include: [...SPEECH_PROVIDERS_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json", "json-summary"],
      reportsDirectory: "coverage/speech-providers",
      thresholds: SPEECH_PROVIDERS_COVERAGE_THRESHOLDS,
    },
    include: [...SPEECH_PROVIDERS_COVERAGE_TESTS],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
