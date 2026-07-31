import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      enabled: true,
      include: [
        "packages/resources/src/index.ts",
        "packages/resources/src/legacy-template-import/**/*.ts",
        "packages/resources/src/resource-policy/**/*.ts",
        "packages/resources/src/template-bundle/**/*.ts",
        "packages/media/src/contracts/**/*.ts",
        "packages/media/src/planning/**/*.ts",
        "packages/model-ports/src/**/*.ts",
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
      "packages/resources/test/content-policy.test.ts",
      "packages/resources/test/download-policy.test.ts",
      "packages/resources/test/legacy-template-import.test.ts",
      "packages/resources/test/template-bundle.test.ts",
      "packages/media/test/contracts.test.ts",
      "packages/media/test/planning.test.ts",
      "packages/model-ports/test/generation.test.ts",
      "packages/model-ports/test/index.test.ts",
      "packages/model-ports/test/provider-contracts.test.ts",
      "packages/model-ports/test/speech.test.ts",
    ],
    passWithNoTests: false,
  },
});
