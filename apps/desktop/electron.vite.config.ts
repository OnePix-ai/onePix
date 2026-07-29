import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";

function desktopPath(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

function rendererOutputLayout(): Plugin {
  return {
    enforce: "post",
    generateBundle(_options, bundle) {
      const renderWindow = bundle["render-window/index.html"];
      if (renderWindow === undefined || renderWindow.type !== "asset") {
        this.error("Missing isolated RenderWindow HTML output");
      }
      let renderWindowSource =
        typeof renderWindow.source === "string"
          ? renderWindow.source
          : Buffer.from(renderWindow.source).toString("utf8");
      for (const [generatedPath, hostPath] of [
        ["../render-window/host.js", "./host.js"],
        ["../render-window/host.css", "./host.css"],
      ] as const) {
        if (!renderWindowSource.includes(generatedPath)) {
          this.error(`Missing isolated RenderWindow asset ${generatedPath}`);
        }
        renderWindowSource = renderWindowSource.replaceAll(
          generatedPath,
          hostPath,
        );
      }
      renderWindow.source = renderWindowSource;

      const nested = bundle["renderer/index.html"];
      if (nested === undefined || nested.type !== "asset") {
        this.error("Missing trusted Renderer HTML output");
      }
      const source =
        typeof nested.source === "string"
          ? nested.source
          : Buffer.from(nested.source).toString("utf8");
      const promoted = {
        ...nested,
        fileName: "index.html",
        source: source.replaceAll("../assets/", "./assets/"),
      };
      delete bundle["renderer/index.html"];
      bundle["index.html"] = promoted;
    },
    name: "onepix-renderer-output-layout",
  };
}

export default defineConfig({
  main: {
    build: {
      externalizeDeps: {
        exclude: [
          "@onepix/application",
          "@onepix/contracts",
          "@onepix/domain",
          "@onepix/media",
          "@onepix/model-ports",
          "@onepix/persistence",
          "@onepix/pipelines",
          "@onepix/provider-adapters",
          "@onepix/resources",
          "json-dup-key-validator",
          "pngjs",
          "undici",
          "zod",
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
        exclude: [
          "@onepix/contracts",
          "@onepix/domain",
          "@onepix/media",
          "zod",
        ],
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
          "render-window": desktopPath("src/render-window/index.html"),
        },
        output: {
          assetFileNames(assetInfo) {
            return assetInfo.names.some(
              (name) =>
                name === "host.css" || name === "render-window.css",
            )
              ? "render-window/host.css"
              : "assets/[name]-[hash][extname]";
          },
          chunkFileNames: "assets/[name]-[hash].js",
          entryFileNames(chunkInfo) {
            return chunkInfo.facadeModuleId?.includes(
              "/src/render-window/",
            )
              ? "render-window/host.js"
              : "assets/[name]-[hash].js";
          },
        },
      },
    },
    plugins: [react(), rendererOutputLayout()],
    root: desktopPath("src"),
  },
});
