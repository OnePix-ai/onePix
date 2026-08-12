import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { writeCanonicalJsonAtomic } from "../../release/canonical-json.mjs";

const execFileAsync = promisify(execFile);
const candidatePattern = /^[a-f0-9]{40}$/u;

export function validAgentCreationCandidate(value) {
  if (typeof value !== "string" || !candidatePattern.test(value)) {
    throw new TypeError("Agent-creation evidence candidate is invalid");
  }
  return value;
}

export async function inspectAgentCreationCandidate(repositoryRoot) {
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
    candidate: validAgentCreationCandidate(candidate.trim()),
    clean: status.trim().length === 0,
  });
}

export async function requireCleanAgentCreationCandidate(
  repositoryRoot,
  inspect = inspectAgentCreationCandidate,
) {
  const candidate = await inspect(resolve(repositoryRoot));
  if (candidate?.clean !== true) {
    throw new TypeError("Agent-creation evidence requires a clean git candidate");
  }
  return validAgentCreationCandidate(candidate.candidate);
}

export async function requireSameCleanAgentCreationCandidate(
  repositoryRoot,
  expectedCandidate,
  inspect = inspectAgentCreationCandidate,
) {
  const expected = validAgentCreationCandidate(expectedCandidate);
  const candidate = await requireCleanAgentCreationCandidate(repositoryRoot, inspect);
  if (candidate !== expected) {
    throw new TypeError("Agent-creation evidence candidate changed during verification");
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
    throw new TypeError("Agent-creation evidence output path escaped the repository");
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
      throw new TypeError("Agent-creation evidence output parent must be a physical directory");
    }
  }
}

export async function writeAgentCreationEvidence(
  path,
  value,
  repositoryRoot = process.cwd(),
) {
  const output = resolve(path);
  await assertPhysicalEvidenceDirectory(repositoryRoot, dirname(output), true);
  await mkdir(dirname(output), { mode: 0o700, recursive: true });
  await assertPhysicalEvidenceDirectory(repositoryRoot, dirname(output));
  await writeCanonicalJsonAtomic(output, value, {
    prefix: ".onepix-agent-creation-evidence-",
  });
  await assertPhysicalEvidenceDirectory(repositoryRoot, dirname(output));
}

export function sha256Bytes(value) {
  return createHash("sha256").update(value).digest("hex");
}
