import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scanActionTransferPipelineProductionSources } from "./run-action-transfer-pipeline-production-scan.mjs";

export async function scanHistoryStorageProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanActionTransferPipelineProductionSources;
  await scanBaseline(root);
  const readText = options.readText ?? ((path) => readFile(path, "utf8"));

  const [mainSource, preloadSource, exportSource, workspace] = await Promise.all([
    readText(join(root, "apps", "desktop", "src", "main", "index.ts")),
    readText(join(root, "apps", "desktop", "src", "preload", "api.ts")),
    readText(
      join(root, "packages", "node-engine", "src", "internal", "utility", "history", "export-service.ts"),
    ),
    readText(join(root, "pnpm-workspace.yaml")),
  ]);

  assertHistoryFixtureGuard(mainSource);
  assertRendererBoundary(preloadSource);
  assertExportAllowlist(exportSource);
  assertWorkspaceAllowBuilds(workspace);

  if (/reference\/python|python(?:3)?\s+-m|spawn\([^\n]*python/iu.test(
    `${mainSource}\n${preloadSource}\n${exportSource}`,
  )) {
    throw new Error("History Storage Python or reference runtime reached production history sources");
  }

  const readFixtureSetting = options.readFixtureSetting ??
    await loadFixtureSetting(root);
  for (const value of [undefined, "", "1"]) {
    if (readFixtureSetting("packaged", value) !== false) {
      throw new Error("History Storage packaged history fixtures must remain disabled");
    }
  }
  if (
    readFixtureSetting("development", undefined) !== false ||
    readFixtureSetting("development", "") !== false ||
    readFixtureSetting("development", "1") !== true
  ) {
    throw new Error("History Storage development history fixture contract is invalid");
  }
  return "pass";
}

function assertHistoryFixtureGuard(source) {
  if (
    !/const\s+historyFixtureCapabilities\s*=\s*e2eMode\s*&&\s*readUtilityFixtureCapabilitySetting\([\s\S]*?app\.isPackaged\s*\?\s*["']packaged["']\s*:\s*["']development["'][\s\S]*?ONEPIX_HISTORY_STORAGE_FIXTURES/u
      .test(source) ||
    !/const\s+historyExportRoot\s*=\s*historyFixtureCapabilities\s*\?/u
      .test(source)
  ) {
    throw new Error("History Storage history fixture path guard is missing");
  }
  if (
    !/if\s*\(historyFixtureCapabilities\)\s*\{[\s\S]*?historyDeleteConfirmations\s*\+=\s*1;[\s\S]*?return\s+true;/u
      .test(source)
  ) {
    throw new Error("History Storage fixture approval guard is missing");
  }
}

function assertRendererBoundary(source) {
  if (
    /source_path|destination_path|showOpenDialog|showSaveDialog|showMessageBox|node:fs|node:path/iu
      .test(source)
  ) {
    throw new Error("History Storage raw path, dialog, or filesystem authority reached Preload");
  }
  if (!/history:\s*\{[\s\S]*?exportTask\([\s\S]*?saveVideo\(/u.test(source) ||
    !/history:\s*Object\.freeze\(\{[\s\S]*?exportTask:[\s\S]*?saveVideo:/u.test(source)) {
    throw new Error("History Storage strict Renderer history API is missing");
  }
  if (/\bimportLegacy\b|\bhistoryImportLegacy\b/u.test(source)) {
    throw new Error("History Storage legacy import authority reached Preload");
  }
}

function assertExportAllowlist(source) {
  if (
    !/addBuffer\(["']artifacts\.json["']/u.test(source) ||
    !/addBuffer\(["']run\.json["']/u.test(source) ||
    !/addBuffer\(["']onepix-export\.json["']/u.test(source)
  ) {
    throw new Error("History Storage export allowlist is incomplete");
  }
  if (
    /addBuffer\([^\n]*(?:events|checkpoint|provider|credential)/iu.test(source) ||
    /addVerifiedSource\([^)]*(?:events|checkpoint|provider|credential)/iu.test(source)
  ) {
    throw new Error("History Storage export includes runtime-only or sensitive state");
  }
}

function assertWorkspaceAllowBuilds(source) {
  const allowBuilds = source.match(/allowBuilds:\n((?: {2}[^\n]+\n?)+)/u)?.[1];
  if (allowBuilds === undefined) {
    throw new Error("History Storage workspace allowBuilds is missing");
  }
  const entries = [...allowBuilds.matchAll(/^ {2}([^:]+):\s*true\s*$/gmu)]
    .map((match) => match[1])
    .sort();
  if (entries.join("\n") !== ["electron", "electron-winstaller", "esbuild"].sort().join("\n")) {
    throw new Error("History Storage workspace allowBuilds changed");
  }
}

async function loadFixtureSetting(repositoryRoot) {
  const moduleUrl = pathToFileURL(join(
    repositoryRoot,
    "packages",
    "node-engine",
    "src",
    "internal",
    "utility-execution-mode.ts",
  ));
  moduleUrl.searchParams.set("history-storage-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (typeof module.readUtilityFixtureCapabilitySetting !== "function") {
    throw new Error("History Storage fixture capability reader is unavailable");
  }
  return module.readUtilityFixtureCapabilitySetting;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanHistoryStorageProductionSources(resolve(import.meta.dirname, ".."));
    console.log("HISTORY_STORAGE_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
