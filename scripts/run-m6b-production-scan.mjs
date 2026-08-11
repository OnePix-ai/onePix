import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scanProviderVerificationProductionSources } from "./run-provider-verification-tests.runtime.mjs";

export async function scanM6BProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanProviderVerificationProductionSources;
  await scanBaseline(root);

  const utilitySource = await readFile(
    join(root, "apps", "desktop", "src", "utility", "index.ts"),
    "utf8",
  );
  assertDigitalHumanFixtureGuard(utilitySource);

  const readFixtureSetting = options.readFixtureSetting ??
    await loadFixtureSetting(root);
  for (const value of [undefined, "", "1"]) {
    if (readFixtureSetting("packaged", value) !== false) {
      throw new Error("M6B packaged fixture capability must remain disabled");
    }
  }
  if (
    readFixtureSetting("development", undefined) !== false ||
    readFixtureSetting("development", "") !== false ||
    readFixtureSetting("development", "1") !== true
  ) {
    throw new Error("M6B development fixture capability contract is invalid");
  }
  return "pass";
}

function assertDigitalHumanFixtureGuard(source) {
  if (
    !/const\s+fixtureCapabilities\s*=\s*readUtilityFixtureCapabilitySetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("M6B fixture execution-mode guard is missing");
  }
  if (
    !/const\s+fixtureDigitalHumanTask\s*=\s*fixtureCapabilities\s*\?/u
      .test(source) ||
    !/createUtilityFixtureDigitalHumanServices\(/u.test(source)
  ) {
    throw new Error("M6B deterministic Digital Human registration guard is missing");
  }
  if (
    !/providerTasks\s*:\s*fixtureCapabilities\s*\?\s*undefined\s*:/u
      .test(source)
  ) {
    throw new Error("M6B provider registration guard is missing");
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
  moduleUrl.searchParams.set("m6b-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (typeof module.readUtilityFixtureCapabilitySetting !== "function") {
    throw new Error("M6B fixture capability reader is unavailable");
  }
  return module.readUtilityFixtureCapabilitySetting;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanM6BProductionSources(resolve(import.meta.dirname, ".."));
    console.log("M6B_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
