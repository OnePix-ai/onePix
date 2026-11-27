import { parse } from "@babel/parser";
import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { scanBatchCreationProductionSources } from "./run-batch-creation-production-scan.mjs";

const BATCH_METHODS = Object.freeze(["cancel", "start", "subscribe"]);
const HISTORY_METHODS = Object.freeze([
  "deleteTask",
  "exportTask",
  "get",
  "list",
  "resourceUsage",
  "saveVideo",
]);
const TASK_RESOURCE_METHODS = Object.freeze([
  "exportSkill",
  "importKnowledge",
  "importSkill",
  "list",
  "read",
  "resolve",
  "settings",
]);
const LOCALE_PREFERENCES = Object.freeze(["system", "en-US", "zh-CN"]);
const NAVIGATION_COMPONENTS = Object.freeze([
  "NewTaskWorkspace",
  "HistoryWorkbench",
  "MaterialWorkbench",
  "SettingsPanel",
]);
const UI_LITERAL_ATTRIBUTES = new Set([
  "alt",
  "aria-label",
  "placeholder",
  "title",
]);
const ALLOWED_PROTOCOL_TEXT = new Set([
  "HTTP",
  "WebSocket",
  "reasoning_effort / reasoning.effort",
  "enable_thinking",
  "thinking.budget_tokens",
  "Shift+Enter",
  "Enter",
]);

export async function scanDesktopWorkflowsProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const readText = options.readText ?? ((path) => readFile(path, "utf8"));
  const scanBaseline = options.scanBaseline ?? scanBatchCreationProductionSources;
  await scanBaseline(root, { readText });

  const rendererRoot = join(root, "apps", "desktop", "src", "renderer", "src");
  const desktopRoot = join(root, "apps", "desktop", "src");
  const [
    rendererSources,
    desktopSources,
    packageSources,
    catalogSource,
    coreSource,
    appSource,
    preloadSource,
    workspace,
  ] = await Promise.all([
    readSources(rendererRoot, readText),
    readSources(desktopRoot, readText),
    readPackageSources(join(root, "packages"), readText),
    readText(join(rendererRoot, "localization", "catalogs.ts")),
    readText(join(rendererRoot, "localization", "core.ts")),
    readText(join(rendererRoot, "App.tsx")),
    readText(join(root, "apps", "desktop", "src", "preload", "api.ts")),
    readText(join(root, "pnpm-workspace.yaml")),
  ]);

  assertCatalogs(catalogSource, join(rendererRoot, "localization", "catalogs.ts"));
  assertLocalePreferences(coreSource, join(rendererRoot, "localization", "core.ts"));
  assertRendererCopy(rendererSources, root);
  assertNavigation(appSource, rendererSources, root);
  assertRendererAuthority(rendererSources, root);
  assertPreloadMethods(preloadSource);
  assertBrowserWindowCount(desktopSources);
  assertNoPythonRuntime([...desktopSources, ...packageSources], root);
  assertWorkspaceAllowBuilds(workspace);
  return "pass";
}

export function assertCatalogs(source, path) {
  const ast = parseSource(source, path);
  const english = objectKeys(variableInitializer(ast, "enUS"), "enUS");
  const chinese = objectKeys(variableInitializer(ast, "zhCN"), "zhCN");
  const locales = objectKeys(
    variableInitializer(ast, "messageCatalogs"),
    "messageCatalogs",
  );
  if (
    new Set(english).size !== english.length ||
    new Set(chinese).size !== chinese.length ||
    english.sort().join("\n") !== chinese.sort().join("\n") ||
    locales.join("\n") !== "en-US\nzh-CN"
  ) {
    throw new Error("Desktop Workflows English and Chinese catalog parity is invalid");
  }
}

function assertLocalePreferences(source, path) {
  const ast = parseSource(source, path);
  const initializer = unwrap(variableInitializer(ast, "LOCALE_PREFERENCES"));
  if (initializer?.type !== "NewExpression" || initializer.arguments.length !== 1) {
    throw new Error("Desktop Workflows locale preference set is missing");
  }
  const values = stringArray(initializer.arguments[0]);
  if (values.join("\n") !== LOCALE_PREFERENCES.join("\n")) {
    throw new Error("Desktop Workflows locale preferences must remain exactly system, en-US, zh-CN");
  }
}

function assertRendererCopy(files, repositoryRoot) {
  for (const file of files) {
    if (extname(file.path) !== ".tsx") continue;
    const ast = parseSource(file.source, file.path);
    walk(ast, undefined, (node, parent) => {
      if (node.type === "JSXText") {
        assertVisibleLiteral(node.value, parent, file.path, repositoryRoot);
        return;
      }
      if (
        node.type === "JSXExpressionContainer" &&
        node.expression?.type === "StringLiteral"
      ) {
        assertVisibleLiteral(
          node.expression.value,
          parent,
          file.path,
          repositoryRoot,
        );
        return;
      }
      if (node.type !== "JSXAttribute" || node.name?.type !== "JSXIdentifier") {
        return;
      }
      if (!UI_LITERAL_ATTRIBUTES.has(node.name.name)) return;
      const value = node.value?.type === "StringLiteral"
        ? node.value.value
        : node.value?.type === "JSXExpressionContainer" &&
            node.value.expression?.type === "StringLiteral"
          ? node.value.expression.value
          : undefined;
      if (value !== undefined && /[A-Za-z]/u.test(value)) {
        throw new Error(
          `Desktop Workflows hard-coded accessible Renderer copy: ${relative(repositoryRoot, file.path)}`,
        );
      }
    });
  }
}

