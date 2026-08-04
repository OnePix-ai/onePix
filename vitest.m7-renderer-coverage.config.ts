import { defineConfig } from "vitest/config";

export const M7_RENDERER_COVERAGE_INCLUDE = Object.freeze([
  "apps/desktop/src/renderer/src/**/*.ts",
  "apps/desktop/src/renderer/src/**/*.tsx",
]);

export const M7_RENDERER_COVERAGE_EXCLUDE = Object.freeze([
  "**/*.d.ts",
]);

export const M7_RENDERER_COVERAGE_THRESHOLDS = Object.freeze({
  branches: 60,
  lines: 70,
});

export const M7_RENDERER_COVERAGE_TESTS = Object.freeze([
  "apps/desktop/test/action-transfer-request.test.ts",
  "apps/desktop/test/asset-create-request.test.ts",
  "apps/desktop/test/batch-create-request.test.ts",
  "apps/desktop/test/digital-human-request.test.ts",
  "apps/desktop/test/history-controller.test.ts",
  "apps/desktop/test/history-workbench.test.tsx",
  "apps/desktop/test/image-to-video-request.test.ts",
  "apps/desktop/test/locale-provider.test.tsx",
  "apps/desktop/test/localization.test.ts",
  "apps/desktop/test/provider-settings.test.tsx",
  "apps/desktop/test/renderer-app.test.tsx",
  "apps/desktop/test/renderer-localization.test.tsx",
  "apps/desktop/test/template-entry.test.tsx",
]);

export default defineConfig({
  server: { host: "127.0.0.1" },
  test: {
    coverage: {
      enabled: true,
      exclude: [...M7_RENDERER_COVERAGE_EXCLUDE],
      include: [...M7_RENDERER_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json", "json-summary"],
      reportsDirectory: "coverage/m7-renderer",
      thresholds: M7_RENDERER_COVERAGE_THRESHOLDS,
    },
    include: [...M7_RENDERER_COVERAGE_TESTS],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
