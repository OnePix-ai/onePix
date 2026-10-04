import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { parsePathListZ, resolveDevelopmentBase } from "./change-set.mjs";

const execFileAsync = promisify(execFile);
const MAXIMUM_GIT_OUTPUT_BYTES = 1_024 * 1_024;
const defaultRepositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function fail(message) {
  throw new TypeError(`Development diff checker ${message}`);
}

function buffer(value, label) {
  if (!Buffer.isBuffer(value)) fail(`${label} is not a Buffer`);
  return value;
}

function createDefaultGit(repositoryRoot) {
  return async (args, { acceptNonZero = false } = {}) => {
    try {
      const { stderr, stdout } = await execFileAsync("git", args, {
        cwd: repositoryRoot,
        encoding: "buffer",
        maxBuffer: MAXIMUM_GIT_OUTPUT_BYTES,
        windowsHide: true,
      });
      return { exitCode: 0, stderr, stdout };
    } catch (error) {
      if (acceptNonZero && Number.isInteger(error?.code)) {
        return {
          exitCode: error.code,
          stderr: buffer(error.stderr ?? Buffer.alloc(0), "Git stderr"),
          stdout: buffer(error.stdout ?? Buffer.alloc(0), "Git stdout"),
        };
      }
      throw error;
    }
  };
}

function normalizeGitResult(value) {
  if (Buffer.isBuffer(value)) return { exitCode: 0, stderr: Buffer.alloc(0), stdout: value };
  if (
    value === null || typeof value !== "object" ||
    !Number.isInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 255
  ) fail("Git adapter result is invalid");
  return {
    exitCode: value.exitCode,
    stderr: buffer(value.stderr ?? Buffer.alloc(0), "Git stderr"),
    stdout: buffer(value.stdout, "Git stdout"),
  };
}

function boundedGit(adapter) {
  let totalBytes = 0;
  return async (args, options) => {
    const result = normalizeGitResult(await adapter(args, options));
    totalBytes += result.stdout.length + result.stderr.length;
    if (totalBytes > MAXIMUM_GIT_OUTPUT_BYTES) fail("combined Git output exceeds byte limit");
    return result;
  };
}

function outputHasContent(result) {
  return result.stdout.length > 0 || result.stderr.length > 0;
}

export async function checkDevelopmentDiff({ base, git, repositoryRoot = defaultRepositoryRoot } = {}) {
  const root = resolve(repositoryRoot);
  const adapter = boundedGit(git ?? createDefaultGit(root));
  const resolutionGit = async (args) => {
    const result = await adapter(args);
    if (result.exitCode !== 0) throw new Error("Git ref resolution failed");
    return result.stdout;
  };
  const { base: resolvedBase, mergeBase } = await resolveDevelopmentBase({
    base,
    git: resolutionGit,
    repositoryRoot: root,
  });

  const tracked = await adapter(["diff", "--check", mergeBase, "--"], { acceptNonZero: true });
  if (tracked.exitCode !== 0) fail("found whitespace errors in tracked changes");

  const untrackedResult = await adapter(["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untrackedResult.exitCode !== 0) fail("could not list untracked files");
  const untrackedPaths = parsePathListZ(untrackedResult.stdout);
  if (untrackedPaths.length > 0) {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-development-diff-"));
    const emptyPath = join(temporaryRoot, "empty");
    try {
      await writeFile(emptyPath, Buffer.alloc(0), { mode: 0o600 });
      for (const path of untrackedPaths) {
        const result = await adapter(
          ["diff", "--no-index", "--check", "--", emptyPath, path],
          { acceptNonZero: true },
        );
        if (outputHasContent(result)) fail("found whitespace errors in untracked changes");
        if (result.exitCode > 1) fail("could not inspect an untracked file");
      }
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  }

  return Object.freeze({
    base: resolvedBase,
    mergeBase,
    untrackedPaths: Object.freeze([...untrackedPaths]),
  });
}

function parseArgs(argv) {
  const values = argv[0] === "--" ? argv.slice(1) : argv;
  if (values.length !== 2 || values[0] !== "--base") {
    fail("usage is --base <ref>");
  }
  return values[1];
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  checkDevelopmentDiff({ base: parseArgs(process.argv.slice(2)) }).then(
    () => process.stdout.write("DEVELOPMENT_DIFF_CHECK_PASS\n"),
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