function assertVisibleLiteral(value, parent, path, repositoryRoot) {
  const text = value.trim();
  if (text.length === 0 || !/[A-Za-z]/u.test(text)) return;
  const tag = parent?.type === "JSXElement" &&
      parent.openingElement?.name?.type === "JSXIdentifier"
    ? parent.openingElement.name.name
    : undefined;
  if (tag === "option" && ALLOWED_PROTOCOL_TEXT.has(text)) return;
  throw new Error(
    `Desktop Workflows hard-coded visible Renderer copy: ${relative(repositoryRoot, path)}`,
  );
}

function assertNavigation(appSource, rendererSources, repositoryRoot) {
  const ast = parseSource(
    appSource,
    join(repositoryRoot, "apps", "desktop", "src", "renderer", "src", "App.tsx"),
  );
  const sequence = [];
  walk(ast, undefined, (node) => {
    if (
      node.type === "JSXOpeningElement" &&
      node.name?.type === "JSXIdentifier" &&
      NAVIGATION_COMPONENTS.includes(node.name.name)
    ) {
      sequence.push(node.name.name);
    }
  });
  if (sequence.join("\n") !== NAVIGATION_COMPONENTS.join("\n")) {
    throw new Error("Desktop Workflows route surfaces changed outside the reviewed workspace");
  }

  const bandIds = [];
  for (const file of rendererSources) {
    if (extname(file.path) !== ".tsx") continue;
    const fileAst = parseSource(file.source, file.path);
    walk(fileAst, undefined, (node) => {
      if (
        node.type === "JSXAttribute" &&
        node.name?.type === "JSXIdentifier" &&
        node.name.name === "id" &&
        node.value?.type === "StringLiteral" &&
        ["tasks", "styles", "history", "settings"].includes(node.value.value)
      ) {
        bandIds.push(node.value.value);
      }
    });
  }
  if ([...bandIds].sort().join("\n") !== "history\nsettings\nstyles\ntasks") {
    throw new Error("Desktop Workflows document bands are missing or duplicated");
  }
}

