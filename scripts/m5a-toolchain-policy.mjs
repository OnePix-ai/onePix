import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRootDefault = dirname(dirname(scriptPath));
const policyManifestPath = "scripts/m5a-toolchain-policy.json";
const candidatePattern = /^[a-f0-9]{40}$/u;
const blobPattern = /^[a-f0-9]{40}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const pnpmVersionPattern =
  /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;
const workflowPathPattern = /^\.github\/workflows\/[^/\0]+\.(?:yaml|yml)$/u;
const actionSetupPattern =
  /^(\s*)-\s+uses:\s*pnpm\/action-setup@([a-f0-9]{40})(?:\s+#.*)?$/u;
const maxSourceBytes = 8 * 1024 * 1024;
const maxFileBytes = 4 * 1024 * 1024;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function gitBlobId(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function exactKeys(value, expected) {
  return (
    value !== null &&
    typeof value === "object" &&
    JSON.stringify(Object.keys(value).sort()) ===
      JSON.stringify([...expected].sort())
  );
}

function invalidSource() {
  throw new TypeError("M5A candidate policy source is invalid");
}

function decodeCandidateFiles(source) {
  if (
    !exactKeys(source, ["candidate", "files", "kind", "schemaVersion"]) ||
    source.kind !== "m5a-candidate-policy-source" ||
    source.schemaVersion !== 1 ||
    !candidatePattern.test(source.candidate) ||
    !Array.isArray(source.files) ||
    source.files.length < 4 ||
    source.files.length > 64
  ) {
    invalidSource();
  }
  const decoded = new Map();
  let totalBytes = 0;
  for (const entry of source.files) {
    if (
      !exactKeys(entry, ["blobId", "contentBase64", "path"]) ||
      !blobPattern.test(entry.blobId) ||
      typeof entry.contentBase64 !== "string" ||
      typeof entry.path !== "string" ||
      entry.path.includes("\0") ||
      decoded.has(entry.path)
    ) {
      invalidSource();
    }
    let bytes;
    try {
      bytes = Buffer.from(entry.contentBase64, "base64");
    } catch {
      invalidSource();
    }
    if (
      bytes.toString("base64") !== entry.contentBase64 ||
      bytes.length > maxFileBytes ||
      gitBlobId(bytes) !== entry.blobId
    ) {
      invalidSource();
    }
    totalBytes += bytes.length;
    if (totalBytes > maxSourceBytes) invalidSource();
    decoded.set(entry.path, {
      blobId: entry.blobId,
      bytes,
      sha256: sha256(bytes),
    });
  }
  const paths = [...decoded.keys()].sort();
  if (!paths.some((path) => workflowPathPattern.test(path))) {
    invalidSource();
  }
  const required = ["package.json", "pnpm-lock.yaml", policyManifestPath];
  if (required.some((path) => !decoded.has(path))) invalidSource();
  if (
    paths.some((path) =>
      !required.includes(path) && !workflowPathPattern.test(path))
  ) {
    invalidSource();
  }
  return decoded;
}

function parseJsonFile(files, path) {
  try {
    return JSON.parse(files.get(path).bytes.toString("utf8"));
  } catch {
    invalidSource();
  }
}

function parseWorkflowSetups(source) {
  const lines = source.split(/\r?\n/u);
  const setups = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = actionSetupPattern.exec(lines[index]);
    if (match === null) continue;
    const indentation = match[1].length;
    let inputIndentation;
    let stepIndentation;
    let version;
    let withIndentation;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];
      const content = /^(\s*)(.*)$/u.exec(line);
      if (content === null) invalidSource();
      if (content[1].includes("\t")) invalidSource();
      const childIndent = content[1].length;
      const child = content[2];
      if (child === "" || child.startsWith("#")) continue;
      if (childIndent <= indentation) break;
      stepIndentation ??= childIndent;
      if (childIndent === stepIndentation) {
        if (/^with:\s*(?:#.*)?$/u.test(child)) {
          if (withIndentation !== undefined) invalidSource();
          withIndentation = childIndent;
        } else if (withIndentation !== undefined) {
          break;
        }
        continue;
      }
      if (withIndentation === undefined || childIndent <= withIndentation) {
        continue;
      }
      inputIndentation ??= childIndent;
      if (childIndent !== inputIndentation) continue;
      const versionMatch =
        /^version:\s*["']?([A-Za-z0-9.-]+)["']?\s*(?:#.*)?$/u.exec(
          child,
        );
      if (versionMatch !== null) {
        if (version !== undefined) invalidSource();
        version = versionMatch[1];
      }
    }
    if (version === undefined) invalidSource();
    setups.push({ actionSetupSha: match[2], pnpmVersion: version });
  }
  const rawOccurrences = source.match(/pnpm\/action-setup@/gu)?.length ?? 0;
  if (rawOccurrences !== setups.length) invalidSource();
  return setups;
}

