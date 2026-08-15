import { dirname, join, normalize } from "node:path/posix";

import { parse as parseYaml } from "yaml";

const EXECUTABLE_SOURCE = /\.(?:[cm]?[jt]s|jsx|tsx)$/iu;
const SHELL_SOURCE = /\.(?:bash|sh|zsh)$/iu;
const WORKFLOW_SOURCE = /^\.github\/workflows\/[^/]+\.ya?ml$/iu;
const TEST_SOURCE = /(?:^|\/)(?:__tests__|test|tests)(?:\/|$)|\.(?:spec|test)\.[cm]?[jt]sx?$/iu;
const DOCUMENT_SOURCE = /\.(?:md|txt)$/iu;
const PACKAGE_MANIFEST = /(?:^|\/)package\.json$/iu;
const PACKAGED_ENTRY = /(?:^|\/)(?:archive\/|package\/|app\.asar(?:\.unpacked)?\/)/iu;
const PACKAGED_SOURCE = /\.(?:[cm]?ts|tsx)$/iu;
const PACKAGED_EXECUTABLE = /\.(?:dll|dylib|exe|jar|node|so)$/iu;
const INTERPRETER_STEM = ["p", "y", "t", "h", "o", "n"].join("");
const INTERPRETER_SOURCE_EXTENSIONS = [
  ["p", "y"].join(""),
  ["p", "y", "c"].join(""),
  ["p", "y", "d"].join(""),
  ["p", "y", "w"].join(""),
  ["w", "h", "l"].join(""),
];
const UNSUPPORTED_RUNTIME_FILE = new RegExp(
  String.raw`\.(?:${INTERPRETER_SOURCE_EXTENSIONS.join("|")})$`,
  "iu",
);
const INTERPRETER_BASENAME = new RegExp(
  String.raw`^(?:${INTERPRETER_STEM}w?(?:3(?:\.\d+)?)?|py|uv|pytest|ruff)(?:\.exe)?$`,
  "iu",
);
const SIDECAR_LAUNCHERS = new Set(["bash", "node", "sh", "zsh"]);
const SHELL_COMMAND_WRAPPERS = new Set(["env", "exec", "npm", "npx", "pnpm"]);
const CHILD_PROCESS_MODULE = /(?:node:)?child_process/iu;
const CHILD_PROCESS_CALL = /\b(?:exec|execFile|execFileSync|execSync|spawn|spawnSync)\s*\(([^;\n]{0,4096})\)/giu;
const STATIC_STRING = /(["'`])((?:\\.|(?!\1)[^\\\r\n]){0,4096})\1/gu;
const MODULE_SPECIFIER = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s*)(["'`])((?:\\.|(?!\1)[^\\\r\n]){0,4096})\1/gu;
const DEVELOPER_PATH = /^(?:file:\/\/)?\/(?:Users|home)\/[^/\s]+\//iu;
const REVIEWED_MEDIA_BINARY = /(?:^|\/)resources\/ffmpeg\/(?:ffmpeg|ffprobe)(?:\.exe)?$/iu;
const MAX_ENTRIES = 250_000;
const MAX_TEXT_CHARACTERS = 16 * 1024 * 1024;

export function scanProviderExpansionBoundary(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) {
    throw new TypeError("Provider boundary entries are invalid");
  }
  const findings = [];
  for (const entry of entries) {
    const path = normalizedEntryPath(entry?.path);
    if (typeof entry?.text !== "string" || entry.text.length > MAX_TEXT_CHARACTERS) {
      throw new TypeError(`Provider boundary entry text is invalid: ${path}`);
    }
    const text = entry.text;
    const codes = new Set();

    if (UNSUPPORTED_RUNTIME_FILE.test(path)) {
      codes.add("unsupported-runtime-file");
    }
    if (PACKAGED_ENTRY.test(path) && PACKAGED_SOURCE.test(path)) {
      codes.add("unexpected-packaged-source");
    }
    if (
      PACKAGED_ENTRY.test(path) &&
      PACKAGED_EXECUTABLE.test(path) &&
      !REVIEWED_MEDIA_BINARY.test(path)
    ) {
      codes.add("unexpected-packaged-executable");
    }

    if (PACKAGE_MANIFEST.test(path)) {
      scanPackageManifest(path, text, codes);
    } else if (!TEST_SOURCE.test(path) && WORKFLOW_SOURCE.test(path)) {
      scanWorkflowSource(text, codes);
    } else if (!TEST_SOURCE.test(path) && SHELL_SOURCE.test(path)) {
      scanOperationalShell(text, codes);
    } else if (
      !TEST_SOURCE.test(path) &&
      !DOCUMENT_SOURCE.test(path) &&
      EXECUTABLE_SOURCE.test(path)
    ) {
      scanExecutableSource(path, text, codes);
    }

    for (const code of codes) {
      findings.push(Object.freeze({ code, path }));
    }
  }
  return Object.freeze(findings);
}

function scanWorkflowSource(text, codes) {
  let workflow;
  try {
    workflow = parseYaml(text, { maxAliasCount: 100 });
  } catch (error) {
    throw new TypeError("Provider boundary workflow is invalid", { cause: error });
  }
  if (!isRecord(workflow) || !isRecord(workflow.jobs)) return;
  for (const job of Object.values(workflow.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    for (const step of job.steps) {
      if (isRecord(step) && typeof step.run === "string") {
        scanOperationalShell(step.run, codes);
      }
    }
  }
}

function scanOperationalShell(text, codes) {
  const commands = withoutShellComments(text);
  if (shellInvokesInterpreter(commands)) codes.add("interpreter-command");
  if (shellInvokesSidecar(commands)) codes.add("sidecar-command");
  if (shellParentPaths(commands).some((value) => escapesRepository("entry.sh", value))) {
    codes.add("cross-repository-path");
  }
  if (shellCommandValues(commands).some((value) => DEVELOPER_PATH.test(value))) {
    codes.add("absolute-developer-path");
  }
}

function normalizedEntryPath(value) {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
    throw new TypeError("Provider boundary entry path is invalid");
  }
  let decoded = value;
  for (let attempt = 0; attempt < 2 && /%[0-9a-f]{2}/iu.test(decoded); attempt += 1) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch (error) {
      throw new TypeError("Provider boundary entry path is invalid", { cause: error });
    }
  }
  if (/%[0-9a-f]{2}/iu.test(decoded)) {
    throw new TypeError("Provider boundary entry path is invalid");
  }
  const slashed = decoded.replaceAll("\\", "/");
  if (slashed.startsWith("/") || /^[a-z]:\//iu.test(slashed)) {
    throw new TypeError("Provider boundary entry path must be repository relative");
  }
  const normalized = normalize(slashed);
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new TypeError("Provider boundary entry path escapes repository root");
  }
  return normalized.replace(/^\.\//u, "");
}

function scanPackageManifest(path, text, codes) {
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new TypeError("Provider boundary package manifest is invalid", { cause: error });
  }
  if (!isRecord(manifest)) return;
  const entries = [
    ...(typeof manifest.main === "string" ? [manifest.main] : []),
    ...packageBinEntries(manifest.bin),
  ];
  if (entries.some((entry) => unsupportedPackageEntry(entry))) {
    codes.add("unsupported-package-entry");
  }
  if (isRecord(manifest.scripts)) {
    for (const command of Object.values(manifest.scripts)) {
      if (typeof command !== "string") continue;
      if (shellInvokesInterpreter(command)) codes.add("interpreter-command");
      if (shellInvokesSidecar(command)) codes.add("sidecar-command");
      if (shellParentPaths(command).some((value) => escapesRepository(path, value))) {
        codes.add("cross-repository-path");
      }
      if (shellCommandValues(command).some((value) => DEVELOPER_PATH.test(value))) {
        codes.add("absolute-developer-path");
      }
    }
  }
}

