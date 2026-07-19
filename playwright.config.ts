import { defineConfig } from "@playwright/test";

export default defineConfig({
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  outputDir: "test-results/playwright",
  reporter: [["list"]],
  testDir: "./tests",
  testMatch: [
    "e2e/**/*.electron.spec.ts",
    "visual/**/*.electron.spec.ts",
  ],
  timeout: 45_000,
  use: {
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "off",
  },
  workers: 1,
});
