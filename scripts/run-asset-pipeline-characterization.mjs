import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readFrozenEntry, readFrozenEntrySnapshot } from "./compatibility/frozen-run.mjs";
import {
  assertRepeatedAssetCharacterization,
  compareAssetCharacterizations,
  createAssetCharacterizationGolden,
} from "./quality/asset-pipeline/asset-characterization.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "asset-pipeline");
const maximumOutputBytes = 8 * 1024 * 1024;

function exact(value, keys, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
    JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...keys].sort())) {
    throw new Error(`Asset pipeline ${label} fields differ`);
  }
  return value;
}

function legacyInputFromFrozenFixture(value) {
  return Object.freeze({
    assets: Object.freeze(value.assets.map(({ asset_id, display_name, kind }) =>
      Object.freeze({ asset_id, display_name, kind }))),
    intent: value.intent,
    target_duration_seconds: value.target_duration_seconds,
    title: value.title,
  });
}

async function runBounded(args) {
  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, args, { cwd: repositoryRoot, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = []; let size = 0;
    const collect = (chunk) => { size += chunk.length; if (size > maximumOutputBytes) { child.kill("SIGKILL"); rejectPromise(new Error("Asset pipeline characterization child output exceeded its budget")); } else chunks.push(chunk); };
    child.stdout.on("data", collect); child.stderr.on("data", collect); child.once("error", rejectPromise);
    child.once("close", (code, signal) => {
      if (code === 0 && signal === null) resolvePromise();
      else rejectPromise(new Error(`Asset pipeline characterization child failed (${code ?? signal ?? "unknown"})\n${Buffer.concat(chunks).toString("utf8").slice(-16384)}`));
    });
  });
}

async function writeAtomic(path, bytes) { await mkdir(dirname(path), { recursive: true }); await writeFile(`${path}.tmp`, bytes); await rename(`${path}.tmp`, path); }
function parseMode(args) { if (args.length === 0) return "check"; if (args.length === 2 && args[0] === "--write" && args[1] === "--accept-reviewed-output") return "write"; throw new Error("Usage: node scripts/run-asset-pipeline-characterization.mjs [--write --accept-reviewed-output]"); }
async function compareOrWriteGolden(files, mode) { for (const [name, expected] of Object.entries(files)) { const path = join(fixtureRoot, name); if (mode === "write") await writeAtomic(path, expected); else if (!(await readFile(path)).equals(expected)) throw new Error(`Asset pipeline golden fixture is stale: ${name}`); } }

async function frozenBaseline() {
  const manifest = exact(JSON.parse(await readFile(join(fixtureRoot, "manifest.json"), "utf8")), ["fixtures", "pipeline", "runs", "safety", "scenario_id", "schema_version"], "manifest");
  exact(manifest.runs, ["legacy", "typescript"], "manifest runs");
  const input = await readFrozenEntrySnapshot(fixtureRoot, manifest.fixtures.input);
  const output = await readFrozenEntry(fixtureRoot, manifest.fixtures.output);
  const trace = await readFrozenEntry(fixtureRoot, manifest.fixtures.trace);
  const security = await readFrozenEntry(fixtureRoot, manifest.fixtures.security_differences);
  exact(security, ["differences", "schema_version"], "security evidence");
  if (!Array.isArray(security.differences) || security.differences.some((item) => { exact(item, ["id", "legacy", "pointer", "typescript"], "security difference"); return false; })) throw new Error("Asset pipeline security evidence is invalid");
  return { input, output, trace, manifest, security };
}

export async function runAssetPipelineCharacterization({
  mode = "check",
  mapTypescriptResult = (value) => value,
} = {}) {
  if (mode !== "check" && mode !== "write") throw new Error("Invalid Asset pipeline mode");
  const baseline = await frozenBaseline();
  const root = await mkdtemp(join(tmpdir(), "onepix-asset-pipeline-characterization-"));
  try {
    const script = join(repositoryRoot, "scripts", "quality", "asset-pipeline", "run-asset-typescript.mjs"); const loader = join(repositoryRoot, "scripts", "quality", "asset-pipeline", "register-asset-typescript-loader.mjs");
    const firstRoot = join(root, "typescript-a"); const secondRoot = join(root, "typescript-b");
    const firstPath = join(firstRoot, "result.json"); const secondPath = join(secondRoot, "result.json");
    for (const [runRoot, output] of [[firstRoot, firstPath], [secondRoot, secondPath]]) {
      const inputPath = join(runRoot, "input.json");
      await mkdir(runRoot, { recursive: true });
      await writeFile(inputPath, baseline.input.bytes);
      await runBounded(["--import", loader, script, "--input", inputPath, "--output", output]);
    }
    const [first, second] = await Promise.all([readFile(firstPath), readFile(secondPath)]);
    const typescriptRepeatSha256 = assertRepeatedAssetCharacterization("typescript", first, second);
    const typescript = mapTypescriptResult(JSON.parse(first.toString("utf8")));
    const legacy = { implementation: "legacy", input: legacyInputFromFrozenFixture(baseline.input.value), output: baseline.output, safety: baseline.manifest.safety, scenario_id: baseline.manifest.scenario_id, schema_version: 1, security_model: Object.fromEntries(baseline.security.differences.map((item) => [item.pointer.slice("security_model.".length), item.legacy])), trace: baseline.trace };
    const compared = compareAssetCharacterizations(legacy, typescript);
    const golden = createAssetCharacterizationGolden({ compared, inputBytes: baseline.input.bytes, legacyRepeatSha256: baseline.manifest.runs.legacy.repeat_sha256, typescriptRepeatSha256 });
    await compareOrWriteGolden(golden.files, mode); return golden.manifest;
  } finally { await rm(root, { force: true, recursive: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) { try { const manifest = await runAssetPipelineCharacterization({ mode: parseMode(process.argv.slice(2)) }); console.log(`ASSET_PIPELINE_CHARACTERIZATION_PASS ${manifest.scenario_id} network=${manifest.safety.network_calls} paid=${manifest.safety.paid_provider_calls}`); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; } }
