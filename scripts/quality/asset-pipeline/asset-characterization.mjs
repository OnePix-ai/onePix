import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const INTENTIONAL_ASSET_SECURITY_DIFFERENCES = Object.freeze([
  Object.freeze({
    id: "opaque-scene-asset-reference",
    pointer: "security_model.scene_asset_reference",
    legacy: "absolute_path",
    typescript: "opaque_resource_id",
  }),
  Object.freeze({
    id: "imported-resource-fail-closed",
    pointer: "security_model.missing_resource",
    legacy: "skip_or_warn",
    typescript: "fail_closed_imported_resource",
  }),
  Object.freeze({
    id: "structured-audio-concat",
    pointer: "security_model.audio_concat",
    legacy: "shell_file_list",
    typescript: "structured_media_job",
  }),
  Object.freeze({
    id: "owned-tail-frame-artifact",
    pointer: "security_model.tail_frame_reference",
    legacy: "mutable_task_path",
    typescript: "owned_artifact",
  }),
  Object.freeze({
    id: "snapshot-pinned-provider-selection",
    pointer: "security_model.provider_selection",
    legacy: "source_and_workflow_paths",
    typescript: "snapshot_pinned_registry_selection",
  }),
]);

function fail(message) {
  throw new Error(`Asset pipeline characterization ${message}`);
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

export function canonicalAssetCharacterizationJson(value) {
  return `${JSON.stringify(sortJson(value), null, 2)}\n`;
}

export function assertRepeatedAssetCharacterization(implementation, first, second) {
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
  if (value.scenario_id !== "asset.mixed") {
    fail(`${implementation} scenario must be asset.mixed`);
  }
  if (
    value.safety?.network_calls !== 0 ||
    value.safety?.paid_provider_calls !== 0
  ) fail("requires zero network and paid-provider calls");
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
  const allowedKeys = INTENTIONAL_ASSET_SECURITY_DIFFERENCES
    .map(({ pointer }) => pointer.slice("security_model.".length))
    .sort();
  const actualKeys = [...new Set([
    ...Object.keys(legacy.security_model ?? {}),
    ...Object.keys(typescript.security_model ?? {}),
  ])].sort();
  requireEqual(actualKeys, allowedKeys, "security_model");

  for (const difference of INTENTIONAL_ASSET_SECURITY_DIFFERENCES) {
    const key = difference.pointer.slice("security_model.".length);
    if (
      legacy.security_model[key] !== difference.legacy ||
      typescript.security_model[key] !== difference.typescript
    ) fail(`security difference ${difference.id} is missing or changed`);
  }
}

export function compareAssetCharacterizations(legacyValue, typescriptValue) {
  const legacy = requireRun(legacyValue, "legacy");
  const typescript = requireRun(typescriptValue, "typescript");
  requireEqual(legacy.input, typescript.input, "input");
  requireEqual(legacy.output, typescript.output, "output");
  requireEqual(legacy.trace, typescript.trace, "trace");
  requireSecurityDifferences(legacy, typescript);

  return Object.freeze({
    input: legacy.input,
    output: legacy.output,
    safety: Object.freeze({ network_calls: 0, paid_provider_calls: 0 }),
    scenario_id: legacy.scenario_id,
    schema_version: 1,
    security_differences: INTENTIONAL_ASSET_SECURITY_DIFFERENCES,
    trace: legacy.trace,
  });
}

export function createAssetCharacterizationGolden({
  compared,
  inputBytes,
  legacyRepeatSha256,
  typescriptRepeatSha256,
}) {
  if (!Buffer.isBuffer(inputBytes)) fail("golden input must be bytes");
  const output = Buffer.from(canonicalAssetCharacterizationJson(compared.output));
  const trace = Buffer.from(canonicalAssetCharacterizationJson(compared.trace));
  const securityDifferences = Buffer.from(canonicalAssetCharacterizationJson({
    differences: compared.security_differences,
    schema_version: 1,
  }));
  const manifest = {
    fixtures: {
      input: {
        path: "asset-mixed.input.json",
        sha256: sha256(inputBytes),
      },
      output: {
        path: "asset-mixed.output.json",
        sha256: sha256(output),
      },
      security_differences: {
        path: "security-differences.json",
        sha256: sha256(securityDifferences),
      },
      trace: {
        path: "asset-mixed.trace.json",
        sha256: sha256(trace),
      },
    },
    pipeline: "asset-based@1.0.0",
    runs: {
        legacy: { repeat_sha256: legacyRepeatSha256 },
      typescript: { repeat_sha256: typescriptRepeatSha256 },
    },
    safety: compared.safety,
    scenario_id: compared.scenario_id,
    schema_version: 1,
  };
  const files = {
    "asset-mixed.output.json": output,
    "asset-mixed.trace.json": trace,
    "manifest.json": Buffer.from(canonicalAssetCharacterizationJson(manifest)),
    "security-differences.json": securityDifferences,
  };
  return Object.freeze({ files: Object.freeze(files), manifest: Object.freeze(manifest) });
}
