import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function fail(message) {
  throw new TypeError(message);
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function contained(root, path) {
  const child = relative(root, path);
  return child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child));
}

async function readIfExists(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

async function gitCommit(repositoryRoot) {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

export async function runM9Audit(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? process.cwd());
  const evidencePaths = {
    lockfile: join(repositoryRoot, "pnpm-lock.yaml"),
    evaluation: join(repositoryRoot, "test-results", "m9", "evaluation-report.json"),
    scan: join(repositoryRoot, "test-results", "m9", "scan-report.json"),
    m8Audit: join(repositoryRoot, "test-results", "m8", "audit.json"),
    package: join(repositoryRoot, "test-results", "package", "verify-package.json"),
    supplyChain: join(repositoryRoot, "test-results", "supply-chain", "report.json"),
  };
  const commit = await gitCommit(repositoryRoot);
  if (!commit || !/^[0-9a-f]{40}$/u.test(commit)) {
    fail("M9 audit requires a clean git commit");
  }
  const evidence = {};
  for (const [key, path] of Object.entries(evidencePaths)) {
    if (!contained(repositoryRoot, path)) {
      fail(`M9 audit evidence path escaped the repository: ${key}`);
    }
    const content = await readIfExists(path);
    if (content === undefined) {
      fail(`M9 audit evidence is missing: ${key}`);
    }
    evidence[key] = sha256(content);
  }
  const record = Object.freeze({
    candidate_sha: commit,
    evidence,
    local_status: "LOCAL_PASS",
    schema_version: 1,
  });
  return record;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runM9Audit();
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
