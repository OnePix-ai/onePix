import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertRepeatedAssetCharacterization,
  compareAssetCharacterizations,
  createAssetCharacterizationGolden,
} from "./m6a/asset-characterization.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const pythonRoot = resolve(repositoryRoot, "../Pixelle-Video");
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "m6a");
const inputPath = join(fixtureRoot, "asset-mixed.input.json");
const maximumOutputBytes = 8 * 1_024 * 1_024;

function childEnvironment() {
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (/(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|SECRET)$/iu.test(key)) {
      delete environment[key];
    }
  }
  environment.NO_PROXY = "*";
  environment.no_proxy = "*";
  return environment;
}

async function runBounded(executable, args, cwd) {
  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(executable, args, {
      cwd,
      env: childEnvironment(),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    let size = 0;
    const collect = (chunk) => {
      size += chunk.length;
      if (size > maximumOutputBytes) {
        child.kill("SIGKILL");
        rejectPromise(new Error("M6A characterization child output exceeded its budget"));
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", rejectPromise);
    child.once("close", (code, signal) => {
      if (code === 0 && signal === null) {
        resolvePromise();
        return;
      }
      const output = Buffer.concat(chunks).toString("utf8").slice(-16_384);
      rejectPromise(new Error(
        `M6A characterization child failed (${code ?? signal ?? "unknown"})\n${output}`,
      ));
    });
  });
}

async function writeAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, bytes);
  await rename(temporary, path);
}

async function requirePythonReference() {
  try {
    await access(join(pythonRoot, "pyproject.toml"), fsConstants.R_OK);
  } catch {
    throw new Error(`M6A Python reference is unavailable at ${pythonRoot}`);
  }
}

function parseMode(args) {
  if (args.length === 0) return "check";
  if (args.length === 2 && args[0] === "--write" && args[1] === "--accept-reviewed-output") {
    return "write";
  }
  throw new Error(
    "Usage: node scripts/run-m6a-characterization.mjs [--write --accept-reviewed-output]",
  );
}

async function compareOrWriteGolden(files, mode) {
  for (const [name, expected] of Object.entries(files)) {
    const path = join(fixtureRoot, name);
    if (mode === "write") {
      await writeAtomic(path, expected);
      continue;
    }
    let actual;
    try {
      actual = await readFile(path);
    } catch {
      throw new Error(`M6A golden fixture is missing: ${name}`);
    }
    if (!actual.equals(expected)) {
      throw new Error(`M6A golden fixture is stale: ${name}`);
    }
  }
}

export async function runM6ACharacterization({ mode = "check" } = {}) {
  if (mode !== "check" && mode !== "write") throw new Error("Invalid M6A mode");
  await requirePythonReference();
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-m6a-characterization-"));
  try {
    const outputs = {
      pythonA: join(temporaryRoot, "python-a.json"),
      pythonB: join(temporaryRoot, "python-b.json"),
      typescriptA: join(temporaryRoot, "typescript-a.json"),
      typescriptB: join(temporaryRoot, "typescript-b.json"),
    };
    const pythonScript = join(
      repositoryRoot,
      "reference",
      "python",
      "scripts",
      "characterization",
      "run_asset_reference.py",
    );
    for (const output of [outputs.pythonA, outputs.pythonB]) {
      await runBounded("uv", [
        "run",
        "--no-sync",
        "python",
        pythonScript,
        "--input",
        inputPath,
        "--output",
        output,
      ], pythonRoot);
    }
    const typescriptScript = join(repositoryRoot, "scripts", "m6a", "run-asset-typescript.mjs");
    const loader = join(repositoryRoot, "scripts", "m6a", "register-asset-typescript-loader.mjs");
    for (const output of [outputs.typescriptA, outputs.typescriptB]) {
      await runBounded(process.execPath, [
        "--import",
        loader,
        typescriptScript,
        "--input",
        inputPath,
        "--output",
        output,
      ], repositoryRoot);
    }

    const [pythonA, pythonB, typescriptA, typescriptB, inputBytes] = await Promise.all([
      readFile(outputs.pythonA),
      readFile(outputs.pythonB),
      readFile(outputs.typescriptA),
      readFile(outputs.typescriptB),
      readFile(inputPath),
    ]);
    const pythonRepeatSha256 = assertRepeatedAssetCharacterization(
      "python",
      pythonA,
      pythonB,
    );
    const typescriptRepeatSha256 = assertRepeatedAssetCharacterization(
      "typescript",
      typescriptA,
      typescriptB,
    );
    const compared = compareAssetCharacterizations(
      JSON.parse(pythonA.toString("utf8")),
      JSON.parse(typescriptA.toString("utf8")),
    );
    const golden = createAssetCharacterizationGolden({
      compared,
      inputBytes,
      pythonRepeatSha256,
      typescriptRepeatSha256,
    });
    await compareOrWriteGolden(golden.files, mode);
    return golden.manifest;
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const manifest = await runM6ACharacterization({ mode: parseMode(process.argv.slice(2)) });
    console.log(
      `M6A_CHARACTERIZATION_PASS ${manifest.scenario_id} ` +
      `network=${manifest.safety.network_calls} paid=${manifest.safety.paid_provider_calls}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
