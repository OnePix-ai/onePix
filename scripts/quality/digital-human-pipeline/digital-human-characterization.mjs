import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const DIGITAL_HUMAN_SCENARIO_IDS = Object.freeze([
  "digital-human.character",
  "digital-human.custom",
  "digital-human.product",
]);

export const INTENTIONAL_DIGITAL_HUMAN_SECURITY_DIFFERENCES = Object.freeze([
  Object.freeze({
    id: "single-image-per-role",
    pointer: "security_model.role_input",
    legacy: "path_lists",
    typescript: "single_resource_per_role",
  }),
  Object.freeze({
    id: "opaque-task-resources",
    pointer: "security_model.resource_identity",
    legacy: "filesystem_paths",
    typescript: "opaque_task_resources",
  }),
  Object.freeze({
    id: "separate-product-text-and-image-operations",
    pointer: "security_model.product_operations",
    legacy: "combined_generation",
    typescript: "separate_text_and_image",
  }),
  Object.freeze({
    id: "unified-direct-and-workflow-stage-order",
    pointer: "security_model.provider_paths",
    legacy: "branch_specific",
    typescript: "unified_stage_order",
  }),
  Object.freeze({
    id: "verified-task-owned-publication",
    pointer: "security_model.publication",
    legacy: "mutable_output_paths",
    typescript: "verified_task_owned_artifacts",
  }),
]);

function fail(message) {
  throw new Error(`Digital Human pipeline characterization ${message}`);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sortJson(value) {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, sortJson(value[key])]),
    );
  }
  return value;
}

export function canonicalDigitalHumanCharacterizationJson(value) {
  return `${JSON.stringify(sortJson(value), null, 2)}\n`;
}

export function assertRepeatedDigitalHumanCharacterization(
  implementation,
  first,
  second,
) {
  if (!Buffer.isBuffer(first) || !Buffer.isBuffer(second) || !first.equals(second)) {
    fail(`${implementation} repeats must be byte-identical`);
  }
  return sha256(first);
}

