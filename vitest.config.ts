import { defineConfig } from "vitest/config";

export function vitestWorkerCount(platform: NodeJS.Platform): number {
  if (platform === "win32") return 1;
  return platform === "darwin" ? 2 : 4;
}

export default defineConfig({
  server: {
    host: "127.0.0.1",
  },
  test: {
    setupFiles: ["./tests/support/configure-record-lease.ts"],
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
    testTimeout: 30_000,
  },
});
