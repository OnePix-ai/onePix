import { createHash } from "node:crypto";

import { runPROVIDER_COREBoundedProcess } from "./bounded-process.mjs";

export const POLICY_ROOTS = Object.freeze([
  "package.json",
  "pnpm-lock.yaml",
  "scripts/quality/provider-core/toolchain-policy.json",
  ".github/workflows",
]);

const candidatePattern = /^[a-f0-9]{40}$/u;
const blobPattern = /^[a-f0-9]{40}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const workflowPathPattern = /^\.github\/workflows\/[^/\0]+\.(?:yaml|yml)$/u;
const actionPattern = /^[^/@\s]+\/[^/@\s]+@[a-f0-9]{40}$/u;
const pnpmVersionPattern = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;
const policyManifestPath = "scripts/quality/provider-core/toolchain-policy.json";
const maxFiles = 64;
const maxBytes = 8 * 1024 * 1024;
const maxFileBytes = 4 * 1024 * 1024;

function invalidSource() {
  throw new TypeError("PROVIDER_CORE candidate policy source is invalid");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function gitBlobId(value) {
  const bytes = Buffer.from(value);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

function allowedPath(path) {
  return POLICY_ROOTS.includes(path) || workflowPathPattern.test(path);
}

export function parseBoundedTree(listing, options = {}) {
  const maximumFiles = options.maxFiles ?? maxFiles;
  const maximumBytes = options.maxBytes ?? maxBytes;
  const source = Buffer.from(listing);
  if (source.length > maximumBytes * 2) invalidSource();
  if (source.length === 0 || source[source.length - 1] !== 0) invalidSource();
  const records = source.subarray(0, -1).toString("utf8").split("\0");
  if (records.some((record) => record === "")) invalidSource();
  const entries = [];
  let bytes = 0;
  for (const record of records) {
    const match = /^(100644|100755) blob ([a-f0-9]{40}) +([0-9]+)\t([^\0]+)$/u.exec(record);
    if (match === null || !allowedPath(match[4])) invalidSource();
    const size = Number(match[3]);
    if (!Number.isSafeInteger(size) || size < 0 || size > maxFileBytes) invalidSource();
    bytes += size;
    if (entries.length + 1 > maximumFiles) {
      throw new RangeError("PROVIDER_CORE candidate policy source exceeds file limit");
    }
    if (bytes > maximumBytes) {
      throw new RangeError("PROVIDER_CORE candidate policy source exceeds byte limit");
    }
    entries.push(Object.freeze({ blobId: match[2], path: match[4], size }));
  }
  if (entries.length === 0) invalidSource();
  entries.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  if (entries.some((entry, index) => index > 0 && entries[index - 1].path === entry.path)) invalidSource();
  return Object.freeze(entries);
}

async function spawnBatch(context, entries, spawnProcess) {
  const result = await runPROVIDER_COREBoundedProcess(
    context.gitExecutable,
    [
      "-C",
      context.repositoryRoot,
      "cat-file",
      "--batch",
    ],
    {
      cwd: context.repositoryRoot,
      env: context.gitEnvironment,
      input: entries.map(({ blobId }) => `${blobId}\n`).join(""),
      maxInputBytes: maxFiles * 41,
      maxStderrBytes: 64 * 1024,
      maxStdoutBytes: maxBytes + entries.length * 128,
      maxTotalBytes: maxBytes + entries.length * 128 + 64 * 1024,
      spawnProcess,
    },
  );
  if (result.code !== 0 || result.signal !== null) {
    throw new Error(
      result.stderr.toString("utf8") || "PROVIDER_CORE policy blob batch failed",
    );
  }
  return result.stdout;
}

export async function readBatch({ context, entries, spawnProcess }) {
  const output = Buffer.from(
    await spawnBatch(context, entries, spawnProcess),
  );
  let offset = 0;
  const files = [];
  for (const entry of entries) {
    const end = output.indexOf(0x0a, offset);
    if (end === -1) invalidSource();
    const header = output.subarray(offset, end).toString("utf8");
    offset = end + 1;
    const match = /^([a-f0-9]{40}) blob ([0-9]+)$/u.exec(header);
    if (match === null || match[1] !== entry.blobId || Number(match[2]) !== entry.size) invalidSource();
    const bodyEnd = offset + entry.size;
    if (bodyEnd >= output.length || output[bodyEnd] !== 0x0a) invalidSource();
    const bytes = output.subarray(offset, bodyEnd);
    if (gitBlobId(bytes) !== entry.blobId) invalidSource();
    files.push(Object.freeze({
      blobId: entry.blobId,
      contentBase64: bytes.toString("base64"),
      path: entry.path,
    }));
    offset = bodyEnd + 1;
  }
  if (offset !== output.length) invalidSource();
  return Object.freeze(files);
}

export async function readPROVIDER_CORECandidatePolicySource(context, dependencies = {}) {
  if (
    context === null ||
    typeof context !== "object" ||
    !candidatePattern.test(context.candidate ?? "") ||
    typeof context.repositoryRoot !== "string" ||
    typeof context.gitExecutable !== "string" ||
    context.gitEnvironment === null ||
    typeof context.gitEnvironment !== "object"
  ) invalidSource();
  const runGit = dependencies.runGit;
  if (typeof runGit !== "function") invalidSource();
  const listing = await runGit({
    args: [
      "-C",
      context.repositoryRoot,
      "ls-tree",
      "-rz",
      "-l",
      context.candidate,
      "--",
      ...POLICY_ROOTS,
    ],
    cwd: context.repositoryRoot,
    env: context.gitEnvironment,
    executable: context.gitExecutable,
  });
  const entries = parseBoundedTree(listing, { maxBytes, maxFiles });
  const batch = dependencies.readBatch ?? readBatch;
  const files = await batch({
    context,
    entries,
    spawnProcess: dependencies.spawnProcess,
  });
  return Object.freeze({
    candidate: context.candidate,
    files: Object.freeze([...files]),
    kind: "provider-core-candidate-policy-source",
    schemaVersion: 2,
  });
}

function decodeFiles(source) {
  if (
    !exactKeys(source, ["candidate", "files", "kind", "schemaVersion"]) ||
    source.kind !== "provider-core-candidate-policy-source" ||
    source.schemaVersion !== 2 ||
    !candidatePattern.test(source.candidate) ||
    !Array.isArray(source.files) || source.files.length < 4 || source.files.length > maxFiles
  ) invalidSource();
  const files = new Map();
  let total = 0;
  for (const entry of source.files) {
    if (!exactKeys(entry, ["blobId", "contentBase64", "path"]) || !blobPattern.test(entry.blobId) ||
      typeof entry.contentBase64 !== "string" || typeof entry.path !== "string" || !allowedPath(entry.path) || files.has(entry.path)) {
      invalidSource();
    }
    const bytes = Buffer.from(entry.contentBase64, "base64");
    if (bytes.toString("base64") !== entry.contentBase64 || bytes.length > maxFileBytes || gitBlobId(bytes) !== entry.blobId) invalidSource();
    total += bytes.length;
    if (total > maxBytes) invalidSource();
    files.set(entry.path, Object.freeze({ blobId: entry.blobId, bytes, sha256: sha256(bytes) }));
  }
  for (const required of ["package.json", "pnpm-lock.yaml", policyManifestPath]) {
    if (!files.has(required)) invalidSource();
  }
  if (![...files.keys()].some((path) => workflowPathPattern.test(path))) invalidSource();
  return files;
}

function parseJson(bytes) {
  try { return JSON.parse(bytes.toString("utf8")); } catch { invalidSource(); }
}

function validateManifest(value) {
  if (!exactKeys(value, ["actionSetupSha", "kind", "lockfileVersion", "pnpmVersion", "schemaVersion", "workflows"]) ||
    value.kind !== "provider-core-toolchain-policy-manifest" || value.schemaVersion !== 1 ||
    !candidatePattern.test(value.actionSetupSha) || !pnpmVersionPattern.test(value.pnpmVersion) ||
    value.lockfileVersion !== "9.0" || !Array.isArray(value.workflows) || value.workflows.length < 1 || value.workflows.length > maxFiles) {
    invalidSource();
  }
  let previous = "";
  for (const workflow of value.workflows) {
    if (!exactKeys(workflow, ["actions", "path", "setupCount", "sha256"]) || !workflowPathPattern.test(workflow.path) ||
      workflow.path <= previous || !Number.isSafeInteger(workflow.setupCount) || workflow.setupCount < 0 || workflow.setupCount > maxFiles || !sha256Pattern.test(workflow.sha256)) {
      invalidSource();
    }
    if (
      !Array.isArray(workflow.actions) ||
      workflow.actions.length < 1 ||
      workflow.actions.length > maxFiles
    ) {
      invalidSource();
    }
    let previousAction = "";
    let totalActions = 0;
    for (const action of workflow.actions) {
      if (
        !exactKeys(action, ["count", "uses"]) ||
        !actionPattern.test(action.uses) ||
        action.uses <= previousAction ||
        !Number.isSafeInteger(action.count) ||
        action.count < 1 ||
        action.count > maxFiles
      ) {
        invalidSource();
      }
      previousAction = action.uses;
      totalActions += action.count;
    }
    if (totalActions > maxFiles) invalidSource();
    previous = workflow.path;
  }
  return value;
}

function noCustomTags(node) {
  if (node === null || typeof node !== "object") return;
  if (typeof node.tag === "string" && node.tag.startsWith("!")) invalidSource();
  if (Array.isArray(node.items)) {
    for (const item of node.items) {
      noCustomTags(item?.key);
      noCustomTags(item?.value);
    }
  }
  noCustomTags(node.contents);
}

async function parseWorkflow(source) {
  const yaml = await import("yaml");
  const documents = yaml.parseAllDocuments(source, {
    maxAliasCount: 0,
    prettyErrors: false,
    strict: true,
    uniqueKeys: true,
  });
  if (documents.length !== 1 || documents[0].errors.length !== 0 || documents[0].warnings.length !== 0) invalidSource();
  noCustomTags(documents[0]);
  let value;
  try { value = documents[0].toJS({ maxAliasCount: 0 }); } catch { invalidSource(); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalidSource();
  return value;
}

function collectSteps(value, results = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectSteps(item, results);
    return results;
  }
  if (value === null || typeof value !== "object") return results;
  if (Object.hasOwn(value, "uses")) results.push(value);
  for (const child of Object.values(value)) collectSteps(child, results);
  return results;
}

export async function derivePROVIDER_COREToolchainPolicy(source) {
  const files = decodeFiles(source);
  const manifest = validateManifest(parseJson(files.get(policyManifestPath).bytes));
  const packageJson = parseJson(files.get("package.json").bytes);
  if (packageJson === null || typeof packageJson !== "object" || Array.isArray(packageJson) ||
    packageJson.packageManager !== `pnpm@${manifest.pnpmVersion}`) invalidSource();
  const lockfile = files.get("pnpm-lock.yaml").bytes.toString("utf8");
  if (/^lockfileVersion:\s*['"]?([^'"\s]+)['"]?\s*$/mu.exec(lockfile)?.[1] !== manifest.lockfileVersion) invalidSource();
  const workflowPaths = [...files.keys()].filter((path) => workflowPathPattern.test(path)).sort();
  if (JSON.stringify(workflowPaths) !== JSON.stringify(manifest.workflows.map(({ path }) => path))) invalidSource();
  let workflowSetupCount = 0;
  for (const expected of manifest.workflows) {
    const file = files.get(expected.path);
    if (file.sha256 !== expected.sha256) invalidSource();
    const steps = collectSteps(await parseWorkflow(file.bytes.toString("utf8")));
    let setups = 0;
    const observedActions = new Map();
    for (const step of steps) {
      if (typeof step.uses !== "string" || !actionPattern.test(step.uses)) invalidSource();
      observedActions.set(
        step.uses,
        (observedActions.get(step.uses) ?? 0) + 1,
      );
      const [action, sha] = step.uses.split("@");
      if (action !== "pnpm/action-setup") continue;
      if (sha !== manifest.actionSetupSha || step.with === null || typeof step.with !== "object" || Array.isArray(step.with) ||
        typeof step.with.version !== "string" || step.with.version !== manifest.pnpmVersion) invalidSource();
      setups += 1;
    }
    const normalizedActions = [...observedActions]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([uses, count]) => ({ count, uses }));
    if (JSON.stringify(normalizedActions) !== JSON.stringify(expected.actions)) {
      invalidSource();
    }
    if (setups !== expected.setupCount) invalidSource();
    workflowSetupCount += setups;
  }
  if (workflowSetupCount < 1 || workflowSetupCount > maxFiles) invalidSource();
  const sourceIdentity = [...files.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([path, file]) => ({
    blobId: file.blobId,
    path,
    sha256: file.sha256,
  }));
  const workflowIdentity = sourceIdentity.filter(({ path }) => workflowPathPattern.test(path));
  return Object.freeze({
    actionSetupSha: manifest.actionSetupSha,
    candidate: source.candidate,
    kind: "provider-core-repository-toolchain-policy",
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
