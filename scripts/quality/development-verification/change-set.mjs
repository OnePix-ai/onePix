import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { compareUnicodeCodePoints } from "./order.mjs";

const execFileAsync = promisify(execFile);
const MAXIMUM_PATHS = 4_096;
const MAXIMUM_GIT_OUTPUT_BYTES = 1_024 * 1_024;
const MAXIMUM_PATH_BYTES = 4_096;
const decoder = new TextDecoder("utf-8", { fatal: true });
const STATUS_TOKEN = /^(?:A|C[0-9]+|D|M|R[0-9]+|T|U)$/u;
const COMMIT_ID = /^[a-f0-9]{40}$/u;
const MAXIMUM_BASE_BYTES = 1_024;

function fail(message) {
  throw new TypeError(`Development verification change set ${message}`);
}

function boundedBuffer(bytes, maximumBytes) {
  if (!Buffer.isBuffer(bytes)) fail("Git output is not a Buffer");
  if (bytes.length > maximumBytes) fail("Git output exceeds byte limit");
  return bytes;
}

function mandatoryLimit(value, maximum, name) {
  if (!Number.isSafeInteger(value) || value < 0) fail(`${name} is invalid`);
  return Math.min(value, maximum);
}

function decodeToken(bytes, kind) {
  try {
    return decoder.decode(bytes);
  } catch {
    fail(`${kind} is not valid UTF-8`);
  }
}

function nulDelimitedTokens(bytes, { maximumBytes = MAXIMUM_GIT_OUTPUT_BYTES, kind }) {
  boundedBuffer(bytes, maximumBytes);
  if (bytes.length === 0) return [];
  if (bytes.at(-1) !== 0) fail(`${kind} output does not end with NUL`);

  const tokens = [];
  let offset = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0) continue;
    tokens.push(decodeToken(bytes.subarray(offset, index), kind));
    offset = index + 1;
  }
  return tokens;
}

function validPath(path) {
  if (
    typeof path !== "string" || path.length === 0 || path.includes("\0") ||
    path.includes("\\") || path.startsWith("/") || /^[A-Za-z]:\//u.test(path)
  ) {
    fail("path is unsafe");
  }
  if (Buffer.byteLength(path, "utf8") > MAXIMUM_PATH_BYTES) fail("path exceeds byte limit");
  if (path.split("/").some((component) => component.length === 0 || component === "." || component === "..")) {
    fail("path is unsafe");
  }
  return path;
}

function boundedPaths(paths, maximumPaths) {
  if (paths.length > maximumPaths) fail("path count exceeds limit");
  return paths.map(validPath);
}

export function parseNameStatusZ(bytes, { maximumBytes = MAXIMUM_GIT_OUTPUT_BYTES, maximumPaths = MAXIMUM_PATHS } = {}) {
  const boundedMaximumBytes = mandatoryLimit(maximumBytes, MAXIMUM_GIT_OUTPUT_BYTES, "maximum bytes");
  const boundedMaximumPaths = mandatoryLimit(maximumPaths, MAXIMUM_PATHS, "maximum paths");
  const tokens = nulDelimitedTokens(bytes, { maximumBytes: boundedMaximumBytes, kind: "name-status" });
  const paths = [];
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index];
    if (!STATUS_TOKEN.test(status)) fail("status token is invalid");
    const pathCount = /^(?:C|R)/u.test(status) ? 2 : 1;
    if (index + pathCount >= tokens.length) fail("status output is truncated");
    for (let pathIndex = 1; pathIndex <= pathCount; pathIndex += 1) paths.push(tokens[index + pathIndex]);
    index += pathCount + 1;
  }
  return boundedPaths(paths, boundedMaximumPaths);
}

export function parsePathListZ(bytes, { maximumBytes = MAXIMUM_GIT_OUTPUT_BYTES, maximumPaths = MAXIMUM_PATHS } = {}) {
  const boundedMaximumBytes = mandatoryLimit(maximumBytes, MAXIMUM_GIT_OUTPUT_BYTES, "maximum bytes");
  const boundedMaximumPaths = mandatoryLimit(maximumPaths, MAXIMUM_PATHS, "maximum paths");
  return boundedPaths(nulDelimitedTokens(bytes, { maximumBytes: boundedMaximumBytes, kind: "path-list" }), boundedMaximumPaths);
}

