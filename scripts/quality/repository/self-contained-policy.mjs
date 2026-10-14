import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { parse as parseJavaScript } from "@babel/parser";
import { parse as parseYaml } from "yaml";

import { scanProviderExpansionBoundary } from "./provider-expansion-boundary.mjs";

const execFileAsync = promisify(execFile);
const MAX_TRACKED_FILE_BYTES = 8 * 1024 * 1024;
const EXECUTABLE_SOURCE = /\.(?:[cm]?js|jsx|tsx?|[cm]?ts)$/iu;
const DECLARATION_SOURCE = /\.d\.[cm]?ts$/iu;
const SHELL_SOURCE = /\.(?:sh|bash|zsh)$/iu;
const MARKDOWN_SOURCE = /\.md$/iu;
const WORKFLOW_SOURCE = /^\.github\/workflows\/[^/]+\.ya?ml$/iu;
const TEST_FILE_SOURCE = /\.(?:spec|test)\.[cm]?[jt]sx?$/iu;
const TEST_DIRECTORY = /(?:^|\/)(?:__tests__|test|tests)(?:\/|$)/iu;
const LEGACY_FIRST_TOKEN = ["Pix", "elle"].join("");
const LEGACY_SECOND_TOKEN = ["Vid", "eo"].join("");
const LEGACY_NAME = `${LEGACY_FIRST_TOKEN}-${LEGACY_SECOND_TOKEN}`;
const MAX_EXECUTABLE_AST_NODES = 250 * 1024;
const MAX_EXECUTABLE_BINDING_EVENTS = 256;
const MAX_EXECUTABLE_BINDING_ALTERNATIVES = 16;
const MAX_EXECUTABLE_CONTROL_PATH = 64;
const MAX_STATIC_ARRAY_ELEMENTS = 4 * 1024;
const MAX_STATIC_STRING_CHARACTERS = 16 * 1024;
const MAX_SHELL_LINE_CHARACTERS = 16 * 1024;
const MAX_SHELL_SUBSTITUTION_DEPTH = 8;
const MAX_SHELL_SUBSTITUTIONS = 4 * 1024;
const MAX_SHELL_WORDS_PER_COMMAND = 4 * 1024;
const MAX_WORKFLOW_JOBS = 1024;
const MAX_WORKFLOW_STEPS = 4 * 1024;
const MAX_MARKDOWN_LINE_CHARACTERS = 16 * 1024;
const MAX_MARKDOWN_FENCE_LINES = 4 * 1024;
const RUNNABLE_MARKDOWN_FENCES = new Set(["bash", "console", "sh", "shell", "shell-session", "zsh"]);
// Literal child-process invocations are statically enforceable; dynamic command expressions are not.
const PYTHON_EXECUTABLE_BASENAME = /^(?:pythonw?(?:3(?:\.\d+)?)?|py|uv|pytest|ruff)(?:\.exe)?$/iu;
const DIRECT_PYTHON_CALLS = new Set(["execFile", "execFileSync", "spawn", "spawnSync"]);
const SHELL_PYTHON_CALLS = new Set(["exec", "execSync"]);
const CONVENTIONAL_CHILD_PROCESS_RECEIVERS = Object.freeze(["childProcess", "child_process", "cp"]);
const CHILD_PROCESS_MODULES = new Set(["child_process", "node:child_process"]);
const ESCAPED_LEGACY_NAME = LEGACY_NAME.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const RAW_SIBLING_PATH = new RegExp(String.raw`\.\.[\\/]${ESCAPED_LEGACY_NAME}(?:[\\/]|["']|$)`, "u");
const DECODED_SIBLING_PATH = new RegExp(String.raw`\.\.[\\/]${ESCAPED_LEGACY_NAME}(?:[\\/]|$)`, "iu");
const PRESERVED_HISTORICAL_DOCUMENT = /^(?:docs\/superpowers\/(?:plans|specs)\/.+\.md|docs\/migration\/(?:[^/]+-completion-audit|final-completion-audit)\.md)$/u;

export function scanTrackedFiles(files) {
  const legacyName = LEGACY_NAME;
  const legacyEnvironment = ["PIXELLE", "REFERENCE", "ROOT"].join("_");
  const violations = [];
  for (const { path, bytes } of files) {
    const normalized = path.replaceAll("\\", "/");
    if (PRESERVED_HISTORICAL_DOCUMENT.test(normalized)) {
      continue;
    }
    const source = Buffer.from(bytes).toString("utf8");
    const executableAnalysis = shouldAnalyzeExecutable(normalized)
      ? analyzeExecutableSource(normalized, source)
      : undefined;
    if (normalized.startsWith(".superpowers/sdd/")) {
      violations.push({ code: "process-artifact", path: normalized });
    }
    if (normalized.endsWith(".py")) {
      violations.push({ code: "python-source", path: normalized });
    }
    if (normalized === "README.md" && source.split(legacyName).length - 1 !== 1) {
      violations.push({ code: "legacy-readme-count", path: normalized });
    } else if (normalized !== "README.md" && source.includes(legacyName)) {
      violations.push({ code: "legacy-name", path: normalized });
    }
    if (
      isOperationalSource(normalized) &&
      !isTestSource(normalized) &&
      hasConstructedLegacyName(normalized, source, executableAnalysis)
    ) {
      violations.push({ code: "constructed-legacy-name", path: normalized });
    }
    if (source.includes(legacyEnvironment)) {
      violations.push({ code: "legacy-environment", path: normalized });
    }
    if (RAW_SIBLING_PATH.test(source) || executableAnalysis?.decodedSiblingPath) {
      violations.push({ code: "sibling-path", path: normalized });
    }
    const pythonExecution = hasPythonExecution(normalized, source, executableAnalysis);
    if (pythonExecution) {
      violations.push({ code: "python-execution", path: normalized });
    }
    const providerExpansionFindings = scanProviderExpansionBoundary([
      { path: normalized, text: source },
    ]);
    for (const finding of providerExpansionFindings) {
      if (
        (finding.code === "unsupported-runtime-file" && normalized.endsWith(".py")) ||
        finding.code === "interpreter-command"
      ) {
        continue;
      }
      violations.push(finding);
    }
  }
  return Object.freeze(violations.map((value) => Object.freeze(value)));
}

export async function loadTrackedFiles(repositoryRoot, operations = {}) {
  const root = resolve(repositoryRoot);
  const noFollowFlag = operations.noFollowFlag ?? constants.O_NOFOLLOW;
  if (typeof noFollowFlag !== "number" || noFollowFlag === 0) {
    throw new Error("Atomic no-follow semantics are unavailable on this platform");
  }
  const listTrackedPaths = operations.listTrackedPaths ?? listGitTrackedPaths;
  const openFile = operations.openFile ?? open;
  const paths = parseTrackedPaths(await listTrackedPaths(root));
  const openFlags = constants.O_RDONLY | noFollowFlag;

  const files = [];
  for (const path of paths) {
    const absolutePath = resolve(root, path);
    const pathFromRoot = relative(root, absolutePath);
    if (
      pathFromRoot === "" ||
      pathFromRoot === ".." ||
      pathFromRoot.startsWith(`..${sep}`) ||
      isAbsolute(pathFromRoot)
    ) {
      throw new Error(`Tracked path escapes repository root: ${path}`);
    }
    files.push(Object.freeze({ path, bytes: await readTrackedFile(path, absolutePath, openFile, openFlags) }));
  }
  return Object.freeze(files);
}
export async function loadCurrentWorktreeFiles(repositoryRoot, operations = {}) {
  return loadTrackedFiles(repositoryRoot, { ...operations, listTrackedPaths: operations.listCurrentPaths ?? listGitCurrentPaths });
}

async function listGitTrackedPaths(repositoryRoot) {
  const { stdout } = await execFileAsync("git", ["ls-files", "-z"], {
    cwd: repositoryRoot,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  return Buffer.from(stdout);
}
async function listGitCurrentPaths(repositoryRoot) {
  const options = { cwd: repositoryRoot, encoding: "buffer", maxBuffer: 16 * 1024 * 1024 };
  const [current, deleted] = await Promise.all([
    execFileAsync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], options),
    execFileAsync("git", ["ls-files", "--deleted", "-z"], options),
  ]);
  const deletedPaths = new Set(parseTrackedPaths(deleted.stdout));
  const paths = parseTrackedPaths(current.stdout).filter((path) => !deletedPaths.has(path));
  return Buffer.from(paths.map((path) => `${path}\0`).join(""), "utf8");
}

function parseTrackedPaths(output) {
  const bytes = Buffer.from(output);
  const records = [];
  let start = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(0, start);
    if (end < 0) {
      throw new Error("git ls-files output must be NUL-delimited");
    }
    if (end === start) {
      throw new Error("git ls-files output contains an empty path");
    }
    records.push(bytes.subarray(start, end));
    start = end + 1;
  }
  return records
    .sort(Buffer.compare)
    .map((record) => decodeCanonicalUtf8Path(record));
}

function decodeCanonicalUtf8Path(record) {
  let path;
  try {
    path = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(record);
  } catch (error) {
    throw new Error("Tracked paths must use canonical UTF-8", { cause: error });
  }
  if (!Buffer.from(path, "utf8").equals(record)) {
    throw new Error("Tracked paths must use canonical UTF-8");
  }
  return path;
}

function hasPythonExecution(path, source, executableAnalysis) {
  if (EXECUTABLE_SOURCE.test(path)) {
    return executableAnalysis?.pythonExecution ?? false;
  }
  if (isPackageManifest(path)) {
    return packageScriptsInvokePython(source);
  }
  if (WORKFLOW_SOURCE.test(path)) {
    return workflowRunCommandsInvokePython(source);
  }
  if (SHELL_SOURCE.test(path)) {
    return shellCommandsInvokePython(source);
  }
  if (MARKDOWN_SOURCE.test(path)) {
    return markdownRunCommandsInvokePython(source);
  }
  return false;
}

function isOperationalSource(path) {
  return (EXECUTABLE_SOURCE.test(path) && !DECLARATION_SOURCE.test(path)) || SHELL_SOURCE.test(path) ||
    isPackageManifest(path) || WORKFLOW_SOURCE.test(path);
}

function shouldAnalyzeExecutable(path) {
  return EXECUTABLE_SOURCE.test(path) && !DECLARATION_SOURCE.test(path);
}

function isTestSource(path) {
  return TEST_FILE_SOURCE.test(path) || TEST_DIRECTORY.test(path);
}

function hasConstructedLegacyName(path, source, executableAnalysis) {
  if (EXECUTABLE_SOURCE.test(path)) {
    return executableAnalysis?.constructedLegacyName ?? false;
  }
  if (isPackageManifest(path)) {
    return packageScriptCommands(source)
      .some((command) => shellCommandsContainConstructedLegacyName(command));
  }
  if (WORKFLOW_SOURCE.test(path)) {
    return workflowRunCommands(source).some((command) => shellCommandsContainConstructedLegacyName(command));
  }
  if (SHELL_SOURCE.test(path)) return shellCommandsContainConstructedLegacyName(source);
  return false;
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
        continue;
      }
      if (character === "\"" || character === "'") {
        delimiter = character;
      } else if (
        character === "#" &&
        (index === 0 || /\s/u.test(line[index - 1]) || ";|&()".includes(line[index - 1]))
      ) {
        return line.slice(0, index);
      }
    }
    return line;
  }).join("\n");
}

