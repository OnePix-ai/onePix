import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assertCanonicalLocalTaskFixtureRouting, assertCanonicalProviderTaskFixtureRouting, scanDigitalHumanPipelineProductionSources } from "./run-digital-human-pipeline-production-scan.mjs";

export async function scanImageToVideoPipelineProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanDigitalHumanPipelineProductionSources;
  await scanBaseline(root);

  const utilitySource = await readFile(
    join(root, "packages", "node-engine", "src", "internal", "utility", "assembly.ts"),
    "utf8",
  );
  assertImageToVideoFixtureGuard(utilitySource);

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
      throw new Error("Image-to-Video pipeline packaged fixture capability must remain disabled");
    }
  }
  if (
    readFixtureSetting("development", undefined) !== false ||
    readFixtureSetting("development", "") !== false ||
    readFixtureSetting("development", "1") !== true
  ) {
    throw new Error("Image-to-Video pipeline development fixture capability contract is invalid");
  }
  assertProviderTaskFixtureSetting(readProviderTaskFixtureSetting);
  return "pass";
}

function assertImageToVideoFixtureGuard(source) {
  if (
    !/const\s+fixtureVideoBytes\s*=\s*fixtureCapabilities\s*\?/u.test(source) ||
    !/const\s+fixtureImageToVideoTask\s*=\s*fixtureVideoBytes\s*===\s*undefined\s*\?/u
      .test(source)
  ) {
    throw new Error("Image-to-Video pipeline Image-to-Video fixture media guard is missing");
  }
  if (
    !/createUtilityFixtureImageToVideoServices\(/u.test(source)
  ) {
    throw new Error("Image-to-Video pipeline deterministic Image-to-Video registration guard is missing");
  }
  if (
    !/const\s+providerTaskFixtures\s*=\s*readUtilityProviderTaskFixtureSetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_E2E_TEST_MODE\s*,\s*fixtureCapabilities\s*,\s*process\.env\.ONEPIX_PROVIDER_TASK_FIXTURES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("Image-to-Video pipeline provider-task fixture guard is missing");
  }
  if (
    !/const\s+localTaskFixtures\s*=\s*readUtilityProviderTaskFixtureSetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_E2E_TEST_MODE\s*,\s*fixtureCapabilities\s*,\s*process\.env\.ONEPIX_LOCAL_TASK_FIXTURES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("Image-to-Video pipeline local-task fixture isolation guard is missing");
  }
  assertCanonicalLocalTaskFixtureRouting(source, "Image-to-Video pipeline");
  assertCanonicalProviderTaskFixtureRouting(source, "Image-to-Video pipeline");
}

function assertProviderTaskFixtureSetting(readSetting) {
  for (const value of [undefined, "", "1", "invalid"]) {
    if (
      readSetting("packaged", "1", true, value) !== false ||
      readSetting("development", undefined, true, value) !== false ||
      readSetting("development", "1", false, value) !== false
    ) {
      throw new Error("Image-to-Video pipeline provider-task fixture capability contract is invalid");
    }
  }
  if (
    readSetting("development", "1", true, undefined) !== false ||
    readSetting("development", "1", true, "") !== false ||
    readSetting("development", "1", true, "1") !== true
  ) {
    throw new Error("Image-to-Video pipeline provider-task fixture capability contract is invalid");
  }
  let rejected = false;
  try {
    readSetting("development", "1", true, "true");
  } catch {
    rejected = true;
  }
  if (!rejected) {
    throw new Error("Image-to-Video pipeline provider-task fixture capability contract is invalid");
  }
}

async function loadFixtureSettings(repositoryRoot) {
  const moduleUrl = pathToFileURL(join(
    repositoryRoot,
    "packages",
    "node-engine",
    "src",
    "internal",
    "utility-execution-mode.ts",
  ));
  moduleUrl.searchParams.set("image-to-video-pipeline-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (
    typeof module.readUtilityFixtureCapabilitySetting !== "function" ||
    typeof module.readUtilityProviderTaskFixtureSetting !== "function"
  ) {
    throw new Error("Image-to-Video pipeline fixture capability reader is unavailable");
  }
  return Object.freeze({
    readFixtureSetting: module.readUtilityFixtureCapabilitySetting,
    readProviderTaskFixtureSetting: module.readUtilityProviderTaskFixtureSetting,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanImageToVideoPipelineProductionSources(resolve(import.meta.dirname, ".."));
    console.log("IMAGE_TO_VIDEO_PIPELINE_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
