import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  readFrozenEntry,
  readFrozenEntrySnapshot,
} from "./compatibility/frozen-run.mjs";
import {
  assertRepeatedActionTransferCharacterization,
  compareActionTransferCharacterizations,
  createActionTransferCharacterizationGolden,
} from "./quality/action-transfer-pipeline/action-transfer-characterization.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "action-transfer-pipeline");

function exact(value, keys, label) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...keys].sort())
  ) throw new Error(`Action Transfer pipeline ${label} fields differ`);
  return value;
}

function legacyInputFromFrozenFixture(value) {
  return Object.freeze({
    character_image: "resource:character-image",
    declared_reference_duration_seconds: value.reference_duration_seconds,
    prompt: value.prompt,
    reference_video: "resource:reference-video",
    selection: Object.freeze({ ...value.selection }),
  });
}

async function run(args) {
  await new Promise((yes, no) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(
      ([key]) => !/(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|SECRET)$/iu.test(key),
    ));
    const child = spawn(process.execPath, args, {
      cwd: repositoryRoot,
      env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.once("error", no);
    child.once("close", (code, signal) => {
      if (code === 0 && signal === null) yes();
      else no(new Error(
        `Action Transfer pipeline characterization child failed (${code ?? signal ?? "unknown"})\n` +
        Buffer.concat(chunks).toString("utf8").slice(-16384),
      ));
    });
  });
}

function parseMode(args) {
  if (args.length === 0) return "check";
  throw new Error("Action Transfer pipeline characterization evidence is frozen; write mode is unavailable");
}

export async function runActionTransferPipelineCharacterization({
  mode = "check",
  mapTypescriptResult = (value) => value,
} = {}) {
  if (mode !== "check") throw new Error("Invalid Action Transfer pipeline mode");
  const manifest = exact(
    JSON.parse(await readFile(join(fixtureRoot, "manifest.json"), "utf8")),
    ["network_calls", "paid_provider_calls", "pipeline", "scenarios", "schema_version", "security_differences"],
    "manifest",
  );
  const scenario = manifest.scenarios[0];
  exact(scenario, ["id", "input", "output", "runs"], "scenario");
  exact(scenario.runs, ["legacy", "typescript"], "scenario runs");
  const security = await readFrozenEntry(fixtureRoot, manifest.security_differences);
  exact(security, ["differences", "schema_version"], "security evidence");
  for (const item of security.differences) {
    exact(item, ["id", "legacy", "pointer", "typescript"], "security difference");
  }
  const [input, output] = await Promise.all([
    readFrozenEntrySnapshot(fixtureRoot, scenario.input),
    readFrozenEntry(fixtureRoot, scenario.output),
  ]);
  const root = await mkdtemp(join(tmpdir(), "onepix-action-transfer-pipeline-characterization-"));
  try {
    const script = join(repositoryRoot, "scripts", "quality", "action-transfer-pipeline", "run-action-transfer-typescript.mjs");
    const loader = join(repositoryRoot, "scripts", "quality", "asset-pipeline", "register-asset-typescript-loader.mjs");
    const firstRoot = join(root, "typescript-a");
    const secondRoot = join(root, "typescript-b");
    const firstPath = join(firstRoot, "result.json");
    const secondPath = join(secondRoot, "result.json");
    for (const [runRoot, outputPath] of [[firstRoot, firstPath], [secondRoot, secondPath]]) {
      const inputPath = join(runRoot, "input.json");
      await mkdir(runRoot, { recursive: true });
      await writeFile(inputPath, input.bytes);
      await run([
        "--import", loader,
        script,
        "--input", inputPath,
        "--output", outputPath,
        "--work-root", join(runRoot, "work"),
      ]);
    }
    const [first, second] = await Promise.all([readFile(firstPath), readFile(secondPath)]);
    const typescriptRepeatSha256 = assertRepeatedActionTransferCharacterization(
      "typescript",
      first,
      second,
    );
    const typescript = mapTypescriptResult(JSON.parse(first.toString("utf8")));
    const legacy = {
      ...output,
      implementation: "legacy",
      input: legacyInputFromFrozenFixture(input.value),
      security_model: Object.fromEntries(security.differences.map((item) => [
        item.pointer.slice("security_model.".length),
        item.legacy,
      ])),
    };
    const golden = createActionTransferCharacterizationGolden({
      scenarios: [{
        compared: compareActionTransferCharacterizations(legacy, typescript),
        inputBytes: input.bytes,
        legacyRepeatSha256: scenario.runs.legacy.repeat_sha256,
        typescriptRepeatSha256,
      }],
    });
    for (const [name, bytes] of Object.entries(golden.files)) {
      if (!(await readFile(join(fixtureRoot, name))).equals(bytes)) {
        throw new Error(`Action Transfer pipeline golden fixture is stale: ${name}`);
      }
    }
    return golden.manifest;
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const manifest = await runActionTransferPipelineCharacterization({ mode: parseMode(process.argv.slice(2)) });
    console.log(`ACTION_TRANSFER_PIPELINE_CHARACTERIZATION_PASS scenarios=${manifest.scenarios.length} network=${manifest.network_calls} paid=${manifest.paid_provider_calls}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
