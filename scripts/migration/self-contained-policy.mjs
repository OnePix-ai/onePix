import { readFile, lstat } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);
const MAX_TRACKED_FILE_BYTES = 8 * 1024 * 1024;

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
    if (normalized !== "README.md" && source.includes(legacyName)) {
      violations.push({ code: "legacy-name", path: normalized });
    }
    if (source.includes(legacyEnvironment)) {
      violations.push({ code: "legacy-environment", path: normalized });
    }
    const escapedLegacyName = legacyName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    if (new RegExp(String.raw`\.\.[\\/]${escapedLegacyName}(?:[\\/]|["']|$)`, "u").test(source)) {
      violations.push({ code: "sibling-path", path: normalized });
    }
    if (/\b(?:spawn|execFile|execFileSync)\s*\(\s*["'](?:python|python3|uv|pytest|ruff)["']/u.test(source)) {
      violations.push({ code: "python-execution", path: normalized });
    }
  }
  return Object.freeze(violations.map((value) => Object.freeze(value)));
}

export async function loadTrackedFiles(repositoryRoot) {
  const root = resolve(repositoryRoot);
  const { stdout } = await execFileAsync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  const paths = Buffer.from(stdout)
    .toString("utf8")
    .split("\0")
    .filter((path) => path.length > 0)
    .sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));

  const files = [];
  for (const path of paths) {
    const absolutePath = resolve(root, path);
    const pathFromRoot = relative(root, absolutePath);
    if (pathFromRoot.startsWith("..") || pathFromRoot === "") {
      throw new Error(`Tracked path escapes repository root: ${path}`);
    }
    const metadata = await lstat(absolutePath);
    if (metadata.isSymbolicLink()) {
      throw new Error(`Tracked symbolic link is not allowed: ${path}`);
    }
    if (!metadata.isFile()) {
      throw new Error(`Tracked path is not a regular file: ${path}`);
    }
    if (metadata.size > MAX_TRACKED_FILE_BYTES) {
      throw new RangeError(`Tracked file exceeds ${MAX_TRACKED_FILE_BYTES} byte limit: ${path}`);
    }
    files.push(Object.freeze({ path, bytes: await readFile(absolutePath) }));
  }
  return Object.freeze(files);
}

async function main() {
  const violations = scanTrackedFiles(await loadTrackedFiles(process.cwd()));
  process.stdout.write(`${JSON.stringify(violations)}\n`);
  if (process.argv.includes("--enforce") && violations.length > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