function validatePolicyManifest(manifest) {
  if (
    !exactKeys(manifest, [
      "actionSetupSha",
      "kind",
      "lockfileVersion",
      "pnpmVersion",
      "schemaVersion",
      "workflows",
    ]) ||
    manifest.kind !== "m5a-toolchain-policy-manifest" ||
    manifest.schemaVersion !== 1 ||
    !candidatePattern.test(manifest.actionSetupSha) ||
    !pnpmVersionPattern.test(manifest.pnpmVersion) ||
    manifest.lockfileVersion !== "9.0" ||
    !Array.isArray(manifest.workflows) ||
    manifest.workflows.length === 0
  ) {
    invalidSource();
  }
  let previous = "";
  for (const workflow of manifest.workflows) {
    if (
      !exactKeys(workflow, ["path", "setupCount", "sha256"]) ||
      !workflowPathPattern.test(workflow.path) ||
      workflow.path <= previous ||
      !Number.isSafeInteger(workflow.setupCount) ||
      workflow.setupCount < 0 ||
      !sha256Pattern.test(workflow.sha256)
    ) {
      invalidSource();
    }
    previous = workflow.path;
  }
  return manifest;
}

export function deriveM5AToolchainPolicyFromSource(source) {
  const files = decodeCandidateFiles(source);
  const manifest = validatePolicyManifest(
    parseJsonFile(files, policyManifestPath),
  );
  const packageManifest = parseJsonFile(files, "package.json");
  if (
    packageManifest === null ||
    typeof packageManifest !== "object" ||
    Array.isArray(packageManifest) ||
    packageManifest.packageManager !== `pnpm@${manifest.pnpmVersion}`
  ) {
    invalidSource();
  }
  const lockfile = files.get("pnpm-lock.yaml").bytes.toString("utf8");
  const lockfileVersion = /^lockfileVersion:\s*['"]?([^'"\s]+)['"]?\s*$/mu
    .exec(lockfile)?.[1];
  if (lockfileVersion !== manifest.lockfileVersion) invalidSource();

  const workflowPaths = [...files.keys()]
    .filter((path) => workflowPathPattern.test(path))
    .sort();
  if (
    JSON.stringify(workflowPaths) !==
      JSON.stringify(manifest.workflows.map(({ path }) => path))
  ) {
    invalidSource();
  }
  let workflowSetupCount = 0;
  for (const expected of manifest.workflows) {
    const file = files.get(expected.path);
    if (file.sha256 !== expected.sha256) invalidSource();
    const setups = parseWorkflowSetups(file.bytes.toString("utf8"));
    if (
      setups.length !== expected.setupCount ||
      setups.some(({ actionSetupSha, pnpmVersion }) =>
        actionSetupSha !== manifest.actionSetupSha ||
        pnpmVersion !== manifest.pnpmVersion)
    ) {
      invalidSource();
    }
    workflowSetupCount += setups.length;
  }
  if (workflowSetupCount < 1) invalidSource();

  const sourceIdentity = [...files.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, file]) => ({
      blobId: file.blobId,
      path,
      sha256: file.sha256,
    }));
  const workflowIdentity = sourceIdentity.filter(({ path }) =>
    workflowPathPattern.test(path));
  return Object.freeze({
    actionSetupSha: manifest.actionSetupSha,
    candidate: source.candidate,
    kind: "m5a-repository-toolchain-policy",
    packageJsonBlob: files.get("package.json").blobId,
    pnpmLockBlob: files.get("pnpm-lock.yaml").blobId,
    policyManifestBlob: files.get(policyManifestPath).blobId,
    policySourceSha256: sha256(JSON.stringify(sourceIdentity)),
    pnpmVersion: manifest.pnpmVersion,
    schemaVersion: 2,
    workflowSetupCount,
    workflowTreeSha256: sha256(JSON.stringify(workflowIdentity)),
  });
}

