import { defineConfig } from "vitest/config";

// @ts-expect-error The executable runner intentionally has no declaration file.
import { STANDARD_PIPELINE_TESTS } from "./scripts/run-standard-pipeline-tests.mjs";

export default defineConfig({
  test: {
    coverage: {
      enabled: true,
      exclude: [
        "**/index.ts",
        "packages/pipelines/src/standard/services.ts",
      ],
      include: [
        "packages/application/src/capability.ts",
        "packages/application/src/standard/**/*.ts",
        "packages/application/src/batch/**/*.ts",
        "packages/model-ports/src/generation/**/*.ts",
        "packages/pipelines/src/runner.ts",
        "packages/pipelines/src/standard/**/*.ts",
        "packages/contracts/src/task-activity.ts",
        "apps/desktop/src/utility/media/frame-render-service.ts",
        "apps/desktop/src/utility/standard/**/*.ts",
        "apps/desktop/src/main/protocols/playback-protocol.ts",
        "apps/desktop/src/main/resource-import-service.ts",
        "apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx",
      ],
      provider: "v8",
      thresholds: {
        branches: 85,
        functions: 90,
        lines: 90,
        statements: 90,
      },
    },
    include: [
      ...STANDARD_PIPELINE_TESTS,
      "apps/desktop/test/standard-services-adversarial.test.ts",
    ],
    passWithNoTests: false,
  },
});
