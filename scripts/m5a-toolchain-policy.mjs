import { lstat, readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRootDefault = dirname(dirname(scriptPath));
const rootRequire = createRequire(join(repositoryRootDefault, "package.json"));
const { parseDocument } = rootRequire("yaml");
const pnpmVersionPattern =
  /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;
const actionSetupPattern =
  /^pnpm\/action-setup@([a-f0-9]{40})$/u;

async function readRegularText(path) {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new TypeError("M5A repository toolchain policy is invalid");
  }
  return readFile(path, "utf8");
}

function collectActionSetupSteps(workflow) {
  const steps = [];
  const pending = [workflow];
  let visited = 0;
  while (pending.length > 0) {
    const value = pending.pop();
    visited += 1;
    if (visited > 10_000) {
      throw new TypeError("M5A repository toolchain policy is invalid");
    }
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index -= 1) {
        pending.push(value[index]);
      }
      continue;
    }
    if (value === null || typeof value !== "object") continue;
    if (
      typeof value.uses === "string" &&
      value.uses.startsWith("pnpm/action-setup@")
    ) {
      steps.push(value);
    }
    for (const child of Object.values(value)) pending.push(child);
  }
  return steps;
}

function parseWorkflow(source) {
  const document = parseDocument(source, {
    maxAliasCount: 0,
    prettyErrors: false,
  });
  if (document.errors.length > 0) {
    throw new TypeError("M5A repository toolchain policy is invalid");
  }
  const workflow = document.toJS({ maxAliasCount: 0 });
  if (workflow === null || typeof workflow !== "object") {
    throw new TypeError("M5A repository toolchain policy is invalid");
  }
  return workflow;
}

export async function readM5AToolchainPolicy(options = {}) {
  const repositoryRoot = resolve(
    options.repositoryRoot ?? repositoryRootDefault,
  );
  let manifest;
  try {
    manifest = JSON.parse(
      await readRegularText(join(repositoryRoot, "package.json")),
    );
  } catch {
    throw new TypeError("M5A repository toolchain policy is invalid");
  }
  const pnpmVersion =
    typeof manifest?.packageManager === "string"
      ? /^pnpm@(.+)$/u.exec(manifest.packageManager)?.[1]
      : undefined;
  if (
    pnpmVersion === undefined ||
    !pnpmVersionPattern.test(pnpmVersion)
  ) {
    throw new TypeError("M5A repository toolchain policy is invalid");
  }

  const workflowsRoot = join(repositoryRoot, ".github", "workflows");
  let entries;
  try {
    entries = await readdir(workflowsRoot, { withFileTypes: true });
  } catch {
    throw new TypeError("M5A repository toolchain policy is invalid");
  }
  const workflowFiles = entries
    .filter((entry) => [".yaml", ".yml"].includes(extname(entry.name)))
    .sort((left, right) => left.name.localeCompare(right.name));
  if (
    workflowFiles.length === 0 ||
    workflowFiles.some((entry) => !entry.isFile() || entry.isSymbolicLink())
  ) {
    throw new TypeError("M5A repository toolchain policy is invalid");
  }

  const setupShas = new Set();
  let workflowSetupCount = 0;
  for (const entry of workflowFiles) {
    let workflow;
    try {
      workflow = parseWorkflow(
        await readRegularText(join(workflowsRoot, entry.name)),
      );
    } catch {
      throw new TypeError("M5A repository toolchain policy is invalid");
    }
    for (const step of collectActionSetupSteps(workflow)) {
      const actionSha = actionSetupPattern.exec(step.uses)?.[1];
      if (
        actionSha === undefined ||
        step.with === null ||
        typeof step.with !== "object" ||
        step.with.version !== pnpmVersion
      ) {
        throw new TypeError("M5A repository toolchain policy is invalid");
      }
      setupShas.add(actionSha);
      workflowSetupCount += 1;
    }
  }
  if (workflowSetupCount === 0 || setupShas.size !== 1) {
    throw new TypeError("M5A repository toolchain policy is invalid");
  }

  return Object.freeze({
    actionSetupSha: [...setupShas][0],
    kind: "m5a-repository-toolchain-policy",
    pnpmVersion,
    schemaVersion: 1,
    workflowSetupCount,
  });
}

if (process.argv[1] === scriptPath) {
  try {
    const policy = await readM5AToolchainPolicy();
    process.stdout.write(`${JSON.stringify(policy)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
