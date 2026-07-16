import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

function desktopPath(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

export default defineConfig({
  main: {
    build: {
      externalizeDeps: {
        exclude: [
          "@onepix/application",
          "@onepix/contracts",
          "@onepix/domain",
          "@onepix/persistence",
          "@onepix/pipelines",
        ],
      },
      outDir: desktopPath("out/main"),
      rollupOptions: {
        input: {
          index: desktopPath("src/main/index.ts"),
          utility: desktopPath("src/utility/index.ts"),
        },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: {
        exclude: ["@onepix/contracts", "@onepix/domain"],
      },
      outDir: desktopPath("out/preload"),
      rollupOptions: {
        input: {
          index: desktopPath("src/preload/index.ts"),
        },
        output: {
          entryFileNames: "[name].mjs",
          format: "cjs",
        },
      },
    },
  },
  renderer: {
    build: {
      outDir: desktopPath("out/renderer"),
      rollupOptions: {
        input: {
          index: desktopPath("src/renderer/index.html"),
        },
      },
    },
    plugins: [react()],
    root: desktopPath("src/renderer"),
  },
});
