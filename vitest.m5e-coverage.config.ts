import { defineConfig } from "vitest/config";

export const M5E_COVERAGE_INCLUDE = Object.freeze([
  "packages/provider-adapters/src/**/*.ts",
]);

export const M5E_COVERAGE_EXCLUDE = Object.freeze([
  "**/index.ts",
]);

export const M5E_COVERAGE_THRESHOLDS = Object.freeze({
  branches: 80,
  lines: 85,
});

export const M5E_COVERAGE_TESTS = Object.freeze([
  "packages/provider-adapters/test/**/*.test.ts",
]);

export default defineConfig({
  server: { host: "127.0.0.1" },
  test: {
    coverage: {
      enabled: true,
      exclude: [...M5E_COVERAGE_EXCLUDE],
      include: [...M5E_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json", "json-summary"],
      reportsDirectory: "coverage/m5e",
      thresholds: M5E_COVERAGE_THRESHOLDS,
    },
    include: [...M5E_COVERAGE_TESTS],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
