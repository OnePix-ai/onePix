import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { writeCanonicalJsonAtomic } from "../release/canonical-json.mjs";

const execFileAsync = promisify(execFile);
const candidatePattern = /^[a-f0-9]{40}$/u;

export function validM9Candidate(value) {
  if (typeof value !== "string" || !candidatePattern.test(value)) {
    throw new TypeError("M9 evidence candidate is invalid");
  }
  return value;
}

export async function inspectM9Candidate(repositoryRoot) {
  const root = resolve(repositoryRoot);
  const options = {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024,
  };
  const [{ stdout: candidate }, { stdout: status }] = await Promise.all([
    execFileAsync("git", ["rev-parse", "--verify", "HEAD^{commit}"], options),
    execFileAsync(
      "git",
      ["status", "--porcelain=v1", "--untracked-files=all"],
      options,
    ),
  ]);
  return Object.freeze({
    candidate: validM9Candidate(candidate.trim()),
    clean: status.trim().length === 0,
  });
}

export async function requireCleanM9Candidate(repositoryRoot, inspect = inspectM9Candidate) {
  const candidate = await inspect(resolve(repositoryRoot));
  if (candidate?.clean !== true) {
    throw new TypeError("M9 evidence requires a clean git candidate");
  }
  return validM9Candidate(candidate.candidate);
}

export async function requireSameCleanM9Candidate(
  repositoryRoot,
  expectedCandidate,
  inspect = inspectM9Candidate,
) {
  const expected = validM9Candidate(expectedCandidate);
  const candidate = await requireCleanM9Candidate(repositoryRoot, inspect);
  if (candidate !== expected) {
    throw new TypeError("M9 evidence candidate changed during verification");
  }
  return candidate;
}

function contained(root, path) {
  const child = relative(root, path);
  return child === "" || (
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child)
  );
}

async function assertPhysicalEvidenceDirectory(
  repositoryRoot,
  directory,
  allowMissing = false,
) {
  const root = resolve(repositoryRoot);
  const target = resolve(directory);
  if (!contained(root, target)) {
    throw new TypeError("M9 evidence output path escaped the repository");
  }
  const child = relative(root, target);
  const segments = child === "" ? [] : child.split(sep);
  let current = root;
  for (const segment of ["", ...segments]) {
    if (segment !== "") current = resolve(current, segment);
    let metadata;
    try {
      metadata = await lstat(current);
    } catch (error) {
      if (allowMissing && current !== root && error?.code === "ENOENT") return;
      throw error;
    }
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new TypeError("M9 evidence output parent must be a physical directory");
    }
  }
}

export async function writeM9Evidence(path, value, repositoryRoot = process.cwd()) {
  const output = resolve(path);
  await assertPhysicalEvidenceDirectory(repositoryRoot, dirname(output), true);
  await mkdir(dirname(output), { mode: 0o700, recursive: true });
  await assertPhysicalEvidenceDirectory(repositoryRoot, dirname(output));
  await writeCanonicalJsonAtomic(output, value, { prefix: ".onepix-m9-evidence-" });
  await assertPhysicalEvidenceDirectory(repositoryRoot, dirname(output));
}

export function sha256Bytes(value) {
  return createHash("sha256").update(value).digest("hex");
}
