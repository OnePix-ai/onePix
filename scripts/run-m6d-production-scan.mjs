import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scanM6CProductionSources } from "./run-m6c-production-scan.mjs";

export async function scanM6DProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanM6CProductionSources;
  await scanBaseline(root);

  const utilitySource = await readFile(
    join(root, "apps", "desktop", "src", "utility", "index.ts"),
    "utf8",
  );
  assertActionTransferFixtureGuard(utilitySource);
  if (
    /run-action-transfer-python|run-m6d-characterization|python(?:3)?\s+-m/iu
      .test(utilitySource)
  ) {
    throw new Error("M6D Python characterization reached production registration");
  }

  const readFixtureSetting = options.readFixtureSetting ??
    await loadFixtureSetting(root);
  for (const value of [undefined, "", "1"]) {
    if (readFixtureSetting("packaged", value) !== false) {
      throw new Error("M6D packaged fixture capability must remain disabled");
    }
  }
  if (
    readFixtureSetting("development", undefined) !== false ||
    readFixtureSetting("development", "") !== false ||
    readFixtureSetting("development", "1") !== true
  ) {
    throw new Error("M6D development fixture capability contract is invalid");
  }
  return "pass";
}

function assertActionTransferFixtureGuard(source) {
  if (
    !/const\s+fixtureActionTransferTask\s*=\s*fixtureVideoBytes\s*===\s*undefined\s*\?/u
      .test(source) ||
    !/createUtilityFixtureActionTransferServices\(/u.test(source)
  ) {
    throw new Error("M6D deterministic Action Transfer registration guard is missing");
  }
  if (
    !/if\s*\(\s*id\s*===\s*["']action-transfer["']\s*\)\s*return\s+fixtureActionTransferTask/u
      .test(source)
  ) {
    throw new Error("M6D Action Transfer local task guard is missing");
  }
  if (
    !/providerTasks\s*:\s*fixtureCapabilities\s*\?\s*undefined\s*:\s*\{[\s\S]*?actionTransferTaskServices/u
      .test(source)
  ) {
    throw new Error("M6D Action Transfer provider registration guard is missing");
  }
  if (
    !/const\s+runtimeProviderHost\s*=\s*fixtureCapabilities\s*\?/u.test(source) ||
    !/listActionTransferCapabilities:\s*async\s*\(\)\s*=>\s*\n?\s*Object\.freeze\(\[fixtureActionTransferCapability\]\)/u
      .test(source)
  ) {
    throw new Error("M6D Action Transfer fixture catalog guard is missing");
  }
}

async function loadFixtureSetting(repositoryRoot) {
  const moduleUrl = pathToFileURL(join(
    repositoryRoot,
    "apps",
    "desktop",
    "src",
    "utility-execution-mode.ts",
  ));
  moduleUrl.searchParams.set("m6d-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (typeof module.readUtilityFixtureCapabilitySetting !== "function") {
    throw new Error("M6D fixture capability reader is unavailable");
  }
  return module.readUtilityFixtureCapabilitySetting;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanM6DProductionSources(resolve(import.meta.dirname, ".."));
    console.log("M6D_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
