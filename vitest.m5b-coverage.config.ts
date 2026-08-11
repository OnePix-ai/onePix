import { defineConfig } from "vitest/config";

// @ts-expect-error The executable runner intentionally has no declaration file.
import { PROVIDER_CORE_TESTS } from "./scripts/run-provider-core-tests.runtime.mjs";
// @ts-expect-error The executable runner intentionally has no declaration file.
import { M5B_TESTS } from "./scripts/run-m5b-tests.runtime.mjs";

export const M5B_COVERAGE_INCLUDE = Object.freeze([
  "packages/provider-adapters/src/workflow/**/*.ts",
  "packages/provider-adapters/src/comfyui/**/*.ts",
  "packages/provider-adapters/src/runninghub/**/*.ts",
]);

export const M5B_COVERAGE_THRESHOLDS = Object.freeze({
  branches: 80,
  lines: 85,
});

export const M5B_COVERAGE_TESTS = Object.freeze([
  ...new Set([...PROVIDER_CORE_TESTS, ...M5B_TESTS]),
]);

export default defineConfig({
  server: { host: "127.0.0.1" },
  test: {
    coverage: {
      enabled: true,
      include: [...M5B_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage/m5b",
      thresholds: {
        "packages/provider-adapters/src/{workflow,comfyui,runninghub}/**/*.ts": M5B_COVERAGE_THRESHOLDS,
      },
    },
    include: [...M5B_COVERAGE_TESTS],
    passWithNoTests: false,
  },
});
