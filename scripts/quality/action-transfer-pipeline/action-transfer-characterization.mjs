import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const ACTION_TRANSFER_SCENARIO_IDS = Object.freeze([
  "action-transfer.duration-limit",
]);

export const INTENTIONAL_ACTION_TRANSFER_SECURITY_DIFFERENCES = Object.freeze([
  Object.freeze({
    id: "single-resource-native-selection",
    pointer: "security_model.resource_selection",
    legacy: "pipeline_path_parameters",
    typescript: "single_resource_native_selection",
  }),
  Object.freeze({
    id: "utility-owned-media-probe",
    pointer: "security_model.duration_source",
    legacy: "caller_supplied_duration",
    typescript: "utility_owned_media_probe",
  }),
  Object.freeze({
    id: "opaque-task-resources",
    pointer: "security_model.resource_identity",
    legacy: "filesystem_paths",
    typescript: "opaque_task_resources",
  }),
  Object.freeze({
    id: "verified-action-transfer-catalog",
    pointer: "security_model.capability_catalog",
    legacy: "configured_action_transfer_ability",
    typescript: "verified_action_transfer_catalog",
  }),
  Object.freeze({
    id: "registered-external-task-recovery",
    pointer: "security_model.recovery",
    legacy: "process_local_generation",
    typescript: "registered_external_task_recovery",
  }),
  Object.freeze({
    id: "verified-task-owned-publication",
    pointer: "security_model.publication",
    legacy: "mutable_output_paths",
    typescript: "verified_task_owned_artifacts",
  }),
]);

function fail(message) {
  throw new Error(`Action Transfer pipeline characterization ${message}`);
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

export function canonicalActionTransferCharacterizationJson(value) {
  return `${JSON.stringify(sortJson(value), null, 2)}\n`;
}

export function assertRepeatedActionTransferCharacterization(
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
  if (
    value.schema_version !== 1 ||
    value.implementation !== implementation ||
    value.scenario_id !== ACTION_TRANSFER_SCENARIO_IDS[0]
  ) fail(`${implementation} run identity is invalid`);
  if (
    value.audit?.network_calls !== 0 ||
    value.audit?.paid_provider_calls !== 0
  ) fail("requires zero network and paid-provider calls");
  const generation = value.audit?.video_generate;
  if (
    generation?.capability !== "action_transfer" ||
    generation?.operation !== "video.generate"
  ) fail(
    `has unapproved difference at audit.video_generate.capability ` +
    `(${implementation} Action Transfer provider audit)`,
  );
  if (
    generation?.provider_duration_seconds !== 10 ||
    generation?.reference_window_seconds !== 30
  ) fail(
    `has unapproved difference at audit.video_generate.duration ` +
    `(${implementation} Action Transfer provider audit)`,
  );
  if (!isDeepStrictEqual(generation?.resource_ids, [
      "resource:reference-video",
      "resource:character-image",
    ])) fail(
    `has unapproved difference at audit.video_generate.resource_ids ` +
    `(${implementation} Action Transfer provider audit)`,
  );
  if (!isDeepStrictEqual(
    generation?.roles,
    ["first_clip", "reference_image"],
  )) fail(
    `has unapproved difference at audit.video_generate.roles ` +
    `(${implementation} Action Transfer provider audit)`,
  );
  if (
    value.input?.declared_reference_duration_seconds !== 30.9 ||
    value.output?.reference_window_seconds !== 30 ||
    value.output?.provider_duration_seconds !== 10
  ) fail(`${implementation} duration semantics are invalid`);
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
  const allowedKeys = INTENTIONAL_ACTION_TRANSFER_SECURITY_DIFFERENCES
    .map(({ pointer }) => pointer.slice("security_model.".length))
    .sort();
  const actualKeys = [...new Set([
    ...Object.keys(legacy.security_model ?? {}),
    ...Object.keys(typescript.security_model ?? {}),
  ])].sort();
  requireEqual(actualKeys, allowedKeys, "security_model");
  for (const difference of INTENTIONAL_ACTION_TRANSFER_SECURITY_DIFFERENCES) {
    const key = difference.pointer.slice("security_model.".length);
    if (
      legacy.security_model[key] !== difference.legacy ||
      typescript.security_model[key] !== difference.typescript
    ) fail(`security difference ${difference.id} is missing or changed`);
  }
}

export function compareActionTransferCharacterizations(legacyValue, typescriptValue) {
  const legacy = requireRun(legacyValue, "legacy");
  const typescript = requireRun(typescriptValue, "typescript");
  requireEqual(legacy.scenario_id, typescript.scenario_id, "scenario_id");
  requireEqual(legacy.input, typescript.input, "input");
  requireEqual(legacy.output, typescript.output, "output");
  requireEqual(legacy.trace, typescript.trace, "trace");
  requireEqual(
    legacy.audit.video_generate,
    typescript.audit.video_generate,
    "audit.video_generate",
  );
  requireSecurityDifferences(legacy, typescript);
  return Object.freeze({
    audit: Object.freeze({
      network_calls: 0,
      paid_provider_calls: 0,
      video_generate: legacy.audit.video_generate,
    }),
    input: legacy.input,
    output: legacy.output,
    scenario_id: legacy.scenario_id,
    schema_version: 1,
    security_differences: INTENTIONAL_ACTION_TRANSFER_SECURITY_DIFFERENCES,
    trace: legacy.trace,
  });
}

export function createActionTransferCharacterizationGolden({ scenarios }) {
  if (!Array.isArray(scenarios) || scenarios.length !== 1) {
    fail("golden scenarios are incomplete");
  }
  const scenario = scenarios[0];
  const scenarioId = ACTION_TRANSFER_SCENARIO_IDS[0];
  if (
    scenario?.compared?.scenario_id !== scenarioId ||
    !Buffer.isBuffer(scenario.inputBytes)
  ) fail(`golden scenario ${scenarioId} is invalid`);
  const inputPath = `${scenarioId}.input.json`;
  const outputPath = `${scenarioId}.output.json`;
  const output = Buffer.from(canonicalActionTransferCharacterizationJson({
    audit: scenario.compared.audit,
    output: scenario.compared.output,
    scenario_id: scenarioId,
    schema_version: 1,
    trace: scenario.compared.trace,
  }));
  const securityDifferences = Buffer.from(canonicalActionTransferCharacterizationJson({
    differences: INTENTIONAL_ACTION_TRANSFER_SECURITY_DIFFERENCES,
    schema_version: 1,
  }));
  const manifest = {
    network_calls: 0,
    paid_provider_calls: 0,
    pipeline: "action-transfer@1.0.0",
    scenarios: [{
      id: scenarioId,
      input: { path: inputPath, sha256: sha256(scenario.inputBytes) },
      output: { path: outputPath, sha256: sha256(output) },
      runs: {
        legacy: { repeat_sha256: scenario.legacyRepeatSha256 },
        typescript: { repeat_sha256: scenario.typescriptRepeatSha256 },
      },
    }],
    schema_version: 1,
    security_differences: {
      path: "security-differences.json",
      sha256: sha256(securityDifferences),
    },
  };
  return Object.freeze({
    files: Object.freeze({
      [outputPath]: output,
      "manifest.json": Buffer.from(
        canonicalActionTransferCharacterizationJson(manifest),
      ),
      "security-differences.json": securityDifferences,
    }),
    manifest: Object.freeze(manifest),
  });
}