function shellCommandsContainConstructedLegacyName(source, depth = 0) {
  const logicalSource = source.replace(/\\\r?\n/gu, "");
  for (const line of logicalSource.split(/\r?\n/u)) {
    if (line.length > MAX_SHELL_LINE_CHARACTERS) {
      throw new RangeError("Shell command line exceeds scanner limits");
    }
  }
  const uncommented = withoutShellComments(logicalSource);
  const substitutions = shellCommandSubstitutions(uncommented);
  if (substitutions.length > MAX_SHELL_SUBSTITUTIONS) {
    throw new RangeError("Shell command substitutions exceed scanner limits");
  }
  if (substitutions.length > 0 && depth >= MAX_SHELL_SUBSTITUTION_DEPTH) {
    throw new RangeError("Shell command substitution depth exceeds scanner limits");
  }
  for (const substitution of substitutions) {
    if (shellCommandsContainConstructedLegacyName(substitution.body, depth + 1)) return true;
  }

  const masked = maskShellSubstitutions(uncommented, substitutions);
  for (const line of masked.split(/\r?\n/u)) {
    for (const segment of shellCommandSegments(line)) {
      if (shellSegmentConstructsLegacyName(segment)) return true;
    }
  }
  return false;
}

function shellCommandSubstitutions(source) {
  const substitutions = [];
  let delimiter;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === "\\" && delimiter !== "'" && index + 1 < source.length) {
      index += 1;
      continue;
    }
    if (delimiter === "'") {
      if (character === "'") delimiter = undefined;
      continue;
    }
    if (delimiter === "\"") {
      if (character === "\"") {
        delimiter = undefined;
        continue;
      }
    } else if (character === "'" || character === "\"") {
      delimiter = character;
      continue;
    }

    if (character === "`") {
      const end = shellBacktickEnd(source, index + 1);
      if (end !== undefined) {
        substitutions.push({ body: source.slice(index + 1, end), end: end + 1, start: index });
        index = end;
      }
    } else if (character === "$" && source[index + 1] === "(") {
      const end = shellDollarParenthesisEnd(source, index + 2);
      if (end !== undefined) {
        substitutions.push({ body: source.slice(index + 2, end), end: end + 1, start: index });
        index = end;
      }
    }
  }
  return substitutions;
}

function shellBacktickEnd(source, start) {
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === "\\" && index + 1 < source.length) {
      index += 1;
    } else if (source[index] === "`") {
      return index;
    }
  }
  return undefined;
}

function shellDollarParenthesisEnd(source, start) {
  let delimiter;
  let depth = 1;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (character === "\\" && delimiter !== "'" && index + 1 < source.length) {
      index += 1;
      continue;
    }
    if (delimiter !== undefined) {
      if (character === delimiter) delimiter = undefined;
      continue;
    }
    if (character === "'" || character === "\"") {
      delimiter = character;
    } else if (character === "`") {
      const end = shellBacktickEnd(source, index + 1);
      if (end !== undefined) index = end;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return undefined;
}

function maskShellSubstitutions(source, substitutions) {
  if (substitutions.length === 0) return source;
  const chunks = [];
  let offset = 0;
  for (const { end, start } of substitutions) {
    chunks.push(source.slice(offset, start));
    chunks.push(source.slice(start, end).replace(/[^\r\n]/gu, " "));
    offset = end;
  }
  chunks.push(source.slice(offset));
  return chunks.join("");
}

function shellCommandSegments(line) {
  const segments = [];
  let delimiter;
  let start = 0;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === "\\" && delimiter !== "'" && index + 1 < line.length) {
      index += 1;
    } else if (delimiter !== undefined) {
      if (character === delimiter) delimiter = undefined;
    } else if (character === "'" || character === "\"") {
      delimiter = character;
    } else if (";|&()<>".includes(character)) {
      segments.push(line.slice(start, index));
      start = index + 1;
    }
  }
  segments.push(line.slice(start));
  return segments;
}

function shellSegmentConstructsLegacyName(segment) {
  if (segment.toLowerCase().includes(LEGACY_NAME.toLowerCase())) return false;
  const words = shellStaticWords(segment);
  if (words.some(({ raw, value }) =>
    value.toLowerCase().includes(LEGACY_NAME.toLowerCase()) &&
    !raw.toLowerCase().includes(LEGACY_NAME.toLowerCase()))) {
    return true;
  }
  const commandIndex = shellCommandIndex(words);
  if (commandIndex === undefined || !/(?:^|\/)printf$/iu.test(words[commandIndex].value)) return false;
  let formatIndex = commandIndex + 1;
  if (words[formatIndex]?.value === "--") formatIndex += 1;
  if (words[formatIndex]?.value === "-v" && words[formatIndex + 1] !== undefined) formatIndex += 2;
  const format = words[formatIndex]?.value;
  if (format === undefined) return false;
  const output = staticPrintfOutput(format, words.slice(formatIndex + 1).map(({ value }) => value));
  return output?.toLowerCase().includes(LEGACY_NAME.toLowerCase()) ?? false;
}

function shellStaticWords(segment) {
  const words = [];
  let delimiter;
  let rawStart;
  let value = "";
  const flush = (end) => {
    if (rawStart === undefined) return;
    words.push({ raw: segment.slice(rawStart, end), value });
    if (words.length > MAX_SHELL_WORDS_PER_COMMAND) {
      throw new RangeError("Shell command words exceed scanner limits");
    }
    rawStart = undefined;
    value = "";
  };
  for (let index = 0; index < segment.length; index += 1) {
    const character = segment[index];
    if (delimiter === undefined && /\s/u.test(character)) {
      flush(index);
      continue;
    }
    if (rawStart === undefined) rawStart = index;
    if (delimiter === undefined && (character === "'" || character === "\"")) {
      delimiter = character;
    } else if (delimiter !== undefined && character === delimiter) {
      delimiter = undefined;
    } else if (character === "\\" && delimiter !== "'" && index + 1 < segment.length) {
      value += segment[index + 1];
      index += 1;
    } else {
      value += character;
    }
  }
  flush(segment.length);
  return words;
}

function shellCommandIndex(words) {
  let index = 0;
  let wrappers = 0;
  while (words[index] !== undefined && wrappers <= words.length) {
    while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[index]?.value ?? "")) index += 1;
    if (executableBasename(words[index]?.value) === "env") {
      index += 1;
      while (words[index] !== undefined) {
        const option = words[index].value;
        if (option === "--") {
          index += 1;
          break;
        }
        if (option === "-u" || option === "--unset") {
          index += words[index + 1] === undefined ? 1 : 2;
          continue;
        }
        if (option === "-C" || option === "--chdir") {
          index += words[index + 1] === undefined ? 1 : 2;
          continue;
        }
        if (/^(?:--unset=|-(?:i|0)$|--(?:ignore-environment|null)$)/u.test(option)) {
          index += 1;
          continue;
        }
        if (option.startsWith("--chdir=")) {
          index += 1;
          continue;
        }
        if (option === "-S" || option === "--split-string" || option.startsWith("--split-string=")) {
          return undefined;
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(option)) {
          index += 1;
          continue;
        }
        if (option.startsWith("-") && words.slice(index + 1).some(({ value }) => isPythonExecutable(value))) {
          throw new RangeError("Unsupported env wrapper with Python executable");
        }
        break;
      }
      wrappers += 1;
    } else if (words[index]?.value === "command") {
      index += 1;
      if (/^-[A-Za-z]*[vV][A-Za-z]*$/u.test(words[index]?.value ?? "")) return undefined;
      while (/^-[A-Za-z]+$/u.test(words[index]?.value ?? "")) index += 1;
      if (words[index]?.value === "--") index += 1;
      wrappers += 1;
    } else if (words[index]?.value === "builtin") {
      index += 1;
      while (/^-[A-Za-z]+$/u.test(words[index]?.value ?? "")) index += 1;
      if (words[index]?.value === "--") index += 1;
      wrappers += 1;
    } else if (words[index]?.value === "exec") {
      index += 1;
      while (words[index] !== undefined) {
        if (words[index].value === "--") {
          index += 1;
          break;
        }
        if (words[index].value === "-a") {
          index += words[index + 1] === undefined ? 1 : 2;
          continue;
        }
        if (/^-[cl]+$/u.test(words[index].value)) {
          index += 1;
          continue;
        }
        break;
      }
      wrappers += 1;
    } else if (words[index]?.value === "pnpm") {
      let pnpmIndex = index + 1;
      while (words[pnpmIndex]?.value === "--silent" || words[pnpmIndex]?.value === "-s") pnpmIndex += 1;
      if (words[pnpmIndex]?.value === "exec") {
        index = pnpmIndex + 1;
        if (words[index]?.value === "--") index += 1;
        wrappers += 1;
      } else {
        if (words.slice(pnpmIndex).some(({ value }) => isPythonExecutable(value))) {
          throw new RangeError("Unsupported pnpm wrapper with Python executable");
        }
        break;
      }
    } else {
      break;
    }
  }
  return words[index] === undefined ? undefined : index;
}

function shellCommandsInvokePython(source, depth = 0) {
  const logicalSource = source.replace(/\\\r?\n/gu, "");
  for (const line of logicalSource.split(/\r?\n/u)) {
    if (line.length > MAX_SHELL_LINE_CHARACTERS) {
      throw new RangeError("Shell command line exceeds scanner limits");
    }
  }
  const uncommented = withoutShellComments(logicalSource);
  const substitutions = shellCommandSubstitutions(uncommented);
  if (substitutions.length > MAX_SHELL_SUBSTITUTIONS) {
    throw new RangeError("Shell command substitutions exceed scanner limits");
  }
  if (substitutions.length > 0 && depth >= MAX_SHELL_SUBSTITUTION_DEPTH) {
    throw new RangeError("Shell command substitution depth exceeds scanner limits");
  }
  for (const substitution of substitutions) {
    if (shellCommandsInvokePython(substitution.body, depth + 1)) return true;
  }

  const masked = maskShellSubstitutions(uncommented, substitutions);
  for (const line of masked.split(/\r?\n/u)) {
    for (const segment of shellCommandSegments(line)) {
      const words = shellStaticWords(segment);
      const splitString = shellEnvironmentSplitString(words);
      if (splitString !== undefined) {
        if (depth >= MAX_SHELL_SUBSTITUTION_DEPTH) {
          throw new RangeError("Shell command wrapper depth exceeds scanner limits");
        }
        if (shellCommandsInvokePython(splitString, depth + 1)) return true;
      }
      const commandIndex = shellCommandIndex(words);
      if (commandIndex !== undefined && isPythonExecutable(words[commandIndex].value)) return true;
    }
  }
  return false;
}

