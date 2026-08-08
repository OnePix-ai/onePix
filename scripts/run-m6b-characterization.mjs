import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFrozenEntry } from "./compatibility/frozen-run.mjs";
import { DIGITAL_HUMAN_SCENARIO_IDS, assertRepeatedDigitalHumanCharacterization, compareDigitalHumanCharacterizations, createDigitalHumanCharacterizationGolden } from "./m6b/digital-human-characterization.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "m6b");
function exact(value, keys, label) { if (value === null || typeof value !== "object" || Array.isArray(value) || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...keys].sort())) throw new Error(`M6B ${label} fields differ`); return value; }
async function run(args) { await new Promise((yes, no) => { const child = spawn(process.execPath, args, { cwd: repositoryRoot, shell: false, stdio: ["ignore", "pipe", "pipe"] }); const chunks = []; child.stdout.on("data", (x) => chunks.push(x)); child.stderr.on("data", (x) => chunks.push(x)); child.once("error", no); child.once("close", (code, signal) => code === 0 && signal === null ? yes() : no(new Error(`M6B child failed (${code ?? signal ?? "unknown"})\n${Buffer.concat(chunks).toString("utf8").slice(-16384)}`))); }); }
function parseMode(args) { if (args.length === 0) return "check"; throw new Error("M6B characterization evidence is frozen; write mode is unavailable"); }
async function baseline() { const manifest = exact(JSON.parse(await readFile(join(fixtureRoot, "manifest.json"), "utf8")), ["network_calls", "paid_provider_calls", "pipeline", "scenarios", "schema_version", "security_differences"], "manifest"); const security = await readFrozenEntry(fixtureRoot, manifest.security_differences); exact(security, ["differences", "schema_version"], "security evidence"); for (const item of security.differences) exact(item, ["id", "legacy", "pointer", "typescript"], "security difference"); for (const scenario of manifest.scenarios) { exact(scenario, ["id", "input", "output", "runs"], "scenario"); exact(scenario.runs, ["legacy", "typescript"], "scenario runs"); } return { manifest, security }; }
export async function runM6BCharacterization({ mode = "check" } = {}) {
  if (mode !== "check") throw new Error("Invalid M6B mode");
  const frozen = await baseline(); const root = await mkdtemp(join(tmpdir(), "onepix-m6b-characterization-"));
  try {
    const script = join(repositoryRoot, "scripts", "m6b", "run-digital-human-typescript.mjs"); const loader = join(repositoryRoot, "scripts", "m6a", "register-asset-typescript-loader.mjs"); const scenarios = [];
    for (const id of DIGITAL_HUMAN_SCENARIO_IDS) {
      const scenario = frozen.manifest.scenarios.find((candidate) => candidate.id === id); if (scenario === undefined) throw new Error(`M6B missing scenario: ${id}`);
      const [, output] = await Promise.all([readFrozenEntry(fixtureRoot, scenario.input), readFrozenEntry(fixtureRoot, scenario.output)]);
      const slug = id.slice("digital-human.".length); const firstPath = join(root, slug, "typescript-a", "result.json"); const secondPath = join(root, slug, "typescript-b", "result.json");
      for (const path of [firstPath, secondPath]) await run(["--import", loader, script, "--input", join(fixtureRoot, scenario.input.path), "--output", path, "--work-root", join(root, slug, path === firstPath ? "a-work" : "b-work")]);
      const [first, second] = await Promise.all([readFile(firstPath), readFile(secondPath)]); const typescript = JSON.parse(first.toString("utf8")); const legacy = { ...output, implementation: "legacy", input: typescript.input, security_model: Object.fromEntries(frozen.security.differences.map((item) => [item.pointer.slice("security_model.".length), item.legacy])) };
      scenarios.push({ compared: compareDigitalHumanCharacterizations(legacy, typescript), inputBytes: await readFile(join(fixtureRoot, scenario.input.path)), legacyRepeatSha256: scenario.runs.legacy.repeat_sha256, typescriptRepeatSha256: assertRepeatedDigitalHumanCharacterization("typescript", first, second) });
    }
    const golden = createDigitalHumanCharacterizationGolden({ scenarios }); for (const [name, bytes] of Object.entries(golden.files)) if (!(await readFile(join(fixtureRoot, name))).equals(bytes)) throw new Error(`M6B golden fixture is stale: ${name}`); return golden.manifest;
  } finally { await rm(root, { force: true, recursive: true }); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) { try { const manifest = await runM6BCharacterization({ mode: parseMode(process.argv.slice(2)) }); console.log(`M6B_CHARACTERIZATION_PASS scenarios=${manifest.scenarios.length} network=${manifest.network_calls} paid=${manifest.paid_provider_calls}`); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; } }
