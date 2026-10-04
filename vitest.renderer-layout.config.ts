import { createRequire } from "node:module";

import { defineConfig } from "vitest/config";

const desktopRequire = createRequire(new URL("./apps/desktop/package.json", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^react$/u, replacement: desktopRequire.resolve("react") },
      {
        find: /^react\/jsx-dev-runtime$/u,
        replacement: desktopRequire.resolve("react/jsx-dev-runtime"),
      },
      {
        find: /^react\/jsx-runtime$/u,
        replacement: desktopRequire.resolve("react/jsx-runtime"),
      },
      { find: /^react-dom$/u, replacement: desktopRequire.resolve("react-dom") },
      {
        find: /^react-dom\/client$/u,
        replacement: desktopRequire.resolve("react-dom/client"),
      },
      {
        find: /^react-dom\/test-utils$/u,
        replacement: desktopRequire.resolve("react-dom/test-utils"),
      },
    ],
  },
  server: {
    host: "127.0.0.1",
  },
  test: {
    include: [
      "apps/desktop/test/renderer-layout.electron.spec.ts",
      "tests/renderer-layout/agent-planning-layout.test.tsx",
    ],
    passWithNoTests: false,
  },
});
