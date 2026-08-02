import { defineConfig } from "vitest/config";

// @ts-expect-error The executable runner intentionally has no declaration file.
import { M5C_PROVIDER_CONTRACT_TESTS, M5C_TESTS } from "./scripts/run-m5c-tests.runtime.mjs";

export const M5C_COVERAGE_INCLUDE = Object.freeze([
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

export const M5C_COVERAGE_THRESHOLDS = Object.freeze({
  branches: 80,
  lines: 85,
});

export const M5C_COVERAGE_TESTS = Object.freeze([
  ...new Set([...M5C_PROVIDER_CONTRACT_TESTS, ...M5C_TESTS]),
]);

export default defineConfig({
  server: { host: "127.0.0.1" },
  test: {
    coverage: {
      enabled: true,
      include: [...M5C_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json", "json-summary"],
      reportsDirectory: "coverage/m5c",
      thresholds: M5C_COVERAGE_THRESHOLDS,
    },
    include: [...M5C_COVERAGE_TESTS],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
