import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { scanHistoryStorageProductionSources } from "./run-history-storage-production-scan.mjs";

const HISTORY_METHODS = Object.freeze([
  "deleteTask",
  "exportTask",
  "get",
  "list",
  "resourceUsage",
  "saveVideo",
]);

export async function scanHistoryWorkbenchProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanHistoryStorageProductionSources;
  await scanBaseline(root);
  const readText = options.readText ?? ((path) => readFile(path, "utf8"));

  const rendererRoot = join(
    root,
    "apps",
    "desktop",
    "src",
    "renderer",
    "src",
    "features",
    "history",
  );
  const utilityHistoryRoot = join(
    root,
    "apps",
    "desktop",
    "src",
    "utility",
    "history",
  );
  const [rendererFiles, utilityFiles, mainSource, preloadSource, workspace] =
    await Promise.all([
      readSources(rendererRoot, readText),
      Promise.all([
        readSources(utilityHistoryRoot, readText),
        readSources(join(root, "packages", "node-engine", "src", "internal", "utility", "history"), readText),
      ]).then((groups) => groups.flat()),
      readText(join(root, "apps", "desktop", "src", "main", "index.ts")),
      readText(join(root, "apps", "desktop", "src", "preload", "api.ts")),
      readText(join(root, "pnpm-workspace.yaml")),
    ]);

  assertRendererSources(rendererFiles, root);
  assertHistoryApi(preloadSource);
  assertFixtureAuthority(mainSource);
  assertWorkspaceAllowBuilds(workspace);
  assertNoPythonHistoryRuntime([
    ...rendererFiles,
    ...utilityFiles,
    {
      path: join(root, "apps", "desktop", "src", "main", "index.ts"),
      source: mainSource,
    },
    {
      path: join(root, "apps", "desktop", "src", "preload", "api.ts"),
      source: preloadSource,
    },
  ], root);

  return "pass";
}

function assertRendererSources(files, repositoryRoot) {
  const forbiddenAuthority =
    /\bipcRenderer\b|\binvoke\s*\(|showOpenDialog|showSaveDialog|showMessageBox|showOpenFilePicker|showSaveFilePicker|FileSystemHandle|URL\.createObjectURL|node:fs|node:path|file:\/\/|<dialog\b|\bdownload\s*=/iu;
  const rawError = /\berror\s*\.\s*(?:message|stack)|String\(\s*error\s*\)|\$\{\s*error\s*\}/u;
  for (const file of files) {
    const imports = [...file.source.matchAll(/from\s+["']([^"']+)["']/gu)]
      .map((match) => match[1]);
    if (imports.some((specifier) =>
      /(?:^|\/)(?:main|utility)(?:\/|$)|(?:^|\/)persistence(?:\/|$)|@onepix\/(?:persistence|node-engine)(?:\/|$)/u
        .test(specifier)
    )) {
      throw new Error(
        `History Workbench Renderer imported privileged history authority: ${relative(repositoryRoot, file.path)}`,
      );
    }
    if (forbiddenAuthority.test(file.source)) {
      throw new Error(
        `History Workbench Renderer gained generic file, dialog, IPC, or download authority: ${relative(repositoryRoot, file.path)}`,
      );
    }
    if (rawError.test(file.source)) {
      throw new Error(
        `History Workbench Renderer renders a raw caught error: ${relative(repositoryRoot, file.path)}`,
      );
    }
  }
}

function assertHistoryApi(source) {
  const interfaceBlock = source.match(
    /\n  history:\s*\{([\s\S]*?)\n  \};\n  providers:/u,
  )?.[1];
  const implementationBlock = source.match(
    /\n    history:\s*Object\.freeze\(\{([\s\S]*?)\n    \}\),\n    taskResources:\s*Object\.freeze/u,
  )?.[1];
  if (interfaceBlock === undefined || implementationBlock === undefined) {
    throw new Error("History Workbench strict History Preload surface is missing");
  }
  const interfaceMethods = [...interfaceBlock.matchAll(/^    ([a-zA-Z][a-zA-Z0-9]*)\(/gmu)]
    .map((match) => match[1])
    .sort();
  const implementationMethods = [
    ...implementationBlock.matchAll(/^      ([a-zA-Z][a-zA-Z0-9]*):/gmu),
  ].map((match) => match[1]).sort();
  const expected = [...HISTORY_METHODS].sort();
  if (
    interfaceMethods.join("\n") !== expected.join("\n") ||
    implementationMethods.join("\n") !== expected.join("\n")
  ) {
    throw new Error("History Workbench History API methods changed outside the reviewed surface");
  }
  if (
    /\b(?:download|invoke|openFile|openPath|selectPath|showDialog)\s*\(/iu.test(
      interfaceBlock,
    )
  ) {
    throw new Error("History Workbench History API exposes generic Renderer authority");
  }
}

function assertFixtureAuthority(source) {
  if (
    !/const\s+historyVideoSaveFixtureCapabilities\s*=\s*e2eMode\s*&&[\s\S]*?readUtilityFixtureCapabilitySetting\([\s\S]*?app\.isPackaged\s*\?\s*["']packaged["']\s*:\s*["']development["'][\s\S]*?ONEPIX_HISTORY_WORKBENCH_FIXTURES/u
      .test(source) ||
    !/const\s+historyVideoSaveRoot\s*=\s*historyVideoSaveFixtureCapabilities\s*\?/u
      .test(source) ||
    !/if\s*\(historyVideoSaveFixtureCapabilities\)\s*\{[\s\S]*?historyVideoSaveSelections\s*\+=\s*1;/u
      .test(source)
  ) {
    throw new Error("History Workbench video-save fixture authority is not E2E and mode guarded");
  }
}

function assertWorkspaceAllowBuilds(source) {
  const allowBuilds = source.match(/allowBuilds:\n((?: {2}[^\n]+\n?)+)/u)?.[1];
  if (allowBuilds === undefined) {
    throw new Error("History Workbench workspace allowBuilds is missing");
  }
  const entries = [...allowBuilds.matchAll(/^ {2}([^:]+):\s*true\s*$/gmu)]
    .map((match) => match[1])
    .sort();
  const expected = ["electron", "electron-winstaller", "esbuild"].sort();
  if (entries.join("\n") !== expected.join("\n")) {
    throw new Error("History Workbench workspace allowBuilds changed");
  }
}

function assertNoPythonHistoryRuntime(files, repositoryRoot) {
  for (const file of files) {
    if (
      /reference\/python|python(?:3)?\s+-m|spawn\([^\n]*python|execFile\([^\n]*python/iu
        .test(file.source)
    ) {
      throw new Error(
        `History Workbench Python history runtime reached production: ${relative(repositoryRoot, file.path)}`,
      );
    }
  }
}

async function readSources(root, readText) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await readSources(path, readText));
    } else if ([".ts", ".tsx"].includes(extname(entry.name))) {
      files.push({ path, source: await readText(path) });
    }
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanHistoryWorkbenchProductionSources(resolve(import.meta.dirname, ".."));
    console.log("HISTORY_WORKBENCH_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
