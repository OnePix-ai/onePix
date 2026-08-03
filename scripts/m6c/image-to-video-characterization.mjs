import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const IMAGE_TO_VIDEO_SCENARIO_IDS = Object.freeze([
  "i2v.first-image-only",
]);

export const INTENTIONAL_IMAGE_TO_VIDEO_SECURITY_DIFFERENCES = Object.freeze([
  Object.freeze({
    id: "explicit-first-image-disclosure",
    pointer: "security_model.first_image_disclosure",
    python: "implicit_first_image_only",
    typescript: "explicit_first_image_disclosure",
  }),
  Object.freeze({
    id: "opaque-task-resources",
    pointer: "security_model.resource_identity",
    python: "filesystem_paths",
    typescript: "opaque_task_resources",
  }),
  Object.freeze({
    id: "verified-semantic-i2v-catalog",
    pointer: "security_model.capability_catalog",
    python: "configured_capability_names",
    typescript: "verified_semantic_i2v_catalog",
  }),
  Object.freeze({
    id: "registered-external-task-recovery",
    pointer: "security_model.recovery",
    python: "process_local_generation",
    typescript: "registered_external_task_recovery",
  }),
  Object.freeze({
    id: "verified-task-owned-publication",
    pointer: "security_model.publication",
    python: "mutable_output_paths",
    typescript: "verified_task_owned_artifacts",
  }),
]);

function fail(message) {
  throw new Error(`M6C characterization ${message}`);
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

export function canonicalImageToVideoCharacterizationJson(value) {
  return `${JSON.stringify(sortJson(value), null, 2)}\n`;
}

export function assertRepeatedImageToVideoCharacterization(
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
    value.scenario_id !== IMAGE_TO_VIDEO_SCENARIO_IDS[0]
  ) fail(`${implementation} run identity is invalid`);
  if (
    value.audit?.network_calls !== 0 ||
    value.audit?.paid_provider_calls !== 0
  ) fail("requires zero network and paid-provider calls");
  const generation = value.audit?.video_generate;
  if (
    generation?.capability !== "first_frame_i2v" ||
    generation?.operation !== "video.generate" ||
    !isDeepStrictEqual(generation?.resource_ids, ["resource:first"]) ||
    JSON.stringify(generation).includes("resource:ignored")
  ) fail(
    `has unapproved difference at audit.video_generate.resource_ids ` +
    `(${implementation} first-image provider audit)`,
  );
  if (!isDeepStrictEqual(value.input?.images, [
    "resource:first",
    "resource:ignored",
  ])) fail(`${implementation} ordered image input is invalid`);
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

function requireSecurityDifferences(python, typescript) {
  const allowedKeys = INTENTIONAL_IMAGE_TO_VIDEO_SECURITY_DIFFERENCES
    .map(({ pointer }) => pointer.slice("security_model.".length))
    .sort();
  const actualKeys = [...new Set([
    ...Object.keys(python.security_model ?? {}),
    ...Object.keys(typescript.security_model ?? {}),
  ])].sort();
  requireEqual(actualKeys, allowedKeys, "security_model");
  for (const difference of INTENTIONAL_IMAGE_TO_VIDEO_SECURITY_DIFFERENCES) {
    const key = difference.pointer.slice("security_model.".length);
    if (
      python.security_model[key] !== difference.python ||
      typescript.security_model[key] !== difference.typescript
    ) fail(`security difference ${difference.id} is missing or changed`);
  }
}

export function compareImageToVideoCharacterizations(pythonValue, typescriptValue) {
  const python = requireRun(pythonValue, "python");
  const typescript = requireRun(typescriptValue, "typescript");
  requireEqual(python.scenario_id, typescript.scenario_id, "scenario_id");
  requireEqual(python.input, typescript.input, "input");
  requireEqual(python.output, typescript.output, "output");
  requireEqual(python.trace, typescript.trace, "trace");
  requireEqual(
    python.audit.video_generate,
    typescript.audit.video_generate,
    "audit.video_generate",
  );
  requireSecurityDifferences(python, typescript);
  return Object.freeze({
    audit: Object.freeze({
      network_calls: 0,
      paid_provider_calls: 0,
      video_generate: python.audit.video_generate,
    }),
    input: python.input,
    output: python.output,
    scenario_id: python.scenario_id,
    schema_version: 1,
    security_differences: INTENTIONAL_IMAGE_TO_VIDEO_SECURITY_DIFFERENCES,
    trace: python.trace,
  });
}

export function createImageToVideoCharacterizationGolden({ scenarios }) {
  if (!Array.isArray(scenarios) || scenarios.length !== 1) {
    fail("golden scenarios are incomplete");
  }
  const scenario = scenarios[0];
  const scenarioId = IMAGE_TO_VIDEO_SCENARIO_IDS[0];
  if (
    scenario?.compared?.scenario_id !== scenarioId ||
    !Buffer.isBuffer(scenario.inputBytes)
  ) fail(`golden scenario ${scenarioId} is invalid`);
  const inputPath = `${scenarioId}.input.json`;
  const outputPath = `${scenarioId}.output.json`;
  const output = Buffer.from(canonicalImageToVideoCharacterizationJson({
    audit: scenario.compared.audit,
    output: scenario.compared.output,
    scenario_id: scenarioId,
    schema_version: 1,
    trace: scenario.compared.trace,
  }));
  const securityDifferences = Buffer.from(canonicalImageToVideoCharacterizationJson({
    differences: INTENTIONAL_IMAGE_TO_VIDEO_SECURITY_DIFFERENCES,
    schema_version: 1,
  }));
  const manifest = {
    network_calls: 0,
    paid_provider_calls: 0,
    pipeline: "image-to-video@1.0.0",
    scenarios: [{
      id: scenarioId,
      input: { path: inputPath, sha256: sha256(scenario.inputBytes) },
      output: { path: outputPath, sha256: sha256(output) },
      runs: {
        python: { repeat_sha256: scenario.pythonRepeatSha256 },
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
        canonicalImageToVideoCharacterizationJson(manifest),
      ),
      "security-differences.json": securityDifferences,
    }),
    manifest: Object.freeze(manifest),
  });
}