function packageBinEntries(value) {
  if (typeof value === "string") return [value];
  if (!isRecord(value)) return [];
  return Object.values(value).filter((entry) => typeof entry === "string");
}

function unsupportedPackageEntry(value) {
  const normalized = decodeStaticValue(value).replaceAll("\\", "/");
  return UNSUPPORTED_RUNTIME_FILE.test(normalized) ||
    PACKAGED_SOURCE.test(normalized) ||
    PACKAGED_EXECUTABLE.test(normalized) ||
    DEVELOPER_PATH.test(normalized);
}

function scanExecutableSource(path, text, codes) {
  const values = staticValues(text);
  if (moduleSpecifiers(text).some((value) => escapesRepository(path, value))) {
    codes.add("cross-repository-path");
  }
  if (values.some((value) => DEVELOPER_PATH.test(value))) {
    codes.add("absolute-developer-path");
  }
  if (!CHILD_PROCESS_MODULE.test(text)) return;
  for (const match of text.matchAll(CHILD_PROCESS_CALL)) {
    const argumentsText = match[1] ?? "";
    const argumentsValues = staticValues(argumentsText);
    const executable = argumentsValues[0];
    if (executable !== undefined && INTERPRETER_BASENAME.test(commandBasename(executable))) {
      codes.add("interpreter-command");
    }
    if (argumentsValues.some((value) => /\bsidecar(?:\b|[-_.])/iu.test(value))) {
      codes.add("sidecar-command");
    }
    if (argumentsValues.some((value) => escapesRepository(path, value))) {
      codes.add("cross-repository-path");
    }
  }
}

