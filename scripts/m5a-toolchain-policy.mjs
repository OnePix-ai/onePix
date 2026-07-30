import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  deriveM5AToolchainPolicy,
  POLICY_ROOTS,
  readM5ACandidatePolicySource as readPolicySource,
} from "./m5a/toolchain-policy.mjs";

export { deriveM5AToolchainPolicy, POLICY_ROOTS } from "./m5a/toolchain-policy.mjs";
export { resolveInstalledToolingIdentity } from "./m5a/installed-tooling.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRootDefault = dirname(dirname(scriptPath));
const candidatePattern = /^[a-f0-9]{40}$/u;

function invalidSource() {
  throw new TypeError("M5A candidate policy source is invalid");
}

async function exactGitExecutable() {
  const candidates = process.platform === "win32"
    ? ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\git.exe"]
    : ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];
  for (const candidate of candidates) {
    try {
      const metadata = await lstat(candidate);
      if (metadata.isFile() && !metadata.isSymbolicLink()) return candidate;
    } catch {
      // Continue through the fixed platform-owned executable list.
    }
  }
  throw new TypeError("M5A candidate policy Git executable is unavailable");
}

function runGitBytes({ args, env, executable }) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, args, {
      env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolvePromise(Buffer.concat(stdout));
      else reject(new Error(Buffer.concat(stderr).toString("utf8") || "M5A policy Git command failed"));
    });
  });
}

async function contextFor(options) {
  const repositoryRoot = resolve(options.repositoryRoot ?? repositoryRootDefault);
  const candidate = options.candidate;
  if (!candidatePattern.test(candidate ?? "")) invalidSource();
  return Object.freeze({
    candidate,
    gitEnvironment: Object.freeze({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.autocrlf",
      GIT_CONFIG_VALUE_0: "false",
      GIT_NO_REPLACE_OBJECTS: "1",
      HOME: process.env.HOME,
      SYSTEMROOT: process.env.SYSTEMROOT,
    }),
    gitExecutable: await exactGitExecutable(),
    repositoryRoot,
  });
}

export async function readM5ACandidatePolicySource(options = {}, dependencies = {}) {
  const context = options.gitExecutable === undefined
    ? await contextFor(options)
    : options;
  const gitBytes = dependencies.gitBytes ?? options.gitBytes;
  const runGit = dependencies.runGit ?? options.runGit ?? (gitBytes === undefined
    ? runGitBytes
    : ({ args, env, executable }) => gitBytes(args, env, executable));
  return readPolicySource(context, { ...dependencies, runGit });
}

export async function readM5ACandidateToolchainPolicy(options = {}) {
  const source = options.source ?? await readM5ACandidatePolicySource(options);
  return Object.freeze({ policy: await deriveM5AToolchainPolicy(source), source });
}

export async function readM5AToolchainPolicy(options = {}) {
  let candidate = options.candidate;
  if (candidate === undefined) {
    const repositoryRoot = resolve(options.repositoryRoot ?? repositoryRootDefault);
    const executable = await exactGitExecutable();
    candidate = (await runGitBytes({
      args: ["-C", repositoryRoot, "rev-parse", "HEAD"],
      env: Object.freeze({ ...process.env }),
      executable,
    })).toString("utf8").trim();
  }
  return (await readM5ACandidateToolchainPolicy({ ...options, candidate })).policy;
}

// Compatibility name for the former monolithic policy module.
export const deriveM5AToolchainPolicyFromSource = deriveM5AToolchainPolicy;

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n")) invalidSource();
  try { return JSON.parse(text); } catch { invalidSource(); }
}

if (process.argv[1] === scriptPath) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== "--candidate-source-stdin") invalidSource();
    process.stdout.write(`${JSON.stringify(await deriveM5AToolchainPolicy(await readStdin()))}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
