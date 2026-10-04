import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scanProviderVerificationProductionSources } from "./run-provider-verification-tests.runtime.mjs";

export async function scanDigitalHumanPipelineProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanProviderVerificationProductionSources;
  await scanBaseline(root);

  const utilitySource = await readFile(
    join(root, "apps", "desktop", "src", "utility", "index.ts"),
    "utf8",
  );
  assertDigitalHumanFixtureGuard(utilitySource);

  const fixtureSettings = options.readFixtureSetting !== undefined &&
      options.readProviderTaskFixtureSetting !== undefined
    ? undefined
    : await loadFixtureSettings(root);
  const readFixtureSetting = options.readFixtureSetting ??
    fixtureSettings.readFixtureSetting;
  const readProviderTaskFixtureSetting =
    options.readProviderTaskFixtureSetting ??
    fixtureSettings.readProviderTaskFixtureSetting;
  for (const value of [undefined, "", "1"]) {
    if (readFixtureSetting("packaged", value) !== false) {
      throw new Error("Digital Human pipeline packaged fixture capability must remain disabled");
    }
  }
  if (
    readFixtureSetting("development", undefined) !== false ||
    readFixtureSetting("development", "") !== false ||
    readFixtureSetting("development", "1") !== true
  ) {
    throw new Error("Digital Human pipeline development fixture capability contract is invalid");
  }
  assertProviderTaskFixtureSetting(readProviderTaskFixtureSetting);
  return "pass";
}

function assertDigitalHumanFixtureGuard(source) {
  if (
    !/const\s+fixtureCapabilities\s*=\s*readUtilityFixtureCapabilitySetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("Digital Human pipeline fixture execution-mode guard is missing");
  }
  if (
    !/const\s+fixtureDigitalHumanTask\s*=\s*fixtureCapabilities\s*\?/u
      .test(source) ||
    !/createUtilityFixtureDigitalHumanServices\(/u.test(source)
  ) {
    throw new Error("Digital Human pipeline deterministic Digital Human registration guard is missing");
  }
  if (
    !/const\s+providerTaskFixtures\s*=\s*readUtilityProviderTaskFixtureSetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_E2E_TEST_MODE\s*,\s*fixtureCapabilities\s*,\s*process\.env\.ONEPIX_PROVIDER_TASK_FIXTURES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("Digital Human pipeline provider-task fixture guard is missing");
  }
  if (
    !/providerTasks\s*:\s*fixtureCapabilities\s*&&\s*!providerTaskFixtures\s*\?\s*undefined\s*:/u
      .test(source)
  ) {
    throw new Error("Digital Human pipeline provider registration guard is missing");
  }
}

function assertProviderTaskFixtureSetting(readSetting) {
  for (const value of [undefined, "", "1"]) {
    if (
      readSetting("packaged", "1", true, value) !== false ||
      readSetting("development", undefined, true, value) !== false ||
      readSetting("development", "1", false, value) !== false
    ) {
      throw new Error("Digital Human pipeline provider-task fixture capability contract is invalid");
    }
  }
  if (
    readSetting("development", "1", true, undefined) !== false ||
    readSetting("development", "1", true, "") !== false ||
    readSetting("development", "1", true, "1") !== true
  ) {
    throw new Error("Digital Human pipeline provider-task fixture capability contract is invalid");
  }
  let rejected = false;
  try {
    readSetting("development", "1", true, "true");
  } catch {
    rejected = true;
  }
  if (!rejected) {
    throw new Error("Digital Human pipeline provider-task fixture capability contract is invalid");
  }
}

async function loadFixtureSettings(repositoryRoot) {
  const moduleUrl = pathToFileURL(join(
    repositoryRoot,
    "apps",
    "desktop",
    "src",
    "utility-execution-mode.ts",
  ));
  moduleUrl.searchParams.set("digital-human-pipeline-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (
    typeof module.readUtilityFixtureCapabilitySetting !== "function" ||
    typeof module.readUtilityProviderTaskFixtureSetting !== "function"
  ) {
    throw new Error("Digital Human pipeline fixture capability reader is unavailable");
  }
  return Object.freeze({
    readFixtureSetting: module.readUtilityFixtureCapabilitySetting,
    readProviderTaskFixtureSetting: module.readUtilityProviderTaskFixtureSetting,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanDigitalHumanPipelineProductionSources(resolve(import.meta.dirname, ".."));
    console.log("DIGITAL_HUMAN_PIPELINE_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