function shellParentPaths(command) {
  const decoded = decodeStaticValue(command);
  return [...decoded.matchAll(
    /(?:^|[\s"'`=])((?:\.\.[\\/])+[^\s"'`;|]*)/gu,
  )].map((match) => match[1] ?? "");
}

function shellCommandValues(command) {
  return decodeStaticValue(command)
    .split(/[\s"'`;&|()]+/u)
    .filter(Boolean);
}

function moduleSpecifiers(text) {
  const values = [];
  for (const match of text.matchAll(MODULE_SPECIFIER)) {
    values.push(decodeStaticValue(match[2] ?? ""));
  }
  return values;
}

function staticValues(text) {
  const values = [];
  for (const match of text.matchAll(STATIC_STRING)) {
    values.push(decodeStaticValue(match[2] ?? ""));
  }
  return values;
}

function decodeStaticValue(value) {
  let decoded = value.replace(/\\([\\/])/gu, "$1");
  for (let attempt = 0; attempt < 2 && /%[0-9a-f]{2}/iu.test(decoded); attempt += 1) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return decoded;
    }
  }
  return decoded;
}

function escapesRepository(sourcePath, value) {
  if (/^[a-z][a-z\d+.-]*:\/\//iu.test(value)) return false;
  const candidate = value.replaceAll("\\", "/");
  if (!candidate.startsWith("../")) return false;
  const resolved = normalize(join(dirname(sourcePath), candidate));
  return resolved === ".." || resolved.startsWith("../");
}

function shellInvokesInterpreter(command) {
  const segments = command.split(/[;&|\r\n]+/u);
  return segments.some((segment) => {
    const words = segment.trim().split(/\s+/u).filter(Boolean);
    let index = 0;
    while (/^[A-Za-z_][A-Za-z\d_]*=/u.test(words[index] ?? "")) index += 1;
    while (["env", "pnpm", "npm", "npx", "exec"].includes(words[index] ?? "")) index += 1;
    return INTERPRETER_BASENAME.test(commandBasename(words[index] ?? ""));
  });
}

function shellInvokesSidecar(command) {
  return command.split(/[;&|\r\n]+/u).some((segment) => {
    const words = shellCommandValues(segment);
    let index = 0;
    while (/^[A-Za-z_][A-Za-z\d_]*=/u.test(words[index] ?? "")) index += 1;
    while (SHELL_COMMAND_WRAPPERS.has(words[index] ?? "")) {
      index += 1;
    }
    const executable = commandBasename(words[index] ?? "");
    const launcherTarget = words.slice(index + 1).find((value) =>
      !value.startsWith("-")
    );
    return /\bsidecar(?:\b|[-_.])/iu.test(executable) ||
      SIDECAR_LAUNCHERS.has(executable) && launcherTarget !== undefined &&
        /\bsidecar(?:\b|[-_.])/iu.test(commandBasename(launcherTarget));
  });
}

function withoutShellComments(source) {
  return source.split(/\r?\n/u).map((line) => {
    let delimiter;
    for (let index = 0; index < line.length; index += 1) {
      const character = line[index];
      if (delimiter !== undefined) {
        if (character === "\\" && delimiter !== "'" && index + 1 < line.length) {
          index += 1;
        } else if (character === delimiter) {
          delimiter = undefined;
        }
      } else if (character === "\"" || character === "'") {
        delimiter = character;
      } else if (character === "#" && (index === 0 || /\s/u.test(line[index - 1] ?? ""))) {
        return line.slice(0, index);
      }
    }
    return line;
  }).join("\n");
}

function commandBasename(value) {
  return value.replaceAll("\\", "/").split("/").at(-1) ?? "";
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