function shellEnvironmentSplitString(words) {
  let index = 0;
  let wrappers = 0;
  while (words[index] !== undefined && wrappers <= words.length) {
    while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[index]?.value ?? "")) index += 1;
    if (words[index]?.value === "exec") {
      index += 1;
      while (/^-[cl]+$/u.test(words[index]?.value ?? "")) index += 1;
      if (words[index]?.value === "-a" && words[index + 1] !== undefined) index += 2;
      if (words[index]?.value === "--") index += 1;
      wrappers += 1;
      continue;
    }
    if (words[index]?.value === "command" || words[index]?.value === "builtin") {
      index += 1;
      while (/^-[A-Za-z]+$/u.test(words[index]?.value ?? "")) index += 1;
      if (words[index]?.value === "--") index += 1;
      wrappers += 1;
      continue;
    }
    break;
  }
  if (executableBasename(words[index]?.value) !== "env") return undefined;
  index += 1;
  while (words[index] !== undefined) {
    const option = words[index].value;
    if (option === "-S" || option === "--split-string") {
      return words[index + 1]?.value;
    }
    if (option.startsWith("--split-string=")) return option.slice("--split-string=".length);
    if (option === "-u" || option === "--unset") {
      index += words[index + 1] === undefined ? 1 : 2;
      continue;
    }
    if (option === "-C" || option === "--chdir") {
      index += words[index + 1] === undefined ? 1 : 2;
      continue;
    }
    if (/^(?:--unset=|-(?:i|0)$|--(?:ignore-environment|null)$)/u.test(option) ||
        /^[A-Za-z_][A-Za-z0-9_]*=/u.test(option)) {
      index += 1;
      continue;
    }
    if (option.startsWith("--chdir=")) {
      index += 1;
      continue;
    }
    break;
  }
  return undefined;
}

function isPythonExecutable(value) {
  return PYTHON_EXECUTABLE_BASENAME.test(executableBasename(value) ?? "");
}

function executableBasename(value) {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) return undefined;
  const normalized = value.replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function staticPrintfOutput(format, args) {
  let output = "";
  let argument = 0;
  let substitutions = 0;
  const append = (value) => {
    if (output.length + value.length > MAX_STATIC_STRING_CHARACTERS) {
      throw new RangeError("Shell static output exceeds scanner limits");
    }
    output += value;
  };
  do {
    let placeholders = 0;
    for (let index = 0; index < format.length; index += 1) {
      if (format[index] === "\\") {
        const escape = staticPrintfEscape(format, index);
        if (escape === undefined) return unsupportedStaticPrintf(args);
        append(escape.value);
        index = escape.end;
      } else if (format[index] !== "%") {
        append(format[index]);
      } else if (format[index + 1] === "%") {
        append("%");
        index += 1;
      } else if (format[index + 1] === "s") {
        append(args[argument] ?? "");
        argument += 1;
        placeholders += 1;
        substitutions += 1;
        index += 1;
      } else if (format[index + 1] === "c") {
        append(Array.from(args[argument] ?? "")[0] ?? "");
        argument += 1;
        placeholders += 1;
        substitutions += 1;
        index += 1;
      } else {
        return unsupportedStaticPrintf(args);
      }
    }
    if (placeholders === 0) break;
    if (substitutions > MAX_SHELL_WORDS_PER_COMMAND) {
      throw new RangeError("Shell printf substitutions exceed scanner limits");
    }
  } while (argument < args.length);
  return output;
}

function staticPrintfEscape(format, opening) {
  const escaped = format[opening + 1];
  if (escaped === undefined) return undefined;
  const simple = new Map([
    ["\\", "\\"],
    ["a", "\u0007"],
    ["b", "\b"],
    ["f", "\f"],
    ["n", "\n"],
    ["r", "\r"],
    ["t", "\t"],
    ["v", "\u000b"],
  ]);
  if (simple.has(escaped)) return Object.freeze({ end: opening + 1, value: simple.get(escaped) });
  if (!/[0-7]/u.test(escaped)) return undefined;
  let end = opening + 1;
  while (end + 1 < format.length && end < opening + 3 && /[0-7]/u.test(format[end + 1])) end += 1;
  return Object.freeze({
    end,
    value: String.fromCodePoint(Number.parseInt(format.slice(opening + 1, end + 1), 8)),
  });
}

function unsupportedStaticPrintf(args) {
  let sawFirst = false;
  for (const argument of args) {
    if (argument.toLowerCase() === LEGACY_FIRST_TOKEN.toLowerCase()) sawFirst = true;
    if (sawFirst && argument.toLowerCase() === LEGACY_SECOND_TOKEN.toLowerCase()) {
      throw new RangeError("Unsupported printf construction with legacy-name arguments");
    }
  }
  return undefined;
}

function analyzeExecutableSource(path, source) {
  const plugins = [];
  if (/\.(?:[cm]?ts|tsx)$/iu.test(path)) {
    plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/iu.test(path) }]);
  }
  if (/\.(?:jsx|tsx)$/iu.test(path)) plugins.push("jsx");
  const syntaxTree = parseJavaScript(source, { plugins, sourceType: "unambiguous" });
  const memo = new WeakMap();
  const rawContainsLegacyName = source.includes(LEGACY_NAME);
  let evaluations = 0;
  let visited = 0;
  let constructedLegacyName = false;
  let decodedSiblingPath = false;
  let pythonExecution = false;

  function staticValue(node) {
    if (!isAstNode(node)) return undefined;
    const cached = memo.get(node);
    if (cached !== undefined) return cached === null ? undefined : cached;
    evaluations += 1;
    if (evaluations > MAX_EXECUTABLE_AST_NODES) {
      throw new RangeError("Executable syntax tree exceeds scanner limits");
    }

    let value;
    if (node.type === "StringLiteral") {
      value = stringValue(node.value, false, legacyNameEquals(node.value));
    } else if (node.type === "TemplateLiteral") {
      value = staticTemplateValue(node);
    } else if (node.type === "BinaryExpression" && node.operator === "+") {
      value = concatenateStaticStrings(staticValue(node.left), staticValue(node.right));
    } else if (node.type === "ArrayExpression") {
      value = staticArrayValue(node);
    } else if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
      value = staticJoinValue(node);
    } else if (
      node.type === "ParenthesizedExpression" ||
      node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression" ||
      node.type === "TSTypeAssertion" ||
      node.type === "TSNonNullExpression" ||
      node.type === "TypeCastExpression"
    ) {
      value = staticValue(node.expression);
    }
    memo.set(node, value ?? null);
    return value;
  }

  function staticTemplateValue(node) {
    let result = stringValue(node.quasis[0]?.value?.cooked ?? node.quasis[0]?.value?.raw ?? "", false, false);
    for (let index = 0; index < node.expressions.length; index += 1) {
      const expression = staticValue(node.expressions[index]);
      const quasi = node.quasis[index + 1];
      if (expression?.kind !== "string" || quasi === undefined) return undefined;
      const suffix = stringValue(quasi.value.cooked ?? quasi.value.raw ?? "", false, false);
      result = concatenateStaticStrings(result, expression);
      result = concatenateStaticStrings(result, suffix);
      if (result === undefined) return undefined;
    }
    return Object.freeze({ ...result, constructed: node.expressions.length > 0 || result.constructed });
  }

  function staticArrayValue(node) {
    if (node.elements.length > MAX_STATIC_ARRAY_ELEMENTS) {
      return Object.freeze({ elements: undefined, kind: "array", oversized: true });
    }
    const elements = [];
    for (const element of node.elements) {
      if (element === null || element.type === "SpreadElement") return undefined;
      const value = staticValue(element);
      if (value?.kind !== "string") return undefined;
      elements.push(value);
    }
    return Object.freeze({ elements: Object.freeze(elements), kind: "array" });
  }

  function staticJoinValue(node) {
    if (
      node.arguments.length > 1 ||
      (node.callee?.type !== "MemberExpression" && node.callee?.type !== "OptionalMemberExpression")
    ) return undefined;
    const property = node.callee.property;
    const isJoin = node.callee.computed
      ? property?.type === "StringLiteral" && property.value === "join"
      : property?.type === "Identifier" && property.name === "join";
    if (!isJoin) return undefined;
    const array = staticValue(node.callee.object);
    if (array?.kind !== "array") return undefined;
    if (array.oversized) throw new RangeError("Static array exceeds scanner limits");
    const separator = node.arguments.length === 0
      ? stringValue(",", false, false)
      : staticValue(node.arguments[0]);
    if (separator?.kind !== "string") return undefined;
    let result = stringValue("", false, false);
    for (let index = 0; index < array.elements.length; index += 1) {
      if (index > 0) result = concatenateStaticStrings(result, separator);
      result = concatenateStaticStrings(result, array.elements[index]);
      if (result === undefined) return undefined;
    }
    return Object.freeze({ ...result, constructed: true });
  }

  const executableScopes = buildExecutableScopes(syntaxTree.program, staticValue);

  function visit(node) {
    if (!isAstNode(node)) return;
    visited += 1;
    if (visited > MAX_EXECUTABLE_AST_NODES) {
      throw new RangeError("Executable syntax tree exceeds scanner limits");
    }
    const value = staticValue(node);
    if (value?.kind === "string") {
      const siblingPath = DECODED_SIBLING_PATH.test(value.value);
      decodedSiblingPath ||= siblingPath;
      if (!rawContainsLegacyName && (legacyNameEquals(value.value) || siblingPath)) {
        constructedLegacyName = true;
      }
    }
    if (
      (node.type === "CallExpression" || node.type === "OptionalCallExpression") &&
      executableCallInvokesPython(node, staticValue, executableScopes)
    ) pythonExecution = true;
    for (const [key, child] of Object.entries(node)) {
      if (key === "loc" || key === "extra" || key === "errors") continue;
      if (node.type === "TaggedTemplateExpression" && key === "quasi") {
        for (const expression of child.expressions ?? []) visit(expression);
        continue;
      }
      if (Array.isArray(child)) {
        for (const item of child) visit(item);
      } else visit(child);
    }
  }

  visit(syntaxTree.program);
  return Object.freeze({ constructedLegacyName, decodedSiblingPath, pythonExecution });
}

function executableCallInvokesPython(node, staticValue, scopes) {
  const scope = scopes.nodeScopes.get(node) ?? scopes.programScope;
  const context = executableExecutionContext(node, scopes);
  const names = executableCallNames(
    node.callee,
    staticValue,
    scopes,
    scope,
    node.start ?? Number.MAX_SAFE_INTEGER,
    context,
  );
  if (names.length === 0 || node.arguments.length === 0 || node.arguments[0]?.type === "SpreadElement") {
    return false;
  }
  const firstArgument = staticValue(node.arguments[0]);
  if (firstArgument?.kind !== "string") return false;
  return names.some((name) => DIRECT_PYTHON_CALLS.has(name)
    ? isPythonExecutable(firstArgument.value)
    : SHELL_PYTHON_CALLS.has(name) && shellCommandsInvokePython(firstArgument.value));
}

