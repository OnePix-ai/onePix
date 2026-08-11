import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/domain/test/**/*.test.ts", "packages/pipelines/test/**/*.test.ts"],
    coverage: {
      enabled: true,
      include: ["packages/domain/src/**/*.ts", "packages/pipelines/src/**/*.ts"],
      provider: "v8",
      thresholds: { branches: 85, functions: 90, lines: 90, statements: 90 },
    },
  },
});