async function exactGitExecutable() {
  const candidates = process.platform === "win32"
    ? [
        "C:\\Program Files\\Git\\cmd\\git.exe",
        "C:\\Program Files\\Git\\bin\\git.exe",
      ]
    : ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];
  for (const candidate of candidates) {
    try {
      const metadata = await lstat(candidate);
      if (metadata.isFile() && !metadata.isSymbolicLink()) return candidate;
    } catch {
      // Keep looking for a platform-owned Git executable.
    }
  }
  throw new TypeError("M5A candidate policy Git executable is unavailable");
}

function gitBytes(executable, repositoryRoot, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, args, {
      cwd: repositoryRoot,
      env: {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "core.autocrlf",
        GIT_CONFIG_VALUE_0: "false",
        GIT_NO_REPLACE_OBJECTS: "1",
        HOME: process.env.HOME,
        SYSTEMROOT: process.env.SYSTEMROOT,
      },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    let size = 0;
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxSourceBytes) child.kill();
      else stdout.push(chunk);
    });
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null || code !== 0 || size > maxSourceBytes) {
        reject(new Error(Buffer.concat(stderr).toString("utf8").trim() ||
          `git ${args[0]} failed`));
        return;
      }
      resolvePromise(Buffer.concat(stdout));
    });
  });
}

export async function readM5ACandidatePolicySource(options = {}) {
  const repositoryRoot = resolve(
    options.repositoryRoot ?? repositoryRootDefault,
  );
  const candidate = options.candidate;
  if (!candidatePattern.test(candidate ?? "")) invalidSource();
  const git = options.gitBytes ??
    ((args) => exactGitExecutable().then((executable) =>
      gitBytes(executable, repositoryRoot, args)));
  let tree;
  try {
    tree = await git([
      "ls-tree",
      "-r",
      "-z",
      candidate,
      "--",
      "package.json",
      "pnpm-lock.yaml",
      policyManifestPath,
      ".github/workflows",
    ]);
  } catch {
    invalidSource();
  }
  if (!Buffer.isBuffer(tree)) tree = Buffer.from(tree);
  const entries = [];
  for (const record of tree.toString("utf8").split("\0").filter(Boolean)) {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)$/u
      .exec(record);
    if (match === null) invalidSource();
    entries.push({ blobId: match[2], path: match[3] });
  }
  entries.sort((left, right) => left.path.localeCompare(right.path));
  if (
    entries.length < 4 ||
    new Set(entries.map(({ path }) => path)).size !== entries.length
  ) {
    invalidSource();
  }
  const files = [];
  let totalBytes = 0;
  for (const entry of entries) {
    let bytes;
    try {
      bytes = await git(["cat-file", "blob", entry.blobId]);
    } catch {
      invalidSource();
    }
    if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes);
    totalBytes += bytes.length;
    if (
      bytes.length > maxFileBytes ||
      totalBytes > maxSourceBytes ||
      gitBlobId(bytes) !== entry.blobId
    ) {
      invalidSource();
    }
    files.push({
      blobId: entry.blobId,
      contentBase64: bytes.toString("base64"),
      path: entry.path,
    });
  }
  return Object.freeze({
    candidate,
    files: Object.freeze(files),
    kind: "m5a-candidate-policy-source",
    schemaVersion: 1,
  });
}

export async function readM5ACandidateToolchainPolicy(options = {}) {
  const source = options.source ??
    await readM5ACandidatePolicySource(options);
  return Object.freeze({
    policy: deriveM5AToolchainPolicyFromSource(source),
    source,
  });
}

export async function readM5AToolchainPolicy(options = {}) {
  let candidate = options.candidate;
  if (candidate === undefined) {
    const repositoryRoot = resolve(
      options.repositoryRoot ?? repositoryRootDefault,
    );
    const executable = await exactGitExecutable();
    candidate = (await gitBytes(
      executable,
      repositoryRoot,
      ["rev-parse", "HEAD"],
    )).toString("utf8").trim();
  }
  return (await readM5ACandidateToolchainPolicy({
    ...options,
    candidate,
  })).policy;
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxSourceBytes * 2) invalidSource();
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n")) invalidSource();
  try {
    return JSON.parse(text);
  } catch {
    invalidSource();
  }
}

if (process.argv[1] === scriptPath) {
  try {
    if (
      process.argv.length !== 3 ||
      process.argv[2] !== "--candidate-source-stdin"
    ) {
      invalidSource();
    }
    const policy = deriveM5AToolchainPolicyFromSource(await readStdin());
    process.stdout.write(`${JSON.stringify(policy)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
