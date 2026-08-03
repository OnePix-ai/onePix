import { defineConfig } from "vitest/config";

export function vitestWorkerCount(platform: NodeJS.Platform): number {
  return platform === "win32" ? 1 : 4;
}

export default defineConfig({
  server: {
    host: "127.0.0.1",
  },
  test: {
    coverage: {
      enabled: false,
    },
    exclude: ["tests/e2e/**", "tests/support/**", "tests/visual/**"],
    include: [
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.tsx",
      "tests/**/*.test.ts",
      "tests/**/*.spec.ts",
    ],
    maxWorkers: vitestWorkerCount(process.platform),
    passWithNoTests: false,
  },
});
