import { voiceRuntimeAssets } from "./src/build/voice-runtime.js";
import { sealedNative } from "./src/build/compiled-runner.js";
import {documentRuntimeAssets} from "./src/build/document-runtime.js";
import {agentCliRuntimeAssets,cliBuildInfo} from "./src/build/agent-cli-runtime.js";
import { hostAttributionEntry, hostPackageMetadata, hostRecurrenceEntry, packagedRunnerSource } from "../../packages/dsh-integration/packaging.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";

function desktopPath(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

const repositoryRoot = resolve(desktopPath("../../"));
const attributionEntry = hostAttributionEntry(repositoryRoot).replaceAll("\\", "/");
const typeOnlyMainBuildInputs = Object.freeze([
  "packages/provider-adapters/src/tts/http.ts",
]);
const updateSignaturePolicy = process.env.RELEASE_PROTECTED === "1"
  ? "protected"
  : "unsigned";

function filesystemModuleId(moduleId: string): string | undefined {
  if (moduleId.startsWith("\0") || moduleId.startsWith("node:")) return undefined;
  const withoutQuery = moduleId.split(/[?#]/u, 1)[0]!;
  if (withoutQuery.startsWith("file:")) {
    try {
      return fileURLToPath(withoutQuery);
    } catch {
      return undefined;
    }
  }
  return isAbsolute(withoutQuery) ? withoutQuery : undefined;
}

function mainBuildInputs(): Plugin {
  return {
    generateBundle() {
      const records: Array<{ path: string; source: Buffer }> = [];
      for (const moduleId of this.getModuleIds()) {
        const filesystemId = filesystemModuleId(moduleId);
        if (filesystemId === undefined) continue;
        const absolutePath = resolve(filesystemId);
        const candidatePath = relative(repositoryRoot, absolutePath);
        if (
          candidatePath === "" ||
          candidatePath === ".." ||
          candidatePath.startsWith(`..${sep}`)
        ) {
          this.error(`PROVIDER_CORE Main build input is outside the candidate root: ${moduleId}`);
        }
        if (candidatePath.split(sep).includes("node_modules")) continue;
        records.push({
          path: candidatePath.split(sep).join("/"),
          source: readFileSync(absolutePath),
        });
      }
      const seen = new Set<string>();
      for (const record of records) {
        if (seen.has(record.path)) this.error(`PROVIDER_CORE Main build input is duplicated: ${record.path}`);
        seen.add(record.path);
      }
      for (const path of typeOnlyMainBuildInputs) {
        if (seen.has(path)) continue;
        records.push({
          path,
          source: readFileSync(resolve(repositoryRoot, path)),
        });
        seen.add(path);
      }
      const manifest = {
        inputs: records
          .sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)))
          .map(({ path, source }) => ({
            path,
            sha256: createHash("sha256").update(source).digest("hex"),
          })),
        schemaVersion: 1,
      };
      this.emitFile({
        fileName: "provider-core-build-inputs.json",
        source: JSON.stringify(manifest),
        type: "asset",
      });
    },
    name: "onepix-provider-core-build-inputs",
  };
}

function mainEsmShimCode(code: string, format: string): {code:string;map:null}|null {
  if (format !== "es") return null;
  // electron-vite scans the entire chunk with a regex to place this shim. A
  // string containing "import ... from" can make it insert inside a literal.
  // Put the exact Node 24 shim before executable code, where require is ready.
  const shim = `
// -- CommonJS Shims --
import __cjs_mod__ from 'node:module';
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
const require = __cjs_mod__.createRequire(import.meta.url);
`;
  if (code.includes(shim)) throw new Error("Main ESM shim is already present");
  return { code: `${shim}${code}`, map: null };
}
function mainEsmShim(): Plugin {
  return {
    name: "onepix-main-esm-shim",
    renderChunk(code, _chunk, output) { return mainEsmShimCode(code, output.format); },
  };
}

