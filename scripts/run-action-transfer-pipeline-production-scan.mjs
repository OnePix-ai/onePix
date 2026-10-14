import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assertCanonicalLocalTaskFixtureRouting, assertCanonicalProviderTaskFixtureRouting } from "./run-digital-human-pipeline-production-scan.mjs";
import { scanImageToVideoPipelineProductionSources } from "./run-image-to-video-pipeline-production-scan.mjs";

export async function scanActionTransferPipelineProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanImageToVideoPipelineProductionSources;
  await scanBaseline(root);

  const readText = options.readText ?? ((path) => readFile(path, "utf8"));
  const utilitySource = await readText(
    join(root, "packages", "node-engine", "src", "internal", "utility", "assembly.ts"),
  );
  assertActionTransferFixtureGuard(utilitySource);
  if (
    /run-action-transfer-python|run-action-transfer-pipeline-characterization|python(?:3)?\s+-m/iu
      .test(utilitySource)
  ) {
    throw new Error("Action Transfer pipeline Python characterization reached production registration");
  }

  const readFixtureSetting = options.readFixtureSetting ??
    await loadFixtureSetting(root);
  for (const value of [undefined, "", "1"]) {
    if (readFixtureSetting("packaged", value) !== false) {
      throw new Error("Action Transfer pipeline packaged fixture capability must remain disabled");
    }
  }
  if (
    readFixtureSetting("development", undefined) !== false ||
    readFixtureSetting("development", "") !== false ||
    readFixtureSetting("development", "1") !== true
  ) {
    throw new Error("Action Transfer pipeline development fixture capability contract is invalid");
  }
  return "pass";
}

function assertActionTransferFixtureGuard(source) {
  if (
    !/const\s+localTaskFixtures\s*=\s*readUtilityProviderTaskFixtureSetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_E2E_TEST_MODE\s*,\s*fixtureCapabilities\s*,\s*process\.env\.ONEPIX_LOCAL_TASK_FIXTURES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("Action Transfer pipeline local-task fixture isolation guard is missing");
  }
  assertCanonicalLocalTaskFixtureRouting(source, "Action Transfer pipeline");
  if (
    !/const\s+fixtureActionTransferTask\s*=\s*fixtureVideoBytes\s*===\s*undefined\s*\?/u
      .test(source) ||
    !/createUtilityFixtureActionTransferServices\(/u.test(source)
  ) {
    throw new Error("Action Transfer pipeline deterministic Action Transfer registration guard is missing");
  }
  assertCanonicalProviderTaskFixtureRouting(source, "Action Transfer pipeline");
  if (
    !/const\s+runtimeProviderHost\s*=\s*fixtureCapabilities\s*\?/u.test(source) ||
    !/listActionTransferCapabilities:\s*async\s*\(\)\s*=>\s*\n?\s*Object\.freeze\(\[fixtureActionTransferCapability\]\)/u
      .test(source)
  ) {
    throw new Error("Action Transfer pipeline Action Transfer fixture catalog guard is missing");
  }
}

async function loadFixtureSetting(repositoryRoot) {
  const moduleUrl = pathToFileURL(join(
    repositoryRoot,
    "packages",
    "node-engine",
    "src",
    "internal",
    "utility-execution-mode.ts",
  ));
  moduleUrl.searchParams.set("action-transfer-pipeline-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (typeof module.readUtilityFixtureCapabilitySetting !== "function") {
    throw new Error("Action Transfer pipeline fixture capability reader is unavailable");
  }
  return module.readUtilityFixtureCapabilitySetting;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanActionTransferPipelineProductionSources(resolve(import.meta.dirname, ".."));
    console.log("ACTION_TRANSFER_PIPELINE_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