function assertRendererAuthority(files, repositoryRoot) {
  const forbidden =
    /\bipcRenderer\b|\bnode:(?:fs|path)\b|showOpenFilePicker|showSaveFilePicker|FileSystemHandle|\bfile:\/\/|\b(?:openPath|selectPath)\s*\(/iu;
  for (const file of files) {
    if (forbidden.test(file.source)) {
      throw new Error(
        `Desktop Workflows generic IPC or path authority reached Renderer: ${relative(repositoryRoot, file.path)}`,
      );
    }
    const ast = parseSource(file.source, file.path);
    walk(ast, undefined, (node) => {
      if (
        node.type !== "ImportDeclaration" ||
        node.source?.value !== "@onepix/contracts" ||
        node.importKind === "type"
      ) {
        return;
      }
      const importsRuntimeValue = node.specifiers.length === 0 ||
        node.specifiers.some((specifier) => specifier.importKind !== "type");
      if (importsRuntimeValue) {
        throw new Error(
          `Desktop Workflows aggregate contracts reached Renderer runtime: ${relative(repositoryRoot, file.path)}`,
        );
      }
    });
  }
}

function assertPreloadMethods(source) {
  assertApiMethods(source, "batch", "health", "health", BATCH_METHODS, "Batch");
  assertApiMethods(
    source,
    "history",
    "providers",
    "taskResources",
    HISTORY_METHODS,
    "History",
  );
  assertApiMethods(
    source,
    "taskResources",
    "project",
    "project",
    TASK_RESOURCE_METHODS,
    "Task Resources",
  );
}

function assertApiMethods(
  source,
  name,
  nextInterfaceName,
  nextImplementationName,
  expectedMethods,
  label,
) {
  const interfaceBlock = source.match(new RegExp(
    `\\n  ${name}:\\s*\\{([\\s\\S]*?)\\n  \\};\\n  ${nextInterfaceName}:`,
    "u",
  ))?.[1];
  const implementationBlock = source.match(new RegExp(
    `\\n    ${name}:\\s*Object\\.freeze\\(\\{([\\s\\S]*?)\\n    \\}\\),\\n    ${nextImplementationName}:`,
    "u",
  ))?.[1];
  if (interfaceBlock === undefined || implementationBlock === undefined) {
    throw new Error(`Desktop Workflows strict ${label} Preload surface is missing`);
  }
  const interfaceMethods = [
    ...interfaceBlock.matchAll(/^    ([a-zA-Z][a-zA-Z0-9]*)\(/gmu),
  ].map((match) => match[1]).sort();
  const implementationMethods = [
    ...implementationBlock.matchAll(/^      ([a-zA-Z][a-zA-Z0-9]*):/gmu),
  ].map((match) => match[1]).sort();
  const expected = [...expectedMethods].sort();
  if (
    interfaceMethods.join("\n") !== expected.join("\n") ||
    implementationMethods.join("\n") !== expected.join("\n")
  ) {
    throw new Error(`Desktop Workflows ${label} Preload method count changed`);
  }
}

function assertBrowserWindowCount(files) {
  const count = files.reduce((total, file) =>
    total + (file.source.match(/\bnew\s+BrowserWindow\s*\(/gu) ?? []).length, 0);
  // Main window, isolated render window, and the task-scoped visible research login window.
  if (count !== 3) {
    throw new Error("Desktop Workflows production BrowserWindow construction changed");
  }
}

function assertNoPythonRuntime(files, repositoryRoot) {
  const forbidden =
    /reference\/python|python(?:3)?\s+-m|spawn\([^\n]*["']python|execFile\([^\n]*["']python/iu;
  for (const file of files) {
    if (forbidden.test(file.source)) {
      throw new Error(
        `Desktop Workflows Python production runtime detected: ${relative(repositoryRoot, file.path)}`,
      );
    }
  }
}

function assertWorkspaceAllowBuilds(source) {
  const allowBuilds = source.match(/allowBuilds:\n((?: {2}[^\n]+\n?)+)/u)?.[1];
  if (allowBuilds === undefined) {
    throw new Error("Desktop Workflows workspace allowBuilds is missing");
  }
  const entries = [...allowBuilds.matchAll(/^ {2}([^:]+):\s*true\s*$/gmu)]
    .map((match) => match[1])
    .sort();
  const expected = ["electron", "electron-winstaller", "esbuild"].sort();
  if (entries.join("\n") !== expected.join("\n")) {
    throw new Error("Desktop Workflows workspace allowBuilds changed");
  }
}

function variableInitializer(ast, name) {
  let initializer;
  walk(ast, undefined, (node) => {
    if (
      initializer === undefined &&
      node.type === "VariableDeclarator" &&
      node.id?.type === "Identifier" &&
      node.id.name === name
    ) {
      initializer = node.init;
    }
  });
  if (initializer === undefined) {
    throw new Error(`Desktop Workflows ${name} declaration is missing`);
  }
  return initializer;
}

function objectKeys(initializer, name) {
  const value = unwrap(initializer);
  const object = value?.type === "CallExpression" &&
      value.callee?.type === "MemberExpression" &&
      value.callee.object?.type === "Identifier" &&
      value.callee.object.name === "Object" &&
      value.callee.property?.type === "Identifier" &&
      value.callee.property.name === "freeze"
    ? unwrap(value.arguments[0])
    : value;
  if (object?.type !== "ObjectExpression") {
    throw new Error(`Desktop Workflows ${name} object is invalid`);
  }
  return object.properties.map((property) => {
    if (property.type !== "ObjectProperty" || property.computed) {
      throw new Error(`Desktop Workflows ${name} contains a non-literal key`);
    }
    if (property.key.type === "StringLiteral") return property.key.value;
    if (property.key.type === "Identifier") return property.key.name;
    throw new Error(`Desktop Workflows ${name} contains an invalid key`);
  });
}

function stringArray(value) {
  const array = unwrap(value);
  if (array?.type !== "ArrayExpression") {
    throw new Error("Desktop Workflows locale preference values are invalid");
  }
  return array.elements.map((element) => {
    if (element?.type !== "StringLiteral") {
      throw new Error("Desktop Workflows locale preference values must be literals");
    }
    return element.value;
  });
}

function unwrap(value) {
  let current = value;
  while (
    current !== undefined &&
    [
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TSNonNullExpression",
      "ParenthesizedExpression",
    ].includes(current.type)
  ) {
    current = current.expression;
  }
  return current;
}

function parseSource(source, path) {
  try {
    return parse(source, {
      errorRecovery: false,
      plugins: ["typescript", ...(extname(path) === ".tsx" ? ["jsx"] : [])],
      sourceFilename: path,
      sourceType: "module",
    });
  } catch {
    throw new Error(`Desktop Workflows could not parse production source: ${path}`);
  }
}

function walk(value, parent, visit) {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, parent, visit);
    return;
  }
  if (value === null || typeof value !== "object") return;
  const node = typeof value.type === "string" ? value : parent;
  if (typeof value.type === "string") visit(value, parent);
  for (const [key, child] of Object.entries(value)) {
    if (["comments", "end", "errors", "extra", "loc", "start", "tokens", "type"].includes(key)) {
      continue;
    }
    walk(child, node, visit);
  }
}

async function readPackageSources(packagesRoot, readText) {
  const packages = await readdir(packagesRoot, { withFileTypes: true });
  const sources = [];
  for (const entry of packages) {
    if (!entry.isDirectory()) continue;
    try {
      sources.push(...await readSources(join(packagesRoot, entry.name, "src"), readText));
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanDesktopWorkflowsProductionSources(resolve(import.meta.dirname, ".."));
    console.log("DESKTOP_WORKFLOWS_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
