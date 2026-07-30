import { defineConfig } from "vitest/config";

export default defineConfig({
  server: {
    host: "127.0.0.1",
  },
  test: {
    include: ["apps/desktop/test/renderer-layout.electron.spec.ts"],
    passWithNoTests: false,
  },
});