function executableCallNames(callee, staticValue, scopes, scope, position, executionContext) {
  const unwrapped = unwrapExecutableExpression(callee);
  if (unwrapped?.type === "Identifier") {
    const binding = findExecutableBinding(scope, unwrapped.name);
    if (binding !== undefined) {
      const descriptor = resolveExecutableBinding(binding, scopes, position, executionContext);
      return executableDescriptorCallNames(descriptor);
    }
    return isApprovedChildProcessCall(unwrapped.name) ? [unwrapped.name] : [];
  }
  if (unwrapped?.type !== "MemberExpression" && unwrapped?.type !== "OptionalMemberExpression") {
    return [];
  }
  if (!isApprovedChildProcessReceiver(
    unwrapped.object,
    staticValue,
    scopes,
    scope,
    position,
    executionContext,
  )) return [];
  const property = executableMemberName(unwrapped, staticValue);
  return isApprovedChildProcessCall(property)
    ? [property]
    : [];
}

function buildExecutableScopes(program, staticValue) {
  const nodeScopes = new WeakMap();
  const parents = new WeakMap();
  const executionContexts = new WeakMap();
  const functionCallAnchors = new WeakMap();
  const resolutions = new WeakMap();
  const resolving = new WeakSet();
  const pendingCalls = [];
  const pendingWrites = [];
  const captureBudget = { steps: 0 };
  const programScope = createExecutableScope(undefined, "program");
  programScope.ownerNode = program;
  const scopes = Object.freeze({
    executionContexts,
    captureBudget,
    functionCallAnchors,
    nodeScopes,
    parents,
    programScope,
    resolutions,
    resolving,
    staticValue,
  });
  let visited = 0;

  function visit(node, parentScope, reuseBlockScope = false, parentNode) {
    if (!isAstNode(node)) return;
    if (isAstNode(parentNode)) parents.set(node, parentNode);
    visited += 1;
    if (visited > MAX_EXECUTABLE_AST_NODES) {
      throw new RangeError("Executable scope syntax tree exceeds scanner limits");
    }

    if (isExecutableFunction(node)) {
      if (node.type === "FunctionDeclaration" && node.id?.type === "Identifier") {
        registerExecutableBinding(parentScope, node.id.name, {
          bindingKind: "function",
          descriptor: UNKNOWN_EXECUTABLE_BINDING,
          functionNodes: [node],
        });
      }
      const parameterScope = createExecutableScope(parentScope, "parameters", node);
      parameterScope.ownerNode = node;
      nodeScopes.set(node, parameterScope);
      if (node.computed && isAstNode(node.key)) visit(node.key, parentScope, false, node);
      for (const decorator of node.decorators ?? []) visit(decorator, parentScope, false, node);
      if (node.type === "FunctionExpression" && node.id?.type === "Identifier") {
        registerExecutableBinding(parameterScope, node.id.name, {
          bindingKind: "lexical",
          descriptor: UNKNOWN_EXECUTABLE_BINDING,
          functionNodes: [node],
        });
      }
      for (const parameter of node.params ?? []) {
        registerExecutableParameter(parameterScope, parameter);
      }
      for (const parameter of node.params ?? []) visit(parameter, parameterScope, false, node);
      const bodyScope = createExecutableScope(parameterScope, "function");
      bodyScope.ownerNode = node.body;
      if (node.body !== undefined) visit(node.body, bodyScope, node.body.type === "BlockStatement", node);
      return;
    }

    if (node.type === "CatchClause") {
      const catchScope = createExecutableScope(parentScope, "block");
      catchScope.ownerNode = node;
      nodeScopes.set(node, catchScope);
      registerExecutablePattern(catchScope, node.param, {
        bindingKind: "lexical",
        descriptor: UNKNOWN_EXECUTABLE_BINDING,
      });
      visit(node.param, catchScope, false, node);
      visit(node.body, catchScope, true, node);
      return;
    }

    let scope = parentScope;
    if ((node.type === "BlockStatement" || node.type === "StaticBlock") && !reuseBlockScope) {
      scope = createExecutableScope(parentScope, node.type === "StaticBlock" ? "static" : "block");
      scope.ownerNode = node;
    } else if (
      node.type === "ForStatement" ||
      node.type === "ForInStatement" ||
      node.type === "ForOfStatement" ||
      node.type === "SwitchStatement"
    ) {
      scope = createExecutableScope(parentScope, "block");
      scope.ownerNode = node;
    }
    nodeScopes.set(node, scope);

    if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
      pendingCalls.push({ node, scope });
    }

    if (node.type === "ImportDeclaration") {
      registerExecutableImports(scope, node);
    } else if (node.type === "VariableDeclaration") {
      const bindingScope = node.kind === "var" ? executableFunctionScope(scope) : scope;
      for (const declaration of node.declarations ?? []) {
        registerExecutableVariable(bindingScope, scope, node.kind, declaration, staticValue);
      }
    } else if (
      (node.type === "ClassDeclaration" || node.type === "TSDeclareFunction") &&
      node.id?.type === "Identifier"
    ) {
      registerExecutableBinding(scope, node.id.name, {
        bindingKind: "lexical",
        descriptor: UNKNOWN_EXECUTABLE_BINDING,
      });
    }
    if (node.type === "AssignmentExpression") {
      pendingWrites.push({
        expression: node.operator === "=" ? node.right : undefined,
        left: node.left,
        node,
        position: node.start ?? Number.MAX_SAFE_INTEGER,
        scope,
      });
    } else if (node.type === "UpdateExpression") {
      pendingWrites.push({
        expression: undefined,
        left: node.argument,
        node,
        position: node.start ?? Number.MAX_SAFE_INTEGER,
        scope,
      });
    } else if ((node.type === "ForInStatement" || node.type === "ForOfStatement") &&
               node.left?.type !== "VariableDeclaration") {
      pendingWrites.push({
        expression: undefined,
        left: node.left,
        node,
        position: node.start ?? Number.MAX_SAFE_INTEGER,
        scope,
      });
    }

    for (const [key, child] of Object.entries(node)) {
      if (key === "loc" || key === "extra" || key === "errors") continue;
      if (Array.isArray(child)) {
        for (const item of child) visit(item, scope, false, node);
      } else visit(child, scope, false, node);
    }
  }

  nodeScopes.set(program, programScope);
  for (const statement of program.body ?? []) visit(statement, programScope, false, program);
  pendingWrites.sort((left, right) => left.position - right.position);
  for (const write of pendingWrites) registerExecutableWrite(write, staticValue, scopes);
  for (const call of pendingCalls) registerExecutableCallAnchor(call, scopes);
  return scopes;
}

const UNKNOWN_EXECUTABLE_BINDING = Object.freeze({ kind: "unknown" });
const CHILD_PROCESS_RECEIVER_BINDING = Object.freeze({ kind: "receiver" });

function createExecutableScope(parent, kind, functionNode = parent?.functionNode) {
  return { bindings: new Map(), functionNode, kind, ownerNode: undefined, parent };
}

function executableFunctionScope(scope) {
  let current = scope;
  while (
    current.parent !== undefined &&
    current.kind !== "function" &&
    current.kind !== "program" &&
    current.kind !== "static"
  ) {
    current = current.parent;
  }
  return current;
}

function isExecutableFunction(node) {
  return node.type === "FunctionDeclaration" || node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression" || node.type === "ObjectMethod" ||
    node.type === "ClassMethod" || node.type === "ClassPrivateMethod";
}

function registerExecutableImports(scope, declaration) {
  const childProcessValueImport = declaration.importKind !== "type" &&
    isChildProcessModule(declaration.source?.value);
  for (const specifier of declaration.specifiers ?? []) {
    let descriptor = UNKNOWN_EXECUTABLE_BINDING;
    if (childProcessValueImport && specifier.importKind !== "type") {
      if (specifier.type === "ImportNamespaceSpecifier" || specifier.type === "ImportDefaultSpecifier") {
        descriptor = CHILD_PROCESS_RECEIVER_BINDING;
      } else if (specifier.type === "ImportSpecifier") {
        const imported = specifier.imported?.type === "Identifier"
          ? specifier.imported.name
          : specifier.imported?.value;
        if (isApprovedChildProcessCall(imported)) descriptor = executableCallBinding(imported);
      }
    }
    registerExecutableBinding(scope, specifier.local.name, { bindingKind: "lexical", descriptor });
  }
}

function registerExecutableVariable(bindingScope, evaluationScope, declarationKind, declaration, staticValue) {
  const constant = declarationKind === "const" && declaration.declare !== true;
  const initializerPosition = declaration.init?.start ?? declaration.start ?? Number.MAX_SAFE_INTEGER;
  const fallbackBinding = declarationKind === "var" && bindingScope.parent?.kind === "parameters"
    ? bindingScope.parent.bindings
    : undefined;
  if (declaration.id?.type === "ObjectPattern") {
    for (const property of declaration.id.properties ?? []) {
      if (property.type !== "ObjectProperty") {
        registerExecutablePattern(bindingScope, property.argument, {
          bindingKind: declarationKind,
          descriptor: UNKNOWN_EXECUTABLE_BINDING,
        });
        continue;
      }
      const propertyName = property.computed
        ? staticValue(property.key)?.value
        : property.key?.type === "Identifier"
          ? property.key.name
          : property.key?.type === "StringLiteral"
            ? property.key.value
            : undefined;
      const target = property.value?.type === "AssignmentPattern" ? property.value.left : property.value;
      if (target?.type === "Identifier") {
        registerExecutableBinding(bindingScope, target.name, {
          bindingKind: declarationKind,
          constant,
          fallbackBinding: fallbackBinding?.get(target.name),
          functionNodes: executableInitializerFunctions(declaration.init),
          initializations: isAstNode(declaration.init)
            ? [{
              expression: declaration.init,
              position: initializerPosition,
              propertyName,
              scope: evaluationScope,
            }]
            : [],
        });
      } else {
        registerExecutablePattern(bindingScope, target, {
          bindingKind: declarationKind,
          descriptor: UNKNOWN_EXECUTABLE_BINDING,
        });
      }
    }
    return;
  }
  if (declaration.id?.type === "Identifier") {
    registerExecutableBinding(bindingScope, declaration.id.name, {
      bindingKind: declarationKind,
      constant,
      fallbackBinding: fallbackBinding?.get(declaration.id.name),
      functionNodes: executableInitializerFunctions(declaration.init),
      initializations: isAstNode(declaration.init)
        ? [{
          expression: declaration.init,
          position: initializerPosition,
          scope: evaluationScope,
        }]
        : [],
    });
    return;
  }
  registerExecutablePattern(bindingScope, declaration.id, {
    bindingKind: declarationKind,
    descriptor: UNKNOWN_EXECUTABLE_BINDING,
  });
}

function executableInitializerFunctions(initializer) {
  const unwrapped = unwrapExecutableExpression(initializer);
  return unwrapped?.type === "FunctionExpression" || unwrapped?.type === "ArrowFunctionExpression"
    ? [unwrapped]
    : [];
}

function registerExecutableParameter(scope, parameter) {
  if (parameter?.type === "AssignmentPattern" && parameter.left?.type === "Identifier") {
    registerExecutableBinding(scope, parameter.left.name, {
      bindingKind: "parameter",
      initializations: [{
        expression: parameter.right,
        position: parameter.right.start ?? parameter.start ?? 0,
        scope,
      }],
    });
    return;
  }
  registerExecutablePattern(scope, parameter, {
    bindingKind: "parameter",
    descriptor: UNKNOWN_EXECUTABLE_BINDING,
  });
}

