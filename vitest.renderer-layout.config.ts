import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/desktop/test/renderer-layout.electron.spec.ts"],
    passWithNoTests: false,
  },
});
