import { join } from "node:path";

import {
  readFrozenEntry,
  readFrozenManifest,
} from "../../compatibility/frozen-run.mjs";

const sha256Pattern = /^[a-f0-9]{64}$/u;
const scenarioNamePattern = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u;

function exactKeys(value, expected, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (
    JSON.stringify(Object.keys(value).sort()) !==
      JSON.stringify([...expected].sort())
  ) {
    throw new TypeError(`${label} fields differ`);
  }
  return value;
}

export function assertStandardPipelineCompatibilityIdentity(actual, expected) {
  exactKeys(actual, [
    "manifestSha256",
    "scenarioCount",
    "schemaVersion",
  ], "Standard pipeline compatibility identity");
  if (
    !sha256Pattern.test(actual.manifestSha256) ||
    !Number.isSafeInteger(actual.scenarioCount) ||
    actual.scenarioCount < 1 ||
    actual.schemaVersion !== 1 ||
    expected !== undefined && (
      actual.manifestSha256 !== expected.manifestSha256 ||
      actual.scenarioCount !== expected.scenarioCount ||
      actual.schemaVersion !== expected.schemaVersion
    )
  ) {
    throw new Error("Standard pipeline compatibility identity is invalid");
  }
  return actual;
}

export async function readStandardPipelineCompatibilityIdentity(repositoryRoot) {
  const compatibilityRoot = join(
    repositoryRoot,
    "tests",
    "fixtures",
    "compatibility",
  );
  const frozen = await readFrozenManifest(
    compatibilityRoot,
    join(compatibilityRoot, "manifest.json"),
  );
  const manifestEntry = frozen.entries.find(
    ({ path }) => path === "golden/manifest.json",
  );
  if (manifestEntry === undefined) {
    throw new TypeError("Frozen compatibility manifest omits golden/manifest.json");
  }
  const golden = exactKeys(
    await readFrozenEntry(compatibilityRoot, manifestEntry),
    ["schema_version", "scenarios"],
    "Golden compatibility manifest",
  );
  if (golden.schema_version !== 1) {
    throw new TypeError("Golden compatibility manifest schema_version is invalid");
  }
  exactKeys(golden.scenarios, Object.keys(golden.scenarios), "Golden compatibility scenarios");
  const names = Object.keys(golden.scenarios);
  if (
    names.length < 1 ||
    JSON.stringify(names) !== JSON.stringify([...names].sort())
  ) {
    throw new TypeError("Golden compatibility scenario names are empty or unsorted");
  }
  const scenarioEntries = [];
  for (const name of names) {
    if (!scenarioNamePattern.test(name)) {
      throw new TypeError(`Golden compatibility scenario name is invalid: ${name}`);
    }
    const scenario = exactKeys(
      golden.scenarios[name],
      ["path", "sha256"],
      `Golden compatibility scenario ${name}`,
    );
    if (
      scenario.path !== `${name}.json` ||
      !sha256Pattern.test(scenario.sha256)
    ) {
      throw new TypeError(`Golden compatibility scenario ${name} is invalid`);
    }
    scenarioEntries.push({
      path: `golden/${scenario.path}`,
      sha256: scenario.sha256,
    });
  }
  const indexedScenarioEntries = frozen.entries.filter(
    ({ path }) => path.startsWith("golden/") && path !== "golden/manifest.json",
  );
  if (
    JSON.stringify(scenarioEntries) !==
      JSON.stringify(indexedScenarioEntries)
  ) {
    throw new TypeError("Golden compatibility scenario set differs from frozen manifest");
  }
  return Object.freeze({
    manifestSha256: manifestEntry.sha256,
    scenarioCount: names.length,
    schemaVersion: 1,
  });
}
