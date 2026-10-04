import { defineConfig } from "vitest/config";

// @ts-expect-error The executable runner intentionally has no declaration file.
import { DIRECT_MEDIA_PROVIDERS_PROVIDER_CONTRACT_TESTS, DIRECT_MEDIA_PROVIDERS_TESTS } from "./scripts/run-direct-media-providers-tests.runtime.mjs";

export const DIRECT_MEDIA_PROVIDERS_COVERAGE_INCLUDE = Object.freeze([
  "packages/provider-adapters/src/direct-media/**/*.ts",
  "packages/provider-adapters/src/dashscope/**/*.ts",
  "packages/provider-adapters/src/openai-image/**/*.ts",
  "packages/provider-adapters/src/volcengine-ark/**/*.ts",
  "packages/provider-adapters/src/kling/**/*.ts",
  "packages/provider-adapters/src/node/kling-jwt.ts",
  "packages/provider-adapters/src/node/media-http-transport.ts",
  "packages/provider-adapters/src/node/untrusted-snapshot.ts",
  "packages/provider-adapters/src/node/utility-media-http-boundary.ts",
]);

export const DIRECT_MEDIA_PROVIDERS_COVERAGE_THRESHOLDS = Object.freeze({
  branches: 80,
  lines: 85,
});

export const DIRECT_MEDIA_PROVIDERS_COVERAGE_TESTS = Object.freeze([
  ...new Set([...DIRECT_MEDIA_PROVIDERS_PROVIDER_CONTRACT_TESTS, ...DIRECT_MEDIA_PROVIDERS_TESTS]),
]);

export default defineConfig({
  server: { host: "127.0.0.1" },
  test: {
    coverage: {
      enabled: true,
      include: [...DIRECT_MEDIA_PROVIDERS_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json", "json-summary"],
      reportsDirectory: "coverage/direct-media-providers",
      thresholds: DIRECT_MEDIA_PROVIDERS_COVERAGE_THRESHOLDS,
    },
    include: [...DIRECT_MEDIA_PROVIDERS_COVERAGE_TESTS],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
