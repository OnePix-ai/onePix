import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

function desktopPath(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

export default defineConfig({
  main: {
    build: {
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
      outDir: desktopPath("out/preload"),
      rollupOptions: {
        input: {
          index: desktopPath("src/preload/index.ts"),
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
