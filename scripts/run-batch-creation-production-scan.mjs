import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scanHistoryWorkbenchProductionSources } from "./run-history-workbench-production-scan.mjs";

const BATCH_METHODS = Object.freeze(["cancel", "start", "subscribe"]);

export async function scanBatchCreationProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanHistoryWorkbenchProductionSources;
  const readText = options.readText ?? ((path) => readFile(path, "utf8"));
  await scanBaseline(root);

  const rendererBatchPaths = [
    "BatchActivity.tsx",
    "BatchCreateForm.tsx",
    "batch-create-request.ts",
  ].map((name) => join(
    root,
    "apps",
    "desktop",
    "src",
    "renderer",
    "src",
    "features",
    "tasks",
    name,
  ));
  const [
    contractsBatch,
    preloadSource,
    utilityIndex,
    utilityExecutionMode,
    workspace,
    rendererBatchSources,
    desktopProductionSources,
    packageProductionSources,
  ] = await Promise.all([
    readText(join(root, "packages", "contracts", "src", "batch.ts")),
    readText(join(root, "apps", "desktop", "src", "preload", "api.ts")),
    readText(join(root, "packages", "node-engine", "src", "internal", "utility", "assembly.ts")),
    readText(join(root, "packages", "node-engine", "src", "internal", "utility-execution-mode.ts")),
    readText(join(root, "pnpm-workspace.yaml")),
    Promise.all(rendererBatchPaths.map(async (path) => ({
      path,
      source: await readText(path),
    }))),
    readSources(join(root, "apps", "desktop", "src"), readText),
    readPackageSources(join(root, "packages"), readText),
  ]);

  assertRendererBatchOwnership(rendererBatchSources, root);
  const nodeEngineRoot = join(root, "packages", "node-engine", "src");
  assertProductionBatchOwnership([
    ...desktopProductionSources,
    ...packageProductionSources.filter(({ path }) =>
      !relative(nodeEngineRoot, path).startsWith("..")
    ),
  ], root);
  assertBatchApi(preloadSource);
  assertFixtureGuard(utilityIndex, utilityExecutionMode);
  assertActivityProjection(contractsBatch);
  assertNoPythonRuntime([
    ...rendererBatchSources,
    ...desktopProductionSources,
    ...packageProductionSources,
  ], root);
  assertWorkspaceAllowBuilds(workspace);

  const readFixtureSetting = options.readFixtureSetting ??
    await loadFixtureSetting(root);
  if (
    readFixtureSetting("packaged", "1", true, "invalid", "invalid") !==
      undefined ||
    readFixtureSetting("development", undefined, true, "invalid", "invalid") !==
      undefined ||
    readFixtureSetting("development", "1", false, "invalid", "invalid") !==
      undefined
  ) {
    throw new Error("Batch Creation packaged or inactive Batch fixture guard is invalid");
  }
  const active = readFixtureSetting("development", "1", true, "1", "1");
  if (
    active?.failureIndex !== 1 ||
    active.slowSecondBatch !== true ||
    !Object.isFrozen(active)
  ) {
    throw new Error("Batch Creation active Batch fixture guard is invalid");
  }
  return "pass";
}