function rendererOutputLayout(): Plugin {
  return {
    enforce: "post",
    generateBundle(_options, bundle) {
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

const cliBuild=cliBuildInfo(repositoryRoot);
export default defineConfig({
  main: {
    define: {
      __ONEPIX_CLI_BUILD_INFO__: JSON.stringify(cliBuild),
      __ONEPIX_CLI_BUILD_VERSION__: JSON.stringify(JSON.parse(readFileSync(desktopPath("package.json"), "utf8")).version),
      __ONEPIX_UPDATE_SIGNATURE_POLICY__: JSON.stringify(updateSignaturePolicy),
      "process.env.WS_NO_BUFFER_UTIL": JSON.stringify("1"),
      "process.env.WS_NO_UTF_8_VALIDATE": JSON.stringify("1"),
    },
    resolve: {
      alias: [
        sealedNative,
        { find: /^rrule$/u, replacement: hostRecurrenceEntry(repositoryRoot) },
        {
          find: /^bufferutil$/u,
          replacement: desktopPath("src/build/ws-optional-peer-shim.ts"),
        },
        {
          find: /^utf-8-validate$/u,
          replacement: desktopPath("src/build/ws-optional-peer-shim.ts"),
        },
      ],
    },
    build: {
      externalizeDeps: {
        exclude: [
          "@onepix/agent-contracts",
          "@onepix/agent-execution",
          "@onepix/agent-planning",
          "@onepix/agent-runtime",
          "@onepix/application",
          "@onepix/contracts",
          "@onepix/domain",
          "@onepix/dsh-integration",
          "@onepix/library-management",
          "@onepix/media",
          "@onepix/model-ports",
          "@onepix/node-engine",
          "@onepix/provider-adapters",
          "@onepix/persistence",
          "@onepix/pipelines",
          "@onepix/resources",
          "@onepix/research",
          "@onepix/retrieval",
          "@onepix/skills",
          "@onepix/tools",
          "electron-updater",
          "json-dup-key-validator",
          "parse5",
          "pngjs",
          "undici",
          "ws",
          "yazl",
          "zod",
        ],
      },
      outDir: desktopPath("out/main"),
      rollupOptions: {
        output: {
          // Keep each runtime below the package scanner's byte and AST limits.
          // Group the core and its transitive dependencies together so CommonJS
          // helpers don't create a cycle with a separate vendor chunk.
          manualChunks: {
            "production-core": [
              "@onepix/application", "@onepix/contracts", "@onepix/agent-execution",
              "@onepix/provider-adapters", "@onepix/media", "@onepix/pipelines",
            ],
            // Keep the attribution reader near its manifest without relocating
            // the search bridge's lazy media imports into a nested directory.
            "model-adapter": [attributionEntry],
          },
          chunkFileNames(chunk) {
            return chunk.moduleIds.some(id => id.replaceAll("\\", "/") === attributionEntry)
              ? "chunks/harness/lib/host.js" : "chunks/[name]-[hash].js";
          },
        },
        input: {
          index: desktopPath("src/main/index.ts"),
          utility: desktopPath("src/utility/index.ts"),
        },
        plugins: [
          {
            name: "onepix-compiled-runner",
            transform(source, id) { return packagedRunnerSource(id, source); },
          },
          {
            name: "onepix-harness-attribution",
            generateBundle(_, output) {
              if (!output["chunks/harness/lib/host.js"]) this.error("Missing bundled harness attribution");
              this.emitFile({ type: "asset", fileName: "chunks/harness/package.json", source: hostPackageMetadata(repositoryRoot) });
            },
          },
          mainBuildInputs(),
          mainEsmShim(),
          voiceRuntimeAssets(repositoryRoot, desktopPath("out/voice-runtime")),
          documentRuntimeAssets(repositoryRoot, desktopPath("out/document-runtime")),
          agentCliRuntimeAssets(repositoryRoot, desktopPath("out/agent-cli-runtime"), cliBuild),
        ],
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: {
        exclude: [
          "@onepix/agent-contracts",
          "@onepix/application",
          "@onepix/contracts",
          "@onepix/domain",
          "@onepix/library-management",
          "@onepix/media",
          "@onepix/model-ports",
          "@onepix/skills",
          "@onepix/tools",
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
        },
        output: {
          // Keep the synchronous DSH registration window in one chunk. Move only
          // shared dependencies out so each asset fits the package scanner.
          manualChunks: {
            "ui-runtime": ["react", "react/jsx-runtime", "react-dom", "react-dom/client", "zod"],
            "workspace-ui": ["@onepix/dsh-integration/client"],
          },
          assetFileNames: "assets/[name]-[hash][extname]",
          chunkFileNames: "assets/[name]-[hash].js",
          entryFileNames: "assets/[name]-[hash].js",
        },
      },
    },
    plugins: [react(), rendererOutputLayout()],
    root: desktopPath("src"),
  },
});