function registerExecutablePattern(scope, pattern, record) {
  if (!isAstNode(pattern)) return;
  if (pattern.type === "Identifier") {
    registerExecutableBinding(scope, pattern.name, record);
  } else if (pattern.type === "AssignmentPattern") {
    registerExecutablePattern(scope, pattern.left, record);
  } else if (pattern.type === "RestElement") {
    registerExecutablePattern(scope, pattern.argument, record);
  } else if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements ?? []) registerExecutablePattern(scope, element, record);
  } else if (pattern.type === "ObjectPattern") {
    for (const property of pattern.properties ?? []) {
      registerExecutablePattern(scope, property.type === "RestElement" ? property.argument : property.value, record);
    }
  }
}

function registerExecutableBinding(scope, name, record) {
  const existing = scope.bindings.get(name);
  if (existing !== undefined) {
    if (canMergeExecutableBindings(existing.bindingKind, record.bindingKind)) {
      const functionMerge = existing.bindingKind === "function" || record.bindingKind === "function";
      existing.bindingKind = "var-function";
      existing.constant = false;
      existing.initializations.push(...(record.initializations ?? []));
      existing.functionNodes.push(...(record.functionNodes ?? []));
      if (
        existing.initializations.length + existing.writes.length > MAX_EXECUTABLE_BINDING_EVENTS ||
        existing.functionNodes.length > MAX_EXECUTABLE_BINDING_EVENTS
      ) {
        throw new RangeError("Executable binding events exceed scanner limits");
      }
      if (functionMerge) {
        existing.descriptor = UNKNOWN_EXECUTABLE_BINDING;
        existing.fallbackBinding = undefined;
      }
      return;
    }
    scope.bindings.set(name, {
      bindingKind: "invalid",
      descriptor: UNKNOWN_EXECUTABLE_BINDING,
      initializations: [],
      name,
      scope,
      writes: [],
      functionNodes: [],
    });
    return scope.bindings.get(name);
  }
  const binding = {
    ...record,
    functionNodes: record.functionNodes ?? [],
    initializations: record.initializations ?? [],
    name,
    scope,
    writes: [],
  };
  if (binding.functionNodes.length > MAX_EXECUTABLE_BINDING_EVENTS) {
    throw new RangeError("Executable binding functions exceed scanner limits");
  }
  scope.bindings.set(name, binding);
  return binding;
}

function canMergeExecutableBindings(left, right) {
  const mergeable = new Set(["function", "var", "var-function"]);
  return mergeable.has(left) && mergeable.has(right);
}

function registerExecutableCallAnchor(call, scopes) {
  const callee = unwrapExecutableExpression(call.node.callee);
  if (callee?.type !== "Identifier") return;
  const binding = findExecutableBinding(call.scope, callee.name);
  if (binding === undefined) return;
  for (const functionNode of executableBindingFunctionNodes(
    binding,
    scopes,
    call.node.start ?? Number.MAX_SAFE_INTEGER,
    new Set(),
  )) {
    let anchors = scopes.functionCallAnchors.get(functionNode);
    if (anchors === undefined) {
      anchors = [];
      scopes.functionCallAnchors.set(functionNode, anchors);
    }
    anchors.push(call.node);
    if (anchors.length > MAX_EXECUTABLE_BINDING_EVENTS) {
      throw new RangeError("Executable function call anchors exceed scanner limits");
    }
  }
}

function executableBindingFunctionNodes(binding, scopes, position, seen) {
  if (seen.has(binding)) return [];
  const nextSeen = new Set(seen);
  nextSeen.add(binding);
  if (nextSeen.size > MAX_EXECUTABLE_CONTROL_PATH) {
    throw new RangeError("Executable function alias depth exceeds scanner limits");
  }
  const functionNodes = [...(binding.functionNodes ?? [])];
  if (binding.constant && binding.writes.length === 0) {
    for (const initialization of binding.initializations) {
      if (initialization.position >= position) continue;
      const initializer = unwrapExecutableExpression(initialization.expression);
      if (initializer?.type !== "Identifier") continue;
      const target = findExecutableBinding(initialization.scope, initializer.name);
      if (target === undefined) continue;
      functionNodes.push(...executableBindingFunctionNodes(target, scopes, position, nextSeen));
      if (functionNodes.length > MAX_EXECUTABLE_BINDING_EVENTS) {
        throw new RangeError("Executable function aliases exceed scanner limits");
      }
    }
  }
  return [...new Set(functionNodes)];
}

function registerExecutableWrite(write, staticValue, scopes) {
  const context = executableExecutionContext(write.node, scopes);
  const targets = executableAssignedTargets(write.left, staticValue);
  for (const target of targets) {
    const binding = findExecutableBinding(write.scope, target.name);
    if (binding === undefined) continue;
    binding.writes.push(Object.freeze({
      controlPath: context.controlPath,
      deferredNode: context.deferredNode,
      executionRegion: context.region,
      expression: write.expression,
      node: write.node,
      position: write.position,
      propertyName: target.propertyName,
      scope: write.scope,
      unconditional: context.unconditional,
    }));
    if (binding.initializations.length + binding.writes.length > MAX_EXECUTABLE_BINDING_EVENTS) {
      throw new RangeError("Executable binding events exceed scanner limits");
    }
  }
}

function executableAssignedTargets(pattern, staticValue, propertyName) {
  if (!isAstNode(pattern)) return [];
  if (pattern.type === "Identifier") return [{ name: pattern.name, propertyName }];
  if (pattern.type === "AssignmentPattern" || pattern.type === "RestElement") {
    return executableAssignedTargets(
      pattern.type === "AssignmentPattern" ? pattern.left : pattern.argument,
      staticValue,
      propertyName,
    );
  }
  if (pattern.type === "ArrayPattern") {
    return pattern.elements.flatMap((element) => executableAssignedTargets(element, staticValue));
  }
  if (pattern.type === "ObjectPattern") {
    return pattern.properties.flatMap((property) => {
      if (property.type === "RestElement") {
        return executableAssignedTargets(property.argument, staticValue);
      }
      const assignedProperty = property.computed
        ? staticValue(property.key)?.value
        : property.key?.type === "Identifier"
          ? property.key.name
          : property.key?.type === "StringLiteral"
            ? property.key.value
            : undefined;
      return executableAssignedTargets(property.value, staticValue, assignedProperty);
    });
  }
  return [];
}

function executableExecutionContext(node, scopes) {
  const cached = scopes.executionContexts.get(node);
  if (cached !== undefined) return cached;
  let child = node;
  let current = node;
  const controlPath = [];
  let deferredNode;
  let region = scopes.programScope;
  while (isAstNode(current)) {
    const parent = scopes.parents.get(current);
    if (!isAstNode(parent)) break;
    if (parent.type === "Program") {
      region = parent;
      break;
    }
    if (isExecutableFunction(parent)) {
      const enclosingKeyOrDecorator = (parent.computed && child === parent.key) ||
        (parent.decorators ?? []).includes(child);
      if (enclosingKeyOrDecorator) {
        child = parent;
        current = parent;
        continue;
      }
      region = current === parent.body ? current : parent;
      deferredNode = parent;
      break;
    }
    if (!parent.static && (
      parent.type === "ClassProperty" ||
      parent.type === "ClassPrivateProperty" ||
      parent.type === "PropertyDefinition" ||
      parent.type === "ClassAccessorProperty"
    )) {
      if ((parent.computed && child === parent.key) || (parent.decorators ?? []).includes(child)) {
        child = parent;
        current = parent;
        continue;
      }
      region = parent;
      deferredNode = parent;
      break;
    }
    const guard = executableControlGuard(parent, child);
    if (guard !== undefined) controlPath.push(guard);
    child = parent;
    current = parent;
  }
  controlPath.reverse();
  if (controlPath.length > MAX_EXECUTABLE_CONTROL_PATH) {
    throw new RangeError("Executable control path exceeds scanner limits");
  }
  const context = Object.freeze({
    controlPath: Object.freeze(controlPath),
    deferredNode,
    region,
    unconditional: controlPath.length === 0,
  });
  scopes.executionContexts.set(node, context);
  return context;
}

function executableControlGuard(parent, child) {
  if (parent.type === "LogicalExpression" && child !== parent.left) return parent.right;
  if (parent.type === "ConditionalExpression" && child !== parent.test) return child;
  if (parent.type === "AssignmentPattern" && child === parent.right) return parent;
  if (parent.type === "IfStatement" && child !== parent.test) return child;
  if (parent.type === "ForStatement") {
    if (child === parent.body || child === parent.update) return child;
    return undefined;
  }
  if (parent.type === "ForInStatement" || parent.type === "ForOfStatement") {
    return child === parent.right ? undefined : child;
  }
  if (parent.type === "WhileStatement" || parent.type === "DoWhileStatement") {
    return child === parent.body ? parent.body : undefined;
  }
  if (parent.type === "SwitchCase") return parent;
  if (parent.type === "TryStatement") return child;
  if (parent.type === "CatchClause") return parent;
  if (parent.type === "OptionalCallExpression" && child !== parent.callee) return parent;
  if (parent.type === "OptionalMemberExpression" && parent.computed && child === parent.property) return parent;
  return undefined;
}

function findExecutableBinding(scope, name) {
  let current = scope;
  while (current !== undefined) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) return binding;
    current = current.parent;
  }
  return undefined;
}

function resolveExecutableBinding(binding, scopes, position, executionContext) {
  const cacheable = binding.descriptor !== undefined && binding.initializations.length === 0 &&
    binding.writes.length === 0 && binding.fallbackBinding === undefined;
  const cached = cacheable ? scopes.resolutions.get(binding) : undefined;
  if (cached !== undefined) return cached;
  if (scopes.resolving.has(binding)) return UNKNOWN_EXECUTABLE_BINDING;
  scopes.resolving.add(binding);
  const descriptor = resolveExecutableBindingState(
    binding,
    scopes,
    position,
    executionContext,
    new Set(),
  );
  scopes.resolving.delete(binding);
  if (cacheable) scopes.resolutions.set(binding, descriptor);
  return descriptor;
}

function resolveExecutableBindingState(binding, scopes, position, executionContext, capturePath) {
  const { latestDominating, optional } = executableBindingEvents(
    binding,
    scopes,
    position,
    executionContext,
  );
  let descriptor = binding.descriptor ?? UNKNOWN_EXECUTABLE_BINDING;
  if (latestDominating !== undefined) {
    descriptor = executableBindingEventDescriptor(latestDominating, scopes);
  } else {
    const captured = executionContext.deferredNode === undefined ? [] : executableCapturedBindingDescriptors(
      binding,
      scopes,
      executionContext,
      capturePath,
    );
    if (captured.length > 0) {
      descriptor = unionExecutableBindings(captured);
    } else if (binding.fallbackBinding !== undefined) {
      descriptor = resolveExecutableBinding(binding.fallbackBinding, scopes, position, executionContext);
    }
  }
  const alternatives = [descriptor];
  for (const event of optional) {
    if (latestDominating !== undefined && event.position <= latestDominating.position) continue;
    alternatives.push(executableBindingEventDescriptor(event, scopes));
  }
  descriptor = unionExecutableBindings(alternatives);
  return descriptor;
}

