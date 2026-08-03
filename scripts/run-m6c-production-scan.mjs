import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scanM6BProductionSources } from "./run-m6b-production-scan.mjs";

export async function scanM6CProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanM6BProductionSources;
  await scanBaseline(root);

  const utilitySource = await readFile(
    join(root, "apps", "desktop", "src", "utility", "index.ts"),
    "utf8",
  );
  assertImageToVideoFixtureGuard(utilitySource);

  const readFixtureSetting = options.readFixtureSetting ??
    await loadFixtureSetting(root);
  for (const value of [undefined, "", "1"]) {
    if (readFixtureSetting("packaged", value) !== false) {
      throw new Error("M6C packaged fixture capability must remain disabled");
    }
  }
  if (
    readFixtureSetting("development", undefined) !== false ||
    readFixtureSetting("development", "") !== false ||
    readFixtureSetting("development", "1") !== true
  ) {
    throw new Error("M6C development fixture capability contract is invalid");
  }
  return "pass";
}

function assertImageToVideoFixtureGuard(source) {
  if (
    !/const\s+fixtureVideoBytes\s*=\s*fixtureCapabilities\s*\?/u.test(source) ||
    !/const\s+fixtureImageToVideoTask\s*=\s*fixtureVideoBytes\s*===\s*undefined\s*\?/u
      .test(source)
  ) {
    throw new Error("M6C Image-to-Video fixture media guard is missing");
  }
  if (
    !/createUtilityFixtureImageToVideoServices\(/u.test(source) ||
    !/if\s*\(\s*id\s*===\s*["']image-to-video["']\s*\)\s*return\s+fixtureImageToVideoTask/u
      .test(source)
  ) {
    throw new Error("M6C deterministic Image-to-Video registration guard is missing");
  }
  if (
    !/providerTasks\s*:\s*fixtureCapabilities\s*\?\s*undefined\s*:\s*\{[\s\S]*?imageToVideoTaskServices/u
      .test(source)
  ) {
    throw new Error("M6C Image-to-Video provider registration guard is missing");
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
  moduleUrl.searchParams.set("m6c-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (typeof module.readUtilityFixtureCapabilitySetting !== "function") {
    throw new Error("M6C fixture capability reader is unavailable");
  }
  return module.readUtilityFixtureCapabilitySetting;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanM6CProductionSources(resolve(import.meta.dirname, ".."));
    console.log("M6C_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
