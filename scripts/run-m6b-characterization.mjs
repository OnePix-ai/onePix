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
  DIGITAL_HUMAN_SCENARIO_IDS,
  assertRepeatedDigitalHumanCharacterization,
  canonicalDigitalHumanCharacterizationJson,
  compareDigitalHumanCharacterizations,
  createDigitalHumanCharacterizationGolden,
} from "./m6b/digital-human-characterization.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "m6b");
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
        rejectPromise(new Error("M6B characterization child output exceeded its budget"));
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
        `M6B characterization child failed (${code ?? signal ?? "unknown"})\n${output}`,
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

async function requirePinnedReference() {
  await access(
    join(repositoryRoot, "reference", "python", "tests", "fixtures", "scenarios.json"),
    fsConstants.R_OK,
  ).catch(() => {
    throw new Error("M6B pinned Python scenario catalog is unavailable");
  });
}

function parseMode(args) {
  if (args.length === 0) return "check";
  if (
    args.length === 2 &&
    args[0] === "--write" &&
    args[1] === "--accept-reviewed-output"
  ) return "write";
  throw new Error(
    "Usage: node scripts/run-m6b-characterization.mjs [--write --accept-reviewed-output]",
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
      throw new Error(`M6B golden fixture is missing: ${name}`);
    }
    if (!actual.equals(expected)) {
      throw new Error(`M6B golden fixture is stale: ${name}`);
    }
  }
}

async function runScenario(scenarioId, temporaryRoot) {
  const slug = scenarioId.slice("digital-human.".length);
  const inputPath = join(fixtureRoot, `digital-human-${slug}.input.json`);
  const runRoot = join(temporaryRoot, slug);
  const outputs = {
    pythonA: join(runRoot, "python-a", "result.json"),
    pythonB: join(runRoot, "python-b", "result.json"),
    typescriptA: join(runRoot, "typescript-a", "result.json"),
    typescriptB: join(runRoot, "typescript-b", "result.json"),
  };
  const pythonScript = join(
    repositoryRoot,
    "scripts",
    "m6b",
    "run-digital-human-python.py",
  );
  for (const [name, output] of Object.entries({
    pythonA: outputs.pythonA,
    pythonB: outputs.pythonB,
  })) {
    await runBounded("python3", [
      pythonScript,
      "--input",
      inputPath,
      "--output",
      output,
      "--work-root",
      join(runRoot, `${name}-work`),
    ], repositoryRoot);
  }
  const typescriptScript = join(
    repositoryRoot,
    "scripts",
    "m6b",
    "run-digital-human-typescript.mjs",
  );
  const loader = join(
    repositoryRoot,
    "scripts",
    "m6a",
    "register-asset-typescript-loader.mjs",
  );
  for (const [name, output] of Object.entries({
    typescriptA: outputs.typescriptA,
    typescriptB: outputs.typescriptB,
  })) {
    await runBounded(process.execPath, [
      "--import",
      loader,
      typescriptScript,
      "--input",
      inputPath,
      "--output",
      output,
      "--work-root",
      join(runRoot, `${name}-work`),
    ], repositoryRoot);
  }
  const [pythonA, pythonB, typescriptA, typescriptB, inputBytes] = await Promise.all([
    readFile(outputs.pythonA),
    readFile(outputs.pythonB),
    readFile(outputs.typescriptA),
    readFile(outputs.typescriptB),
    readFile(inputPath),
  ]);
  const canonicalInput = Buffer.from(canonicalDigitalHumanCharacterizationJson(
    JSON.parse(inputBytes.toString("utf8")),
  ));
  if (!canonicalInput.equals(inputBytes)) {
    throw new Error(`M6B input fixture is not canonical: ${scenarioId}`);
  }
  return {
    compared: compareDigitalHumanCharacterizations(
      JSON.parse(pythonA.toString("utf8")),
      JSON.parse(typescriptA.toString("utf8")),
    ),
    inputBytes,
    pythonRepeatSha256: assertRepeatedDigitalHumanCharacterization(
      "python",
      pythonA,
      pythonB,
    ),
    typescriptRepeatSha256: assertRepeatedDigitalHumanCharacterization(
      "typescript",
      typescriptA,
      typescriptB,
    ),
  };
}

export async function runM6BCharacterization({ mode = "check" } = {}) {
  if (mode !== "check" && mode !== "write") throw new Error("Invalid M6B mode");
  await requirePinnedReference();
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-m6b-characterization-"));
  try {
    const scenarios = [];
    for (const scenarioId of DIGITAL_HUMAN_SCENARIO_IDS) {
      scenarios.push(await runScenario(scenarioId, temporaryRoot));
    }
    const golden = createDigitalHumanCharacterizationGolden({ scenarios });
    await compareOrWriteGolden(golden.files, mode);
    return golden.manifest;
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const manifest = await runM6BCharacterization({
      mode: parseMode(process.argv.slice(2)),
    });
    console.log(
      `M6B_CHARACTERIZATION_PASS scenarios=${manifest.scenarios.length} ` +
      `network=${manifest.network_calls} paid=${manifest.paid_provider_calls}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
