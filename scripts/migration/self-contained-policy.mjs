import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { parse as parseJavaScript } from "@babel/parser";
import { parse as parseYaml } from "yaml";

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
const PYTHON_BINARY = String.raw`(?:pythonw?(?:3(?:\.\d+)?)?(?:\.exe)?|py(?:\.exe)?|uv|pytest|ruff)`;
const PYTHON_EXECUTABLE = String.raw`(?:${PYTHON_BINARY}|(?:\.{1,2}[\\/]|\/|[A-Za-z]:[\\/])[^\s"']*[\\/]${PYTHON_BINARY})`;
const COMMAND_PREFIX = String.raw`(?:["']\s*)?(?:(?:[A-Za-z_][A-Za-z0-9_]*=(?:[^\s]+)\s+)*)?(?:pnpm\s+exec\s+)?`;
const DIRECT_PYTHON_EXECUTION = new RegExp(
  String.raw`\b(?:spawn|spawnSync|execFile|execFileSync)\s*\(\s*["']` + PYTHON_EXECUTABLE + String.raw`["']`,
  "iu",
);
const SHELL_PYTHON_EXECUTION = new RegExp(
  String.raw`\b(?:exec|execSync)\s*\(\s*["']\s*` + COMMAND_PREFIX + PYTHON_EXECUTABLE + String.raw`(?=\s|["'])`,
  "iu",
);
const COMMAND_PYTHON_EXECUTION = new RegExp(
  String.raw`(?:^|(?:&&|\|\||;|\||\()\s*)\s*${COMMAND_PREFIX}${PYTHON_EXECUTABLE}(?=\s|$|["'])`,
  "imu",
);

export function scanTrackedFiles(files) {
  const legacyName = LEGACY_NAME;
  const legacyEnvironment = ["PIXELLE", "REFERENCE", "ROOT"].join("_");
  const violations = [];
  for (const { path, bytes } of files) {
    const normalized = path.replaceAll("\\", "/");
    const source = Buffer.from(bytes).toString("utf8");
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
      hasConstructedLegacyName(normalized, source)
    ) {
      violations.push({ code: "constructed-legacy-name", path: normalized });
    }
    if (source.includes(legacyEnvironment)) {
      violations.push({ code: "legacy-environment", path: normalized });
    }
    const escapedLegacyName = legacyName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    if (new RegExp(String.raw`\.\.[\\/]${escapedLegacyName}(?:[\\/]|["']|$)`, "u").test(source)) {
      violations.push({ code: "sibling-path", path: normalized });
    }
    if (hasPythonExecution(normalized, source)) {
      violations.push({ code: "python-execution", path: normalized });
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
  const { stdout } = await execFileAsync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: repositoryRoot, encoding: "buffer", maxBuffer: 16 * 1024 * 1024 }); return Buffer.from(stdout);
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

function hasPythonExecution(path, source) {
  if (EXECUTABLE_SOURCE.test(path)) {
    return DIRECT_PYTHON_EXECUTION.test(source) || SHELL_PYTHON_EXECUTION.test(source);
  }
  if (isPackageManifest(path)) {
    return packageScriptsInvokePython(source);
  }
  if (WORKFLOW_SOURCE.test(path)) {
    return workflowRunCommandsInvokePython(source);
  }
  if (SHELL_SOURCE.test(path)) {
    return source.split(/\r?\n/u).some((line) => !line.trimStart().startsWith("#") && COMMAND_PYTHON_EXECUTION.test(line));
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

function isTestSource(path) {
  return TEST_FILE_SOURCE.test(path) || TEST_DIRECTORY.test(path);
}

function hasConstructedLegacyName(path, source) {
  if (EXECUTABLE_SOURCE.test(path)) {
    return executableConstructsLegacyName(path, source);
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
    if (words[index]?.value === "env") {
      index += 1;
      while (/^(?:-|[A-Za-z_][A-Za-z0-9_]*=)/u.test(words[index]?.value ?? "")) index += 1;
      wrappers += 1;
    } else if (words[index]?.value === "command" || words[index]?.value === "builtin") {
      index += 1;
      wrappers += 1;
    } else if (words[index]?.value === "exec") {
      index += 1;
      while (/^-[cl]+$/u.test(words[index]?.value ?? "")) index += 1;
      if (words[index]?.value === "-a" && words[index + 1] !== undefined) index += 2;
      if (words[index]?.value === "--") index += 1;
      wrappers += 1;
    } else {
      break;
    }
  }
  return words[index] === undefined ? undefined : index;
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

function executableConstructsLegacyName(path, source) {
  const plugins = [];
  if (/\.(?:[cm]?ts|tsx)$/iu.test(path)) {
    plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/iu.test(path) }]);
  }
  if (/\.(?:jsx|tsx)$/iu.test(path)) plugins.push("jsx");
  const syntaxTree = parseJavaScript(source, { plugins, sourceType: "unambiguous" });
  const memo = new WeakMap();
  let evaluations = 0;
  let visited = 0;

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

  function visit(node) {
    if (!isAstNode(node)) return false;
    visited += 1;
    if (visited > MAX_EXECUTABLE_AST_NODES) {
      throw new RangeError("Executable syntax tree exceeds scanner limits");
    }
    const value = staticValue(node);
    if (
      value?.kind === "string" &&
      value.constructed &&
      !value.containsDirectLegacyLiteral &&
      legacyNameEquals(value.value)
    ) {
      return true;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "loc" || key === "extra" || key === "errors") continue;
      if (node.type === "TaggedTemplateExpression" && key === "quasi") continue;
      if (Array.isArray(child)) {
        for (const item of child) if (visit(item)) return true;
      } else if (visit(child)) {
        return true;
      }
    }
    return false;
  }

  return visit(syntaxTree.program);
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
      if (COMMAND_PYTHON_EXECUTION.test(command)) return true;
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
    .some((command) => COMMAND_PYTHON_EXECUTION.test(command));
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
    .some((command) => COMMAND_PYTHON_EXECUTION.test(withoutShellComments(command)));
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