function defaultGit(repositoryRoot) {
  return async (args) => {
    const { stdout } = await execFileAsync("git", args, {
      cwd: repositoryRoot,
      encoding: "buffer",
      maxBuffer: MAXIMUM_GIT_OUTPUT_BYTES,
      windowsHide: true,
    });
    return stdout;
  };
}

function commitId(bytes, description) {
  const decoded = decodeToken(boundedBuffer(bytes, MAXIMUM_GIT_OUTPUT_BYTES), description);
  const value = decoded.endsWith("\n") ? decoded.slice(0, -1) : decoded;
  if (!COMMIT_ID.test(value)) fail(`${description} is not a commit id`);
  return value;
}

function validBase(base) {
  if (
    typeof base !== "string" || base.length === 0 || base.startsWith("-") ||
    Buffer.byteLength(base, "utf8") > MAXIMUM_BASE_BYTES || /[\0-\x1f\x7f-\x9f]/u.test(base)
  ) fail("base is invalid");
  return base;
}

async function resolveCandidate(git, base, { missingIsUndefined = false } = {}) {
  let resolvedOutput;
  try {
    resolvedOutput = await git([
      "rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`,
    ]);
  } catch (error) {
    if (missingIsUndefined && error?.code === 1) return undefined;
    throw error;
  }
  const resolved = commitId(resolvedOutput, "base");
  const mergeBase = commitId(await git(["merge-base", "HEAD", resolved]), "merge base");
  return Object.freeze({ base, mergeBase });
}

export async function resolveDevelopmentBase({ base, git, repositoryRoot } = {}) {
  const adapter = git ?? defaultGit(repositoryRoot);
  if (typeof adapter !== "function") fail("Git adapter is invalid");
  if (base !== undefined) return resolveCandidate(adapter, validBase(base));

  for (const candidate of ["origin/main", "main", "HEAD"]) {
    const resolved = await resolveCandidate(adapter, candidate, { missingIsUndefined: true });
    if (resolved !== undefined) return resolved;
  }
  fail("cannot resolve a local base");
}

function boundedGit(git) {
  let totalBytes = 0;
  return async (args) => {
    const output = boundedBuffer(await git(args), MAXIMUM_GIT_OUTPUT_BYTES);
    totalBytes += output.length;
    if (totalBytes > MAXIMUM_GIT_OUTPUT_BYTES) fail("combined Git output exceeds byte limit");
    return output;
  };
}

export async function collectDevelopmentChangeSet({ base, git, repositoryRoot } = {}) {
  const adapter = boundedGit(git ?? defaultGit(repositoryRoot));
  const { base: resolvedBase, mergeBase } = await resolveDevelopmentBase({ base, git: adapter, repositoryRoot });
  const head = commitId(await adapter(["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"]), "HEAD");
  const committed = await adapter(["diff", "--name-status", "-z", "--find-renames", `${mergeBase}..HEAD`]);
  const staged = await adapter(["diff", "--name-status", "-z", "--find-renames", "--cached"]);
  const unstaged = await adapter(["diff", "--name-status", "-z", "--find-renames"]);
  const untracked = await adapter(["ls-files", "--others", "--exclude-standard", "-z"]);
  const stagedPaths = parseNameStatusZ(staged);
  const unstagedPaths = parseNameStatusZ(unstaged);
  const untrackedPaths = parsePathListZ(untracked);
  const paths = [...new Set([
    ...parseNameStatusZ(committed),
    ...stagedPaths,
    ...unstagedPaths,
    ...untrackedPaths,
  ])].sort(compareUnicodeCodePoints);
  if (paths.length > MAXIMUM_PATHS) fail("path count exceeds limit");
  return Object.freeze({
    base: resolvedBase,
    dirty: stagedPaths.length > 0 || unstagedPaths.length > 0 || untrackedPaths.length > 0,
    head,
    paths: Object.freeze(paths),
  });
}
