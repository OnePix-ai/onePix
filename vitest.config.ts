import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      enabled: false,
    },
    exclude: ["tests/e2e/**", "tests/support/**", "tests/visual/**"],
    include: [
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.tsx",
      "tests/**/*.ts",
    ],
    maxWorkers: 4,
    passWithNoTests: false,
  },
});
