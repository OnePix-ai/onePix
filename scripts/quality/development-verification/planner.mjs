import {
  DEVELOPMENT_COMMAND_CATALOG,
  FULL_VERIFICATION_COMMAND_IDS,
  classifyDevelopmentPath,
} from "./impact-map.mjs";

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
    typeof changeSet.base !== "string" || changeSet.base.length === 0 ||
    typeof changeSet.dirty !== "boolean" || !/^[a-f0-9]{40}$/u.test(changeSet.head) ||
    !Array.isArray(changeSet.paths)
  ) fail("change set is invalid");
  return Object.freeze({
    base: changeSet.base,
    dirty: changeSet.dirty,
    head: changeSet.head,
    paths: Object.freeze([...changeSet.paths]),
  });
}

function uniqueSorted(values) {
  return Object.freeze([...new Set(values)].sort());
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

export function planDevelopmentVerification({ changeSet, mode }) {
  const validatedMode = validMode(mode);
  const validatedChangeSet = validChangeSet(changeSet);
  const impacts = validatedChangeSet.paths.map(classifyDevelopmentPath);
  const integration = validatedMode === "full" || impacts.some(({ escalation }) => escalation === "INTEGRATION");
  const selectedIds = integration
    ? FULL_VERIFICATION_COMMAND_IDS
    : uniqueInCatalogOrder(["git-diff-check", ...impacts.flatMap(({ commandIds }) => commandIds)]);
  const commands = selectedIds.map((id) => {
    const selected = DEVELOPMENT_COMMAND_CATALOG[id];
    if (!selected) fail(`command ${id} is unknown`);
    return Object.freeze({ ...selected, reasons: Object.freeze(reasonsFor(id, impacts, validatedMode)) });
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