function assertRendererBatchOwnership(files, repositoryRoot) {
  for (const file of files) {
    if (
      /api\.task\.(?:cancel|prepare|resume|start|subscribe)|createBatchUseCase|child_task_ids/iu
        .test(file.source)
    ) {
      throw new Error(
        `Batch Creation Renderer Batch orchestration escaped the Batch API: ${relative(repositoryRoot, file.path)}`,
      );
    }
  }
  const form = files.find(({ path }) => path.endsWith("BatchCreateForm.tsx"));
  if (
    form === undefined ||
    (form.source.match(/api\.batch\.start\(/gu) ?? []).length !== 1
  ) {
    throw new Error("Batch Creation Renderer Batch start boundary is invalid");
  }
}

function assertProductionBatchOwnership(files, repositoryRoot) {
  const allowed = join(
    repositoryRoot,
    "packages",
    "node-engine",
    "src",
    "internal",
    "utility",
    "batch",
    "service.ts",
  );
  const owner = files.find(({ path }) => path === allowed);
  if (owner === undefined || !/\bcreateBatchUseCase\s*\(/u.test(owner.source)) {
    throw new Error("Batch Creation canonical Node engine Batch owner is missing");
  }
  for (const file of files) {
    if (file.path !== allowed && /\bcreateBatchUseCase\b/u.test(file.source)) {
      throw new Error(
        `Batch Creation non-Utility production Batch ownership detected: ${relative(repositoryRoot, file.path)}`,
      );
    }
  }
}

function assertBatchApi(source) {
  const interfaceBlock = source.match(
    /\n  batch:\s*\{([\s\S]*?)\n  \};\n  health:/u,
  )?.[1];
  const implementationBlock = source.match(
    /\n    batch:\s*Object\.freeze\(\{([\s\S]*?)\n    \}\),\n    health:/u,
  )?.[1];
  if (interfaceBlock === undefined || implementationBlock === undefined) {
    throw new Error("Batch Creation strict Batch Preload surface is missing");
  }
  const interfaceMethods = [
    ...interfaceBlock.matchAll(/^    ([a-zA-Z][a-zA-Z0-9]*)\(/gmu),
  ].map((match) => match[1]).sort();
  const implementationMethods = [
    ...implementationBlock.matchAll(/^      ([a-zA-Z][a-zA-Z0-9]*):/gmu),
  ].map((match) => match[1]).sort();
  const expected = [...BATCH_METHODS].sort();
  if (
    interfaceMethods.join("\n") !== expected.join("\n") ||
    implementationMethods.join("\n") !== expected.join("\n")
  ) {
    throw new Error("Batch Creation Preload must expose exactly three Batch methods");
  }
}

function assertFixtureGuard(indexSource, modeSource) {
  if (
    !/readUtilityBatchFixtureSetting\(\s*executionMode,\s*process\.env\.ONEPIX_E2E_TEST_MODE,\s*fixtureCapabilities,\s*process\.env\.ONEPIX_BATCH_CREATION_FIXTURE_FAILURE_INDEX,\s*process\.env\.ONEPIX_BATCH_CREATION_FIXTURE_SLOW_SECOND,?\s*\)/u
      .test(indexSource) ||
    !/batchFixtureSetting\s*===\s*undefined\s*\?\s*undefined\s*:\s*createUtilityBatchFixturePolicy/u
      .test(indexSource) ||
    !/mode\s*===\s*["']packaged["'][\s\S]*?return\s+undefined/u.test(modeSource)
  ) {
    throw new Error("Batch Creation packaged Batch fixture guard is missing");
  }
}

function assertActivityProjection(source) {
  const activityBlock = source.match(
    /const indexedBatchItem[\s\S]*?export type DesktopBatchCreateInputV2/u,
  )?.[0];
  if (activityBlock === undefined) {
    throw new Error("Batch Creation Batch activity contract is missing");
  }
  if (/^ {2}(?:credential|journal|output|path|payload|provider)[a-zA-Z0-9_]*\s*:/gmu
    .test(activityBlock)) {
    throw new Error("Batch Creation Batch activity exposes path, output, or provider fields");
  }
}

function assertNoPythonRuntime(files, repositoryRoot) {
  for (const file of files) {
    if (
      /reference\/python|python(?:3)?\s+-m|spawn\([^\n]*["']python|execFile\([^\n]*["']python/iu
        .test(file.source)
    ) {
      throw new Error(
        `Batch Creation Python runtime reached production Batch sources: ${relative(repositoryRoot, file.path)}`,
      );
    }
  }
}

function assertWorkspaceAllowBuilds(source) {
  const allowBuilds = source.match(/allowBuilds:\n((?: {2}[^\n]+\n?)+)/u)?.[1];
  if (allowBuilds === undefined) {
    throw new Error("Batch Creation workspace allowBuilds is missing");
  }
  const entries = [...allowBuilds.matchAll(/^ {2}([^:]+):\s*true\s*$/gmu)]
    .map((match) => match[1])
    .sort();
  const expected = ["electron", "electron-winstaller", "esbuild"].sort();
  if (entries.join("\n") !== expected.join("\n")) {
    throw new Error("Batch Creation workspace allowBuilds changed");
  }
}

async function readPackageSources(packagesRoot, readText) {
  const packages = await readdir(packagesRoot, { withFileTypes: true });
  const sources = [];
  for (const entry of packages) {
    if (!entry.isDirectory()) continue;
    const root = join(packagesRoot, entry.name, "src");
    try {
      sources.push(...await readSources(root, readText));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return sources;
}

async function readSources(root, readText) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await readSources(path, readText));
    } else if ([".cjs", ".js", ".mjs", ".ts", ".tsx"].includes(extname(entry.name))) {
      files.push({ path, source: await readText(path) });
    }
  }
  return files;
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
  moduleUrl.searchParams.set("batch-creation-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (typeof module.readUtilityBatchFixtureSetting !== "function") {
    throw new Error("Batch Creation Batch fixture setting reader is unavailable");
  }
  return module.readUtilityBatchFixtureSetting;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanBatchCreationProductionSources(resolve(import.meta.dirname, ".."));
    console.log("BATCH_CREATION_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
