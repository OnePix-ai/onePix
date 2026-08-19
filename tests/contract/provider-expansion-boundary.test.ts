import { describe, expect, it } from "vitest";

// @ts-expect-error JavaScript quality-gate module is exercised from TypeScript tests.
import { scanProviderExpansionBoundary } from "../../scripts/quality/repository/provider-expansion-boundary.mjs";

const interpreter = ["py", "thon"].join("");
const interpreterSourceExtension = [".", "p", "y"].join("");

function findingPairs(entries: readonly { readonly path: string; readonly text: string }[]) {
  return scanProviderExpansionBoundary(entries).map(
    ({ code, path }: { readonly code: string; readonly path: string }) => [code, path],
  );
}

describe("provider expansion repository boundary", () => {
  it("rejects repository escapes, interpreter and sidecar commands, and developer paths", () => {
    expect(findingPairs([
      {
        path: "src/import.ts",
        text: 'import runtime from "../../outside/runtime.js";',
      },
      {
        path: "scripts/bridge.mjs",
        text: 'import { spawn } from "node:child_process"; spawn("node", ["provider-sidecar.js"]);',
      },
      {
        path: "scripts/tool.mjs",
        text: `import { spawnSync } from "node:child_process"; spawnSync("${interpreter}3", ["tool${interpreterSourceExtension}"]);`,
      },
      {
        path: "src/runtime.ts",
        text: 'const executablePath = "/Users/developer/tools/provider-runtime";',
      },
      {
        path: `archive/app.asar.unpacked/runtime/worker${interpreterSourceExtension}`,
        text: "compiled fixture",
      },
    ])).toEqual([
      ["cross-repository-path", "src/import.ts"],
      ["sidecar-command", "scripts/bridge.mjs"],
      ["interpreter-command", "scripts/tool.mjs"],
      ["absolute-developer-path", "src/runtime.ts"],
      ["unsupported-runtime-file", `archive/app.asar.unpacked/runtime/worker${interpreterSourceExtension}`],
    ]);
  });

  it("rejects unsupported package entries and packaged source files", () => {
    expect(findingPairs([
      {
        path: "apps/desktop/package.json",
        text: JSON.stringify({ main: `runtime/bridge${interpreterSourceExtension}` }),
      },
      {
        path: "archive/app.asar/src/provider.ts",
        text: "export {};",
      },
      {
        path: "archive/app.asar.unpacked/bin/provider-service.exe",
        text: "binary inventory entry",
      },
    ])).toEqual([
      ["unsupported-package-entry", "apps/desktop/package.json"],
      ["unexpected-packaged-source", "archive/app.asar/src/provider.ts"],
      ["unexpected-packaged-executable", "archive/app.asar.unpacked/bin/provider-service.exe"],
    ]);
  });

  it("rejects repository escapes used as process and package-script runtime paths", () => {
    expect(findingPairs([
      {
        path: "scripts/worker.mjs",
        text: 'import { spawn } from "node:child_process"; spawn("node", ["..%2F..%2Foutside%2Fruntime.js"]);',
      },
      {
        path: "apps/desktop/package.json",
        text: JSON.stringify({ scripts: { start: "node ../../../outside/runtime.js" } }),
      },
      {
        path: "packages/provider/package.json",
        text: JSON.stringify({ scripts: { start: "node /Users/developer/tools/runtime.js" } }),
      },
    ])).toEqual([
      ["cross-repository-path", "scripts/worker.mjs"],
      ["cross-repository-path", "apps/desktop/package.json"],
      ["absolute-developer-path", "packages/provider/package.json"],
    ]);
  });

  it("rejects operational shell and workflow runtime escapes and sidecars", () => {
    expect(findingPairs([
      {
        path: "scripts/start.sh",
        text: "node ../../outside/runtime.js\n",
      },
      {
        path: "scripts/bridge.sh",
        text: "node provider-sidecar.js\n",
      },
      {
        path: "scripts/shell-bridge.sh",
        text: "sh provider-sidecar.sh\n",
      },
      {
        path: "scripts/wrapped-shell-bridge.sh",
        text: "env bash provider-sidecar.sh\n",
      },
      {
        path: "packages/bridge/package.json",
        text: JSON.stringify({
          scripts: { start: "pnpm exec bash provider-sidecar.sh" },
        }),
      },
      {
        path: ".github/workflows/provider.yml",
        text: [
          "name: provider boundary",
          "on: [push]",
          "jobs:",
          "  verify:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: node ../../outside/runtime.js",
        ].join("\n"),
      },
      {
        path: ".github/workflows/provider-sidecar.yml",
        text: [
          "name: provider boundary",
          "on: [push]",
          "jobs:",
          "  verify:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: zsh provider-sidecar.sh",
        ].join("\n"),
      },
    ])).toEqual([
      ["cross-repository-path", "scripts/start.sh"],
      ["sidecar-command", "scripts/bridge.sh"],
      ["sidecar-command", "scripts/shell-bridge.sh"],
      ["sidecar-command", "scripts/wrapped-shell-bridge.sh"],
      ["sidecar-command", "packages/bridge/package.json"],
      ["cross-repository-path", ".github/workflows/provider.yml"],
      ["sidecar-command", ".github/workflows/provider-sidecar.yml"],
    ]);
  });

  it("normalizes encoded and mixed-case repository-boundary attempts", () => {
    expect(findingPairs([
      {
        path: "SRC\\IMPORT.TS",
        text: 'const runtime = require("..%2F..%2FOutside%2FRuntime.js");',
      },
      {
        path: "SCRIPTS/COMMAND.MJS",
        text: `const { spawn } = require("node:child_process"); spawn("${interpreter.toUpperCase()}3", []);`,
      },
      {
        path: "src/path.ts",
        text: 'const executablePath = "file:///home/developer/bin/provider";',
      },
    ])).toEqual([
      ["cross-repository-path", "SRC/IMPORT.TS"],
      ["interpreter-command", "SCRIPTS/COMMAND.MJS"],
      ["absolute-developer-path", "src/path.ts"],
    ]);
  });

  it("allows repository-local parents, prose, URLs, user data, scripts, and reviewed media binaries", () => {
    const findings = scanProviderExpansionBoundary([
      { path: "src/feature.ts", text: 'import { value } from "../shared/value.js";' },
      {
        path: "docs/architecture.md",
        text: "A design note can discuss sidecar risks and ../../example paths without executing them.",
      },
      {
        path: "scripts/comment.sh",
        text: "# node provider-sidecar.js\nnode scripts/local-runtime.js\n",
      },
      {
        path: ".github/workflows/safe.yml",
        text: [
          "name: sidecar prose is inert",
          "on: [push]",
          "jobs:",
          "  verify:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: pnpm vitest run",
        ].join("\n"),
      },
      {
        path: "src/preferences.ts",
        text: 'const recentUserValue = "C:\\\\Users\\\\person\\\\Drafts\\\\video.json";',
      },
      {
        path: "src/client.ts",
        text: 'const endpoint = "https://api.example.invalid/v1/generate";',
      },
      {
        path: "scripts/package.mjs",
        text: 'const builderArguments = ["--config", "../../electron-builder.yml", "--dir"];',
      },
      {
        path: "package.json",
        text: JSON.stringify({
          main: "out/main/index.js",
          scripts: {
            check: "pnpm vitest run",
            note: "echo sidecar risks are reviewed",
            noteNode: 'node app.js --note "sidecar risks are reviewed"',
            noteShell: 'bash -c "echo sidecar risks are reviewed"',
          },
        }),
      },
      { path: "package/resources/ffmpeg/ffmpeg", text: "reviewed binary inventory entry" },
      { path: "package/resources/ffmpeg/ffprobe.exe", text: "reviewed binary inventory entry" },
      { path: "tests/unit/provider.test.ts", text: 'spawn("node", ["sidecar-example.js"]);' },
    ]);

    expect(findings).toEqual([]);
    expect(Object.isFrozen(findings)).toBe(true);
  });

  it("fails closed on malformed input instead of silently skipping it", () => {
    expect(() => scanProviderExpansionBoundary([
      { path: "src/%E0%A4%A.ts", text: "export {};" },
    ])).toThrow(/boundary entry path/iu);
    expect(() => scanProviderExpansionBoundary([
      { path: "src/runtime.ts", text: undefined },
    ])).toThrow(/boundary entry text/iu);
  });
});