function requireRun(value, implementation) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${implementation} run must be an object`);
  }
  if (value.schema_version !== 1 || value.implementation !== implementation) {
    fail(`${implementation} run identity is invalid`);
  }
  if (!DIGITAL_HUMAN_SCENARIO_IDS.includes(value.scenario_id)) {
    fail(`${implementation} scenario identity is invalid`);
  }
  if (
    value.audit?.network_calls !== 0 ||
    value.audit?.paid_provider_calls !== 0
  ) fail("requires zero network and paid-provider calls");
  if (!Array.isArray(value.audit?.operations)) {
    fail(`${implementation} capability audit is invalid`);
  }
  return value;
}

function firstDifference(left, right, pointer) {
  if (isDeepStrictEqual(left, right)) return null;
  if (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object"
  ) {
    if (Array.isArray(left) && Array.isArray(right)) {
      const length = Math.max(left.length, right.length);
      for (let index = 0; index < length; index += 1) {
        const difference = firstDifference(left[index], right[index], `${pointer}[${index}]`);
        if (difference !== null) return difference;
      }
    } else if (!Array.isArray(left) && !Array.isArray(right)) {
      const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
      for (const key of keys) {
        const difference = firstDifference(
          left[key],
          right[key],
          pointer.length === 0 ? key : `${pointer}.${key}`,
        );
        if (difference !== null) return difference;
      }
    }
  }
  return pointer;
}

function requireEqual(left, right, pointer) {
  const difference = firstDifference(left, right, pointer);
  if (difference !== null) fail(`has unapproved difference at ${difference}`);
}

function requireSecurityDifferences(legacy, typescript) {
  const allowedKeys = INTENTIONAL_DIGITAL_HUMAN_SECURITY_DIFFERENCES
    .map(({ pointer }) => pointer.slice("security_model.".length))
    .sort();
  const actualKeys = [...new Set([
    ...Object.keys(legacy.security_model ?? {}),
    ...Object.keys(typescript.security_model ?? {}),
  ])].sort();
  requireEqual(actualKeys, allowedKeys, "security_model");
  for (const difference of INTENTIONAL_DIGITAL_HUMAN_SECURITY_DIFFERENCES) {
    const key = difference.pointer.slice("security_model.".length);
    if (
      legacy.security_model[key] !== difference.legacy ||
      typescript.security_model[key] !== difference.typescript
    ) fail(`security difference ${difference.id} is missing or changed`);
  }
}

export function compareDigitalHumanCharacterizations(legacyValue, typescriptValue) {
  const legacy = requireRun(legacyValue, "legacy");
  const typescript = requireRun(typescriptValue, "typescript");
  requireEqual(legacy.scenario_id, typescript.scenario_id, "scenario_id");
  requireEqual(legacy.input, typescript.input, "input");
  requireEqual(legacy.output, typescript.output, "output");
  requireEqual(legacy.trace, typescript.trace, "trace");
  requireEqual(legacy.audit.operations, typescript.audit.operations, "audit.operations");
  requireSecurityDifferences(legacy, typescript);
  return Object.freeze({
    audit: Object.freeze({
      network_calls: 0,
      operations: Object.freeze([...legacy.audit.operations]),
      paid_provider_calls: 0,
    }),
    input: legacy.input,
    output: legacy.output,
    scenario_id: legacy.scenario_id,
    schema_version: 1,
    security_differences: INTENTIONAL_DIGITAL_HUMAN_SECURITY_DIFFERENCES,
    trace: legacy.trace,
  });
}

export function createDigitalHumanCharacterizationGolden({ scenarios }) {
  if (!Array.isArray(scenarios) || scenarios.length !== DIGITAL_HUMAN_SCENARIO_IDS.length) {
    fail("golden scenarios are incomplete");
  }
  const files = {};
  const manifestScenarios = [];
  for (let index = 0; index < DIGITAL_HUMAN_SCENARIO_IDS.length; index += 1) {
    const expectedId = DIGITAL_HUMAN_SCENARIO_IDS[index];
    const scenario = scenarios[index];
    if (
      scenario?.compared?.scenario_id !== expectedId ||
      !Buffer.isBuffer(scenario.inputBytes)
    ) fail(`golden scenario ${expectedId} is invalid`);
    const slug = expectedId.slice("digital-human.".length);
    const inputPath = `digital-human-${slug}.input.json`;
    const outputPath = `digital-human-${slug}.output.json`;
    const output = Buffer.from(canonicalDigitalHumanCharacterizationJson({
      audit: scenario.compared.audit,
      output: scenario.compared.output,
      scenario_id: expectedId,
      schema_version: 1,
      trace: scenario.compared.trace,
    }));
    files[outputPath] = output;
    manifestScenarios.push({
      id: expectedId,
      input: { path: inputPath, sha256: sha256(scenario.inputBytes) },
      output: { path: outputPath, sha256: sha256(output) },
      runs: {
        legacy: { repeat_sha256: scenario.legacyRepeatSha256 },
        typescript: { repeat_sha256: scenario.typescriptRepeatSha256 },
      },
    });
  }
  const securityDifferences = Buffer.from(canonicalDigitalHumanCharacterizationJson({
    differences: INTENTIONAL_DIGITAL_HUMAN_SECURITY_DIFFERENCES,
    schema_version: 1,
  }));
  files["security-differences.json"] = securityDifferences;
  const manifest = {
    network_calls: 0,
    paid_provider_calls: 0,
    pipeline: "digital-human@1.0.0",
    scenarios: manifestScenarios,
    schema_version: 1,
    security_differences: {
      path: "security-differences.json",
      sha256: sha256(securityDifferences),
    },
  };
  files["manifest.json"] = Buffer.from(
    canonicalDigitalHumanCharacterizationJson(manifest),
  );
  return Object.freeze({
    files: Object.freeze(files),
    manifest: Object.freeze(manifest),
  });
}