function executableCapturedBindingDescriptors(binding, scopes, executionContext, capturePath) {
  const deferredNode = executionContext.deferredNode;
  if (!isAstNode(deferredNode) || capturePath.has(deferredNode)) return [];
  if (isExecutableFunction(deferredNode) && binding.scope.functionNode === deferredNode) return [];
  const nextCapturePath = new Set(capturePath);
  nextCapturePath.add(deferredNode);
  if (nextCapturePath.size > MAX_EXECUTABLE_CONTROL_PATH) {
    throw new RangeError("Executable closure anchor depth exceeds scanner limits");
  }

  const callAnchors = isExecutableFunction(deferredNode)
    ? (scopes.functionCallAnchors.get(deferredNode) ?? []).filter((anchor) => {
      const context = executableExecutionContext(anchor, scopes);
      return context.region !== executionContext.region;
    })
    : [];
  const anchors = callAnchors.length > 0 ? callAnchors : [deferredNode];
  let descriptor = UNKNOWN_EXECUTABLE_BINDING;
  for (const anchor of anchors) {
    scopes.captureBudget.steps += 1;
    if (scopes.captureBudget.steps > MAX_EXECUTABLE_AST_NODES) {
      throw new RangeError("Executable closure analysis exceeds scanner limits");
    }
    const context = executableExecutionContext(anchor, scopes);
    descriptor = unionExecutableBindings([descriptor, resolveExecutableBindingState(
      binding,
      scopes,
      anchor.start ?? Number.MAX_SAFE_INTEGER,
      context,
      nextCapturePath,
    )]);
  }
  if (callAnchors.length === 0) {
    const definitionContext = executableExecutionContext(deferredNode, scopes);
    descriptor = unionExecutableBindings([descriptor, resolveExecutableBindingState(
      binding,
      scopes,
      Number.MAX_SAFE_INTEGER,
      definitionContext,
      nextCapturePath,
    )]);
  }
  return [descriptor];
}

function executableBindingEvents(binding, scopes, position, executionContext) {
  let latestDominating;
  const backedge = [];
  const optional = [];
  const consider = (event, parameterInitialization = false) => {
    const sameRegion = event.executionRegion === executionContext.region;
    const sharedPersistentLoops = sameRegion
      ? executableControlPathSharedLoops(event.controlPath, executionContext.controlPath, scopes)
        .filter((loop) => executableBindingPersistsAcrossLoop(binding, loop, scopes))
      : [];
    const backedgePossible = sharedPersistentLoops.some((loop) =>
      executableEventCanReachLoopBackedge(event, loop, scopes));
    if (!executableControlPathsCompatible(event.controlPath, executionContext.controlPath, scopes)) {
      if (backedgePossible) backedge.push(event);
      return;
    }
    if (event.position >= position) {
      if (backedgePossible) backedge.push(event);
      return;
    }
    const dominates = parameterInitialization ||
      ((sameRegion || binding.constant) && executableControlPathPrefix(
        event.controlPath,
        executionContext.controlPath,
      ));
    if (dominates) {
      if (latestDominating === undefined || event.position > latestDominating.position) {
        latestDominating = event;
      }
    } else if (sameRegion) {
      optional.push(event);
      if (optional.length > MAX_EXECUTABLE_BINDING_ALTERNATIVES) {
        throw new RangeError("Executable binding alternatives exceed scanner limits");
      }
    }
  };
  for (const initialization of binding.initializations) {
    const context = executableExecutionContext(initialization.expression, scopes);
    consider({
      ...initialization,
      controlPath: context.controlPath,
      deferredNode: context.deferredNode,
      executionRegion: context.region,
    }, binding.bindingKind === "parameter");
  }
  if (!binding.constant) {
    for (const write of binding.writes) consider(write);
  }
  const repeatedDominatingWrite = latestDominating !== undefined &&
    executableControlPathSharedLoops(
      latestDominating.controlPath,
      executionContext.controlPath,
      scopes,
    ).some((loop) => executableBindingPersistsAcrossLoop(binding, loop, scopes));
  if (!repeatedDominatingWrite) optional.push(...backedge);
  if (optional.length > MAX_EXECUTABLE_BINDING_ALTERNATIVES) {
    throw new RangeError("Executable binding alternatives exceed scanner limits");
  }
  return Object.freeze({ latestDominating, optional: Object.freeze(optional) });
}

function executableControlPathPrefix(prefix, value) {
  if (prefix.length > value.length) return false;
  return prefix.every((guard, index) => guard === value[index]);
}

function executableControlPathsCompatible(left, right, scopes) {
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) index += 1;
  if (index === left.length || index === right.length) return true;
  const leftGuard = left[index];
  const rightGuard = right[index];
  const leftParent = scopes.parents.get(leftGuard);
  const rightParent = scopes.parents.get(rightGuard);
  if (leftParent === rightParent && (
    leftParent?.type === "IfStatement" || leftParent?.type === "ConditionalExpression"
  )) return false;
  if (
    leftGuard?.type === "SwitchCase" &&
    rightGuard?.type === "SwitchCase" &&
    leftParent === rightParent &&
    leftParent?.type === "SwitchStatement"
  ) {
    const leftIndex = leftParent.cases.indexOf(leftGuard);
    const rightIndex = leftParent.cases.indexOf(rightGuard);
    if (leftIndex < 0 || rightIndex < 0 || leftIndex > rightIndex) return false;
    for (let caseIndex = leftIndex; caseIndex < rightIndex; caseIndex += 1) {
      if (executableSwitchCaseTerminates(leftParent.cases[caseIndex])) return false;
    }
  }
  return true;
}

function executableSwitchCaseTerminates(switchCase) {
  const statements = switchCase?.consequent ?? [];
  const last = statements.at(-1);
  return executableStatementTerminates(last, 0);
}

function executableStatementTerminates(statement, depth) {
  if (!isAstNode(statement) || depth > 32) return false;
  if (
    statement.type === "BreakStatement" || statement.type === "ContinueStatement" ||
    statement.type === "ReturnStatement" || statement.type === "ThrowStatement"
  ) return true;
  if (statement.type === "BlockStatement") {
    return executableStatementTerminates(statement.body?.at(-1), depth + 1);
  }
  if (statement.type === "IfStatement" && statement.alternate !== null) {
    return executableStatementTerminates(statement.consequent, depth + 1) &&
      executableStatementTerminates(statement.alternate, depth + 1);
  }
  return false;
}

function executableControlPathSharedLoops(left, right, scopes) {
  const leftLoops = new Set();
  for (const guard of left) {
    const parent = scopes.parents.get(guard);
    if (isExecutableLoop(parent)) leftLoops.add(parent);
  }
  const shared = [];
  for (const guard of right) {
    const parent = scopes.parents.get(guard);
    if (leftLoops.has(parent) && !shared.includes(parent)) shared.push(parent);
  }
  return shared;
}

function executableBindingPersistsAcrossLoop(binding, loop, scopes) {
  let owner = binding.scope.ownerNode;
  if (!isAstNode(owner) || owner === loop) return true;
  while (isAstNode(owner)) {
    owner = scopes.parents.get(owner);
    if (owner === loop) return false;
  }
  return true;
}

function executableEventCanReachLoopBackedge(event, loop, scopes) {
  let current = event.node ?? event.expression;
  let completion = executableCompletion({ normal: true });
  let visited = 0;
  while (isAstNode(current) && current !== loop) {
    visited += 1;
    if (visited > MAX_EXECUTABLE_CONTROL_PATH * 4) {
      throw new RangeError("Executable loop path exceeds scanner limits");
    }
    completion = executableReleaseCompletionTarget(completion, current);
    const parent = scopes.parents.get(current);
    if (!isAstNode(parent)) return false;
    const statements = parent.type === "BlockStatement"
      ? parent.body
      : parent.type === "SwitchCase"
        ? parent.consequent
        : undefined;
    if (statements !== undefined) {
      const index = statements.indexOf(current);
      if (index >= 0) {
        for (let statementIndex = index + 1; statementIndex < statements.length; statementIndex += 1) {
          completion = executableSequenceCompletions(
            completion,
            executableStatementCompletion(statements[statementIndex], loop, scopes, 0),
          );
        }
      }
    }
    if (parent.type === "TryStatement" && current !== parent.finalizer && parent.finalizer !== null) {
      completion = executableOverrideCompletion(
        completion,
        executableStatementCompletion(parent.finalizer, loop, scopes, 0),
      );
    }
    current = parent;
  }
  return current === loop && (completion.normal || completion.backedge);
}

function executableStatementCompletion(statement, loop, scopes, depth) {
  if (!isAstNode(statement) || depth > 32) {
    return executableCompletion({ normal: true });
  }
  if (statement.type === "ReturnStatement") return executableCompletion({ exit: true });
  if (statement.type === "ThrowStatement") {
    return executableCompletion(executableThrowEscapesLoop(statement, loop, scopes)
      ? { exit: true }
      : { normal: true });
  }
  if (statement.type === "BreakStatement") {
    if (executableBreakExitsLoop(statement, loop, scopes)) {
      return executableCompletion({ exit: true });
    }
    const target = executableBreakTarget(statement, scopes);
    return isAstNode(target)
      ? executableCompletion({ breakTargets: [target] })
      : executableCompletion({ normal: true });
  }
  if (statement.type === "ContinueStatement") {
    const target = executableContinueTarget(statement, scopes);
    if (!isAstNode(target)) return executableCompletion({ normal: true });
    if (executableContinueTargetsLoop(target, loop)) {
      return executableCompletion({ backedge: true });
    }
    return executableTargetContainsLoop(target, loop, scopes)
      ? executableCompletion({ exit: true })
      : executableCompletion({ continueTargets: [target] });
  }
  if (statement.type === "BlockStatement") {
    let completion = executableCompletion({ normal: true });
    for (const child of statement.body ?? []) {
      completion = executableSequenceCompletions(
        completion,
        executableStatementCompletion(child, loop, scopes, depth + 1),
      );
    }
    return completion;
  }
  if (statement.type === "IfStatement") {
    return executableUnionCompletions(
      executableStatementCompletion(statement.consequent, loop, scopes, depth + 1),
      statement.alternate === null
        ? executableCompletion({ normal: true })
        : executableStatementCompletion(statement.alternate, loop, scopes, depth + 1),
    );
  }
  if (statement.type === "TryStatement") {
    let completion = executableStatementCompletion(statement.block, loop, scopes, depth + 1);
    if (statement.handler !== null) {
      completion = executableUnionCompletions(
        completion,
        executableStatementCompletion(statement.handler.body, loop, scopes, depth + 1),
      );
    }
    return statement.finalizer === null
      ? completion
      : executableOverrideCompletion(
        completion,
        executableStatementCompletion(statement.finalizer, loop, scopes, depth + 1),
      );
  }
  if (statement.type === "LabeledStatement") {
    return executableReleaseCompletionTarget(
      executableStatementCompletion(statement.body, loop, scopes, depth + 1),
      statement,
    );
  }
  if (isExecutableLoop(statement)) {
    const bodyCompletion = executableStatementCompletion(statement.body, loop, scopes, depth + 1);
    const condition = executableLoopStaticCondition(statement);
    const infinite = condition === true;
    const matchingBreaks = bodyCompletion.breakTargets.filter((target) =>
      executableTargetControlsLoop(target, statement));
    const matchingContinues = bodyCompletion.continueTargets.filter((target) =>
      executableTargetControlsLoop(target, statement));
    const resolvedBody = executableCompletion({
      backedge: bodyCompletion.backedge,
      breakTargets: bodyCompletion.breakTargets.filter((target) =>
        !matchingBreaks.includes(target)),
      continueTargets: bodyCompletion.continueTargets.filter((target) =>
        !matchingContinues.includes(target)),
      exit: bodyCompletion.exit,
      normal: matchingBreaks.length > 0 || (!infinite && (
        bodyCompletion.normal || matchingContinues.length > 0
      )),
    });
    const mustEnter = statement.type === "DoWhileStatement" || infinite;
    const cannotEnter = statement.type !== "DoWhileStatement" && condition === false;
    if (cannotEnter) return executableCompletion({ normal: true });
    return mustEnter
      ? resolvedBody
      : executableUnionCompletions(executableCompletion({ normal: true }), resolvedBody);
  }
  if (statement.type === "SwitchStatement") {
    const cases = statement.cases ?? [];
    let fallthrough = executableCompletion({ normal: true });
    const entries = [];
    for (let caseIndex = cases.length - 1; caseIndex >= 0; caseIndex -= 1) {
      const switchCase = cases[caseIndex];
      let caseCompletion = executableCompletion({ normal: true });
      for (const child of switchCase.consequent ?? []) {
        caseCompletion = executableSequenceCompletions(
          caseCompletion,
          executableStatementCompletion(child, loop, scopes, depth + 1),
        );
      }
      const entry = executableSequenceCompletions(caseCompletion, fallthrough);
      entries.push(entry);
      fallthrough = entry;
    }
    let completion = cases.some((switchCase) => switchCase.test === null)
      ? executableCompletion({})
      : executableCompletion({ normal: true });
    for (const entry of entries) completion = executableUnionCompletions(completion, entry);
    return executableReleaseCompletionTarget(completion, statement);
  }
  return executableCompletion({ normal: true });
}

