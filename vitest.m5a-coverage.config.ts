import { defineConfig } from "vitest/config";

// @ts-expect-error The executable runner intentionally has no declaration file.
import { M5A_TESTS } from "./scripts/run-m5a-tests.runtime.mjs";

export const M5A_COVERAGE_INCLUDE = Object.freeze([
  "packages/provider-adapters/src/**/*.ts",
  "packages/model-ports/src/provider/**/*.ts",
  "packages/model-ports/src/generation/text.ts",
  "packages/model-ports/src/generation/vision.ts",
  "packages/persistence/src/provider-snapshot-store.ts",
  "apps/desktop/src/main/provider-configuration-coordinator.ts",
  "apps/desktop/src/main/provider-credential-bridge-host.ts",
  "apps/desktop/src/main/provider-credential-service.ts",
  "apps/desktop/src/main/provider-settings-migration.ts",
  "apps/desktop/src/main/provider-settings-service.ts",
  "apps/desktop/src/main/provider-utility-client.ts",
  "apps/desktop/src/utility/provider/**/*.ts",
  "apps/desktop/src/utility/standard/services.ts",
]);

export const M5A_COVERAGE_EXCLUDE = Object.freeze([
  "**/index.ts",
]);

export const M5A_ADAPTER_THRESHOLDS = Object.freeze({
  branches: 80,
  functions: 85,
  lines: 85,
  statements: 85,
});

export const M5A_COVERAGE_TESTS = Object.freeze([
  ...M5A_TESTS,
  "packages/provider-adapters/test/**/*.test.ts",
]);

export default defineConfig({
  server: {
    host: "127.0.0.1",
  },
  test: {
    coverage: {
      enabled: true,
      exclude: [...M5A_COVERAGE_EXCLUDE],
      include: [...M5A_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json", "json-summary"],
      reportsDirectory: "coverage/m5a",
      thresholds: {
        "packages/provider-adapters/src/**/*.ts": M5A_ADAPTER_THRESHOLDS,
      },
    },
    include: [...M5A_COVERAGE_TESTS],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
