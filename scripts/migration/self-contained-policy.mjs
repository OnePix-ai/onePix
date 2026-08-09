import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_TRACKED_FILE_BYTES = 8 * 1024 * 1024;
const EXECUTABLE_SOURCE = /\.(?:[cm]?js|jsx|tsx?|[cm]?ts)$/iu;
const SHELL_SOURCE = /\.(?:sh|bash|zsh)$/iu;
const MARKDOWN_SOURCE = /\.md$/iu;
const WORKFLOW_SOURCE = /^\.github\/workflows\/[^/]+\.ya?ml$/iu;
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
  const legacyName = ["Pixelle", "Video"].join("-");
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
    if (EXECUTABLE_SOURCE.test(normalized) && !normalized.startsWith("tests/") && normalized !== "scripts/migration/self-contained-policy.mjs" && /(?:\[\s*["']Pixelle["']\s*,\s*["']Video["']\s*\]\s*\.join|["']Pixelle["']\s*\+\s*["']-["']\s*\+\s*["']Video["'])/u.test(source)) violations.push({ code: "constructed-legacy-name", path: normalized });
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
  if (path.toLowerCase() === "package.json") {
    return packageScriptsInvokePython(source);
  }
  if (WORKFLOW_SOURCE.test(path)) {
    return workflowRunCommandsInvokePython(source);
  }
  if (SHELL_SOURCE.test(path)) {
    return source.split(/\r?\n/u).some((line) => !line.trimStart().startsWith("#") && COMMAND_PYTHON_EXECUTION.test(line));
  }
  if (MARKDOWN_SOURCE.test(path)) {
    let runnable = false;
    return source.split(/\r?\n/u).some((line) => {
      if (/^```(?:sh|bash|shell|zsh)\s*$/iu.test(line.trim())) { runnable = true; return false; }
      if (/^```/u.test(line.trim())) { runnable = false; return false; }
      return runnable && COMMAND_PYTHON_EXECUTION.test(line.trim());
    });
  }
  return false;
}

function packageScriptsInvokePython(source) {
  try {
    const value = JSON.parse(source);
    return typeof value.scripts === "object" && value.scripts !== null &&
      Object.values(value.scripts).some((command) => typeof command === "string" && COMMAND_PYTHON_EXECUTION.test(command));
  } catch {
    return false;
  }
}

function workflowRunCommandsInvokePython(source) {
  let runBlockIndent;
  for (const line of source.split(/\r?\n/u)) {
    const indent = line.match(/^\s*/u)?.[0].length ?? 0;
    if (runBlockIndent !== undefined && line.trim().length > 0) {
      if (indent > runBlockIndent) {
        if (COMMAND_PYTHON_EXECUTION.test(line)) return true;
        continue;
      }
      runBlockIndent = undefined;
    }
    const run = line.match(/^(\s*)(?:-\s*)?run\s*:\s*(.*)$/u);
    if (!run) continue;
    if (/^[>|]/u.test(run[2])) {
      runBlockIndent = run[1].length;
    } else if (COMMAND_PYTHON_EXECUTION.test(run[2])) {
      return true;
    }
  }
  return false;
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