function executableLoopStaticCondition(statement) {
  if (statement.type === "ForStatement" && statement.test === null) return true;
  if (
    statement.type !== "ForStatement" && statement.type !== "WhileStatement" &&
    statement.type !== "DoWhileStatement"
  ) return undefined;
  return executableStaticBoolean(statement.test);
}

function executableStaticBoolean(expression) {
  if (expression?.type === "BooleanLiteral") return expression.value;
  if (expression?.type === "NumericLiteral") return Boolean(expression.value);
  if (expression?.type === "StringLiteral") return expression.value.length > 0;
  if (expression?.type === "NullLiteral") return false;
  if (expression?.type === "BigIntLiteral") return expression.value !== "0";
  if (expression?.type === "TemplateLiteral" && expression.expressions.length === 0) {
    const value = expression.quasis[0]?.value?.cooked ?? expression.quasis[0]?.value?.raw;
    return typeof value === "string" ? value.length > 0 : undefined;
  }
  if (
    expression?.type === "ObjectExpression" || expression?.type === "ArrayExpression" ||
    expression?.type === "RegExpLiteral" || expression?.type === "FunctionExpression" ||
    expression?.type === "ArrowFunctionExpression" || expression?.type === "ClassExpression" ||
    expression?.type === "NewExpression"
  ) return true;
  if (expression?.type === "UnaryExpression") {
    if (expression.operator === "!") {
      const argument = executableStaticBoolean(expression.argument);
      return argument === undefined ? undefined : !argument;
    }
    if (expression.operator === "void") return false;
    if (
      (expression.operator === "+" || expression.operator === "-") &&
      expression.argument?.type === "NumericLiteral"
    ) {
      const value = expression.operator === "-"
        ? -expression.argument.value
        : +expression.argument.value;
      return Boolean(value);
    }
    if (expression.operator === "-" && expression.argument?.type === "BigIntLiteral") {
      return expression.argument.value !== "0";
    }
    if (expression.operator === "typeof") return true;
  }
  return undefined;
}

function executableTargetControlsLoop(target, loop) {
  if (target === loop) return true;
  let body = target?.type === "LabeledStatement" ? target.body : undefined;
  let visited = 0;
  while (body?.type === "LabeledStatement") {
    visited += 1;
    if (visited > MAX_EXECUTABLE_CONTROL_PATH) return false;
    body = body.body;
  }
  return body === loop;
}

function executableCompletion({
  backedge = false,
  breakTargets = [],
  continueTargets = [],
  exit = false,
  normal = false,
}) {
  const uniqueBreakTargets = [...new Set(breakTargets)];
  const uniqueContinueTargets = [...new Set(continueTargets)];
  if (uniqueBreakTargets.length + uniqueContinueTargets.length > MAX_EXECUTABLE_BINDING_ALTERNATIVES) {
    throw new RangeError("Executable completion alternatives exceed scanner limits");
  }
  return Object.freeze({
    backedge,
    breakTargets: Object.freeze(uniqueBreakTargets),
    continueTargets: Object.freeze(uniqueContinueTargets),
    exit,
    normal,
  });
}

function executableSequenceCompletions(first, second) {
  return executableCompletion({
    backedge: first.backedge || (first.normal && second.backedge),
    breakTargets: [...first.breakTargets, ...(first.normal ? second.breakTargets : [])],
    continueTargets: [...first.continueTargets, ...(first.normal ? second.continueTargets : [])],
    exit: first.exit || (first.normal && second.exit),
    normal: first.normal && second.normal,
  });
}

function executableUnionCompletions(left, right) {
  return executableCompletion({
    backedge: left.backedge || right.backedge,
    breakTargets: [...left.breakTargets, ...right.breakTargets],
    continueTargets: [...left.continueTargets, ...right.continueTargets],
    exit: left.exit || right.exit,
    normal: left.normal || right.normal,
  });
}

function executableOverrideCompletion(prior, finalizer) {
  return executableCompletion({
    backedge: finalizer.backedge || (finalizer.normal && prior.backedge),
    breakTargets: [...finalizer.breakTargets, ...(finalizer.normal ? prior.breakTargets : [])],
    continueTargets: [
      ...finalizer.continueTargets,
      ...(finalizer.normal ? prior.continueTargets : []),
    ],
    exit: finalizer.exit || (finalizer.normal && prior.exit),
    normal: finalizer.normal && prior.normal,
  });
}

function executableReleaseCompletionTarget(completion, target) {
  const matchingBreak = completion.breakTargets.includes(target);
  const matchingContinue = completion.continueTargets.includes(target);
  if (!matchingBreak && !matchingContinue) return completion;
  return executableCompletion({
    backedge: completion.backedge,
    breakTargets: completion.breakTargets.filter((candidate) => candidate !== target),
    continueTargets: completion.continueTargets.filter((candidate) => candidate !== target),
    exit: completion.exit,
    normal: true,
  });
}

function executableBreakExitsLoop(statement, loop, scopes) {
  const target = executableBreakTarget(statement, scopes);
  return executableTargetContainsLoop(target, loop, scopes);
}

function executableTargetContainsLoop(target, loop, scopes) {
  if (!isAstNode(target)) return false;
  if (target === loop) return true;
  let current = loop;
  let visited = 0;
  while (isAstNode(current)) {
    visited += 1;
    if (visited > MAX_EXECUTABLE_CONTROL_PATH * 4) return false;
    current = scopes.parents.get(current);
    if (current === target) return true;
  }
  return false;
}

function executableContinueTargetsLoop(target, loop) {
  let current = target?.type === "LabeledStatement" ? target.body : target;
  let visited = 0;
  while (current?.type === "LabeledStatement") {
    visited += 1;
    if (visited > MAX_EXECUTABLE_CONTROL_PATH) return false;
    current = current.body;
  }
  return current === loop;
}

function executableThrowEscapesLoop(statement, loop, scopes) {
  let child = statement;
  let current = statement;
  let visited = 0;
  while (isAstNode(current) && current !== loop) {
    visited += 1;
    if (visited > MAX_EXECUTABLE_CONTROL_PATH * 4) return true;
    const parent = scopes.parents.get(current);
    if (!isAstNode(parent)) return true;
    if (parent.type === "TryStatement" && child === parent.block && parent.handler !== null) return false;
    child = parent;
    current = parent;
  }
  return true;
}

function executableBreakTarget(statement, scopes) {
  const label = statement.label?.name;
  let current = statement;
  let visited = 0;
  while (isAstNode(current)) {
    visited += 1;
    if (visited > MAX_EXECUTABLE_CONTROL_PATH * 4) return undefined;
    current = scopes.parents.get(current);
    if (label !== undefined) {
      if (current?.type === "LabeledStatement" && current.label?.name === label) return current;
      continue;
    }
    if (isExecutableLoop(current) || current?.type === "SwitchStatement") return current;
  }
  return undefined;
}

function executableContinueTarget(statement, scopes) {
  const label = statement.label?.name;
  let current = statement;
  let visited = 0;
  while (isAstNode(current)) {
    visited += 1;
    if (visited > MAX_EXECUTABLE_CONTROL_PATH * 4) return undefined;
    current = scopes.parents.get(current);
    if (label !== undefined) {
      if (current?.type === "LabeledStatement" && current.label?.name === label) return current;
      continue;
    }
    if (isExecutableLoop(current)) return current;
  }
  return undefined;
}

function isExecutableLoop(node) {
  return node?.type === "ForStatement" || node?.type === "ForInStatement" ||
    node?.type === "ForOfStatement" || node?.type === "WhileStatement" ||
    node?.type === "DoWhileStatement";
}

function executableBindingEventDescriptor(event, scopes) {
  if (!isAstNode(event.expression)) return UNKNOWN_EXECUTABLE_BINDING;
  if (event.propertyName !== undefined) {
    return isApprovedChildProcessReceiver(
      event.expression,
      scopes.staticValue,
      scopes,
      event.scope,
      event.position,
      Object.freeze({
        controlPath: event.controlPath,
        deferredNode: event.deferredNode,
        region: event.executionRegion,
      }),
    ) && isApprovedChildProcessCall(event.propertyName)
      ? executableCallBinding(event.propertyName)
      : UNKNOWN_EXECUTABLE_BINDING;
  }
  return executableExpressionBinding(
    event.expression,
    scopes,
    event.scope,
    event.position,
    Object.freeze({
      controlPath: event.controlPath,
      deferredNode: event.deferredNode,
      region: event.executionRegion,
    }),
  );
}

