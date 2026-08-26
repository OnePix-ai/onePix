import {
  DEVELOPMENT_COMMAND_CATALOG,
  FULL_VERIFICATION_COMMAND_IDS,
  classifyDevelopmentPath,
} from "./impact-map.mjs";
import { sortedUniqueUnicodeStrings } from "./order.mjs";

function fail(message) {
  throw new TypeError(`Development verification plan ${message}`);
}

function deepFreeze(value) {
  if (Array.isArray(value)) {
    value.forEach(deepFreeze);
  } else if (value !== null && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
  }
  return Object.freeze(value);
}

function validMode(mode) {
  if (!["changed", "task", "full"].includes(mode)) fail("mode is invalid");
  return mode;
}

function validChangeSet(changeSet) {
  if (
    changeSet === null || typeof changeSet !== "object" || Array.isArray(changeSet) ||
    typeof changeSet.dirty !== "boolean" || !/^[a-f0-9]{40}$/u.test(changeSet.head) ||
    !Array.isArray(changeSet.paths) ||
    changeSet.paths.some((path) => typeof path !== "string" || path.length === 0)
  ) fail("change set is invalid");
  if (
    typeof changeSet.base !== "string" || changeSet.base.length === 0 ||
    changeSet.base.startsWith("-") || Buffer.byteLength(changeSet.base, "utf8") > 1_024 ||
    /[\0-\x1f\x7f-\x9f]/u.test(changeSet.base)
  ) fail("base is invalid");
  return Object.freeze({
    base: changeSet.base,
    dirty: changeSet.dirty,
    head: changeSet.head,
    paths: sortedUniqueUnicodeStrings(changeSet.paths),
  });
}

function uniqueSorted(values) {
  return sortedUniqueUnicodeStrings(values);
}

function uniqueInCatalogOrder(ids) {
  const selected = new Set(ids);
  return Object.freeze(Object.keys(DEVELOPMENT_COMMAND_CATALOG).filter((id) => selected.has(id)));
}

function reasonsFor(id, impacts, mode) {
  const reasons = impacts.flatMap((impact) => impact.reasons)
    .filter((entry) => entry.id === id).map((entry) => entry.reason);
  return reasons.length > 0 ? [...new Set(reasons)] : [`${mode}: Integration verification`];
}

export function planDevelopmentVerification({ changeSet, mode, platform = process.platform }) {
  const validatedMode = validMode(mode);
  const validatedChangeSet = validChangeSet(changeSet);
  if (typeof platform !== "string" || platform.length === 0) fail("platform is invalid");
  const impacts = validatedChangeSet.paths.map(classifyDevelopmentPath);
  const integration = validatedMode === "full" || impacts.some(({ escalation }) => escalation === "INTEGRATION");
  const selectedIds = integration
    ? FULL_VERIFICATION_COMMAND_IDS
    : uniqueInCatalogOrder(["git-diff-check", ...impacts.flatMap(({ commandIds }) => commandIds)]);
  for (const id of selectedIds) {
    const selected = DEVELOPMENT_COMMAND_CATALOG[id];
    if (!selected) fail(`command ${id} is unknown`);
    if (!selected.supportedPlatforms.includes(platform)) {
      fail(`command ${id} does not support platform ${platform}`);
    }
  }
  const commands = selectedIds.map((id) => {
    const selected = DEVELOPMENT_COMMAND_CATALOG[id];
    if (!selected) fail(`command ${id} is unknown`);
    const args = id === "git-diff-check"
      ? [...selected.args, "--base", validatedChangeSet.base]
      : [...selected.args];
    return Object.freeze({
      ...selected,
      args: Object.freeze(args),
      reasons: Object.freeze(reasonsFor(id, impacts, validatedMode)),
    });
  });
  return deepFreeze({
    ...validatedChangeSet,
    candidate_requirements: uniqueSorted(impacts.flatMap(({ candidateRequirements }) => candidateRequirements)),
    commands,
    escalation: integration && validatedMode !== "full" ? "INTEGRATION" : "NONE",
    mode: validatedMode,
    runtime_change: impacts.some(({ runtimeChange }) => runtimeChange),
    scopes: uniqueSorted(impacts.flatMap(({ scope }) => scope)),
  });
}