function executableExpressionBinding(expression, scopes, scope, position, executionContext) {
  const unwrapped = unwrapExecutableExpression(expression);
  if (isChildProcessModuleExpression(unwrapped, scopes.staticValue, scopes, scope)) {
    return CHILD_PROCESS_RECEIVER_BINDING;
  }
  if (unwrapped?.type === "Identifier") {
    const binding = findExecutableBinding(scope, unwrapped.name);
    if (binding !== undefined) return resolveExecutableBinding(binding, scopes, position, executionContext);
    if (CONVENTIONAL_CHILD_PROCESS_RECEIVERS.includes(unwrapped.name)) return CHILD_PROCESS_RECEIVER_BINDING;
    return isApprovedChildProcessCall(unwrapped.name)
      ? executableCallBinding(unwrapped.name)
      : UNKNOWN_EXECUTABLE_BINDING;
  }
  if (unwrapped?.type === "MemberExpression" || unwrapped?.type === "OptionalMemberExpression") {
    const property = executableMemberName(unwrapped, scopes.staticValue);
    if (isApprovedChildProcessReceiver(
      unwrapped.object,
      scopes.staticValue,
      scopes,
      scope,
      position,
      executionContext,
    ) &&
        isApprovedChildProcessCall(property)) {
      return executableCallBinding(property);
    }
  }
  return UNKNOWN_EXECUTABLE_BINDING;
}

function isApprovedChildProcessReceiver(receiver, staticValue, scopes, scope, position, executionContext) {
  const unwrapped = unwrapExecutableExpression(receiver);
  if (unwrapped?.type === "Identifier") {
    const binding = findExecutableBinding(scope, unwrapped.name);
    if (binding !== undefined) {
      return executableDescriptorHasReceiver(
        resolveExecutableBinding(binding, scopes, position, executionContext),
      );
    }
    return CONVENTIONAL_CHILD_PROCESS_RECEIVERS.includes(unwrapped.name);
  }
  return isChildProcessModuleExpression(unwrapped, staticValue, scopes, scope);
}

function isChildProcessModuleExpression(expression, staticValue, scopes, scope) {
  const unwrapped = unwrapExecutableExpression(expression);
  if (unwrapped?.type === "AwaitExpression") {
    return isChildProcessModuleExpression(unwrapped.argument, staticValue, scopes, scope);
  }
  if (unwrapped?.type === "ImportExpression") {
    const moduleValue = typeof staticValue === "function"
      ? staticValue(unwrapped.source)
      : unwrapped.source?.type === "StringLiteral"
        ? Object.freeze({ kind: "string", value: unwrapped.source.value })
        : undefined;
    return moduleValue?.kind === "string" && isChildProcessModule(moduleValue.value);
  }
  if (unwrapped?.type !== "CallExpression" && unwrapped?.type !== "OptionalCallExpression") return false;
  const callee = unwrapExecutableExpression(unwrapped.callee);
  const isRequire = callee?.type === "Identifier" && callee.name === "require" &&
    findExecutableBinding(scope, "require") === undefined;
  const isDynamicImport = callee?.type === "Import";
  if ((!isRequire && !isDynamicImport) || unwrapped.arguments.length !== 1) return false;
  const argument = unwrapped.arguments[0];
  if (argument?.type === "SpreadElement") return false;
  const moduleValue = typeof staticValue === "function"
    ? staticValue(argument)
    : argument?.type === "StringLiteral"
      ? Object.freeze({ kind: "string", value: argument.value })
      : undefined;
  return moduleValue?.kind === "string" && isChildProcessModule(moduleValue.value);
}

function executableMemberName(member, staticValue) {
  if (!member.computed && member.property?.type === "Identifier") return member.property.name;
  const property = member.computed ? staticValue(member.property) : undefined;
  return property?.kind === "string" ? property.value : undefined;
}

function executableCallBinding(name) {
  return Object.freeze({ kind: "call", name });
}

function executableDescriptorValues(descriptor) {
  if (descriptor?.kind === "receiver" || descriptor?.kind === "call") return [descriptor];
  if (descriptor?.kind === "union") return descriptor.values;
  return [];
}

function unionExecutableBindings(descriptors) {
  const values = [];
  const seen = new Set();
  for (const descriptor of descriptors) {
    for (const value of executableDescriptorValues(descriptor)) {
      const key = value.kind === "call" ? `call:${value.name}` : value.kind;
      if (seen.has(key)) continue;
      seen.add(key);
      values.push(value);
      if (values.length > MAX_EXECUTABLE_BINDING_ALTERNATIVES) {
        throw new RangeError("Executable binding alternatives exceed scanner limits");
      }
    }
  }
  if (values.length === 0) return UNKNOWN_EXECUTABLE_BINDING;
  if (values.length === 1) return values[0];
  return Object.freeze({ kind: "union", values: Object.freeze(values) });
}

function executableDescriptorCallNames(descriptor) {
  return executableDescriptorValues(descriptor)
    .filter((value) => value.kind === "call")
    .map((value) => value.name);
}

function executableDescriptorHasReceiver(descriptor) {
  return executableDescriptorValues(descriptor).some((value) => value.kind === "receiver");
}

function isChildProcessModule(value) {
  return typeof value === "string" && CHILD_PROCESS_MODULES.has(value);
}

function isApprovedChildProcessCall(name) {
  return typeof name === "string" && (DIRECT_PYTHON_CALLS.has(name) || SHELL_PYTHON_CALLS.has(name));
}

function unwrapExecutableExpression(expression) {
  let current = expression;
  let unwrapped = 0;
  while (isAstNode(current) && unwrapped <= 64) {
    if (
      current.type === "ParenthesizedExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TypeCastExpression" ||
      current.type === "TSInstantiationExpression" ||
      current.type === "ChainExpression"
    ) {
      current = current.expression;
      unwrapped += 1;
      continue;
    }
    if (current.type === "SequenceExpression") {
      current = current.expressions.at(-1);
      unwrapped += 1;
      continue;
    }
    break;
  }
  if (unwrapped > 64) throw new RangeError("Executable expression wrappers exceed scanner limits");
  return current;
}

function isAstNode(value) {
  return typeof value === "object" && value !== null && typeof value.type === "string";
}

function stringValue(value, constructed, containsDirectLegacyLiteral) {
  return Object.freeze({ constructed, containsDirectLegacyLiteral, kind: "string", value });
}

function concatenateStaticStrings(left, right) {
  if (left?.kind !== "string" || right?.kind !== "string") return undefined;
  if (
    left.value.length > MAX_STATIC_STRING_CHARACTERS ||
    right.value.length > MAX_STATIC_STRING_CHARACTERS ||
    left.value.length + right.value.length > MAX_STATIC_STRING_CHARACTERS
  ) {
    throw new RangeError("Static string construction exceeds scanner limits");
  }
  return stringValue(
    left.value + right.value,
    true,
    left.containsDirectLegacyLiteral || right.containsDirectLegacyLiteral,
  );
}

function legacyNameEquals(value) {
  return value.toLowerCase() === LEGACY_NAME.toLowerCase();
}

function markdownRunCommandsInvokePython(source) {
  let fence;
  let fenceLines = 0;
  for (const line of source.split(/\r?\n/u)) {
    if (line.length > MAX_MARKDOWN_LINE_CHARACTERS) {
      throw new RangeError("Markdown line exceeds scanner limits");
    }
    if (fence !== undefined) {
      if (isMarkdownFenceClose(line, fence)) {
        fence = undefined;
        fenceLines = 0;
        continue;
      }
      fenceLines += 1;
      if (fenceLines > MAX_MARKDOWN_FENCE_LINES) {
        throw new RangeError("Markdown fence exceeds scanner limits");
      }
      if (!fence.runnable) continue;
      let command = line.trimStart();
      if ((command.startsWith("$") || command.startsWith(">")) && /^[$>]\s/u.test(command)) {
        command = command.slice(1).trimStart();
      }
      if (shellCommandsInvokePython(command)) return true;
      continue;
    }
    const opener = markdownFenceOpen(line);
    if (opener !== undefined) {
      fence = opener;
    }
  }
  return false;
}

function markdownFenceOpen(line) {
  const trimmed = line.trimStart();
  if (line.length - trimmed.length > 3 || (trimmed[0] !== "`" && trimmed[0] !== "~")) return undefined;
  const marker = trimmed[0];
  let length = 0;
  while (trimmed[length] === marker) length += 1;
  if (length < 3) return undefined;
  const info = trimmed.slice(length).trim().toLowerCase();
  const language = info.split(/\s+/u, 1)[0] ?? "";
  return Object.freeze({ length, marker, runnable: RUNNABLE_MARKDOWN_FENCES.has(language) });
}

function isMarkdownFenceClose(line, fence) {
  const trimmed = line.trimStart();
  if (line.length - trimmed.length > 3 || trimmed[0] !== fence.marker) return false;
  let length = 0;
  while (trimmed[length] === fence.marker) length += 1;
  return length >= fence.length && trimmed.slice(length).trim() === "";
}

function packageScriptsInvokePython(source) {
  return packageScriptCommands(source)
    .some((command) => shellCommandsInvokePython(command));
}

function packageScriptCommands(source) {
  const value = JSON.parse(source);
  if (!isRecord(value) || !isRecord(value.scripts)) return [];
  return Object.values(value.scripts).filter((command) => typeof command === "string");
}

function isPackageManifest(path) {
  return /(?:^|\/)package\.json$/iu.test(path);
}

function workflowRunCommandsInvokePython(source) {
  return workflowRunCommands(source)
    .some((command) => shellCommandsInvokePython(command));
}

function workflowRunCommands(source) {
  const document = parseYaml(source, { maxAliasCount: 64, uniqueKeys: true });
  if (!isRecord(document) || !isRecord(document.jobs)) return [];
  const jobs = Object.values(document.jobs);
  if (jobs.length > MAX_WORKFLOW_JOBS) throw new RangeError("Workflow jobs exceed scanner limits");
  const commands = [];
  let stepsSeen = 0;
  for (const job of jobs) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue;
    stepsSeen += job.steps.length;
    if (stepsSeen > MAX_WORKFLOW_STEPS) throw new RangeError("Workflow steps exceed scanner limits");
    for (const step of job.steps) {
      if (isRecord(step) && typeof step.run === "string") commands.push(step.run);
    }
  }
  return commands;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readTrackedFile(path, absolutePath, openFile, openFlags) {
  let handle;
  try {
    try {
      handle = await openFile(absolutePath, openFlags);
    } catch (error) {
      if (error?.code === "ELOOP") {
        throw new Error(`Tracked symbolic link is not allowed: ${path}`, { cause: error });
      }
      throw error;
    }
    const initialMetadata = await handle.stat();
    if (!initialMetadata.isFile()) {
      throw new Error(`Tracked path is not a regular file: ${path}`);
    }
    if (initialMetadata.size > MAX_TRACKED_FILE_BYTES) {
      throw new RangeError(`Tracked file exceeds ${MAX_TRACKED_FILE_BYTES} byte limit: ${path}`);
    }
    const bytes = Buffer.alloc(initialMetadata.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const finalMetadata = await handle.stat();
    if (offset !== bytes.length || finalMetadata.size !== bytes.length) {
      throw new Error(`Tracked file changed while being read: ${path}`);
    }
    return bytes;
  } finally {
    await handle?.close();
  }
}

async function main() {
  const violations = scanTrackedFiles(await loadCurrentWorktreeFiles(process.cwd()));
  process.stdout.write(`${JSON.stringify(violations)}\n`);
  if (process.argv.includes("--enforce") && violations.length > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
