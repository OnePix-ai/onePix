import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import {
  artifactRecordSchema,
  historyJsonValueSchema,
  isoDateTimeSchema,
  progressEventSchema,
  relativeArtifactPathSchema,
  storyboardSchema,
  taskIdSchema,
  taskMetadataSchema,
  taskStatusSchema,
  traceEventSchema,
} from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { compareValue } from "../support/semantic-comparator.js";
import { readFrozenManifest } from "../../scripts/compatibility/frozen-run.mjs";

const reviewedScenarioIds = [
  "error.cancel",
  "history.legacy-v1",
  "resource.custom-override",
  "standard.fixed.line",
  "standard.fixed.paragraph",
  "standard.fixed.sentence",
  "standard.generate.single",
  "template.static.portrait",
] as const;

const materializedTaskId = "task_fixture";
const materializedDateTime = "2026-07-13T12:00:00.000Z";
const compatibilityDirectory = new URL("../fixtures/compatibility/", import.meta.url);
const referenceDirectory = new URL("golden/", compatibilityDirectory);

type JsonValue = boolean | JsonValue[] | null | number | string | { [key: string]: JsonValue };

interface FrozenManifest {
  readonly schema_version: 1;
  readonly scenarios: Readonly<Record<string, { readonly path: string; readonly sha256: string }>>;
}

function recordValue(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exactRecord(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  const record = recordValue(value, label);
  const actualKeys = Object.keys(record).sort();
  const expectedKeys = [...keys].sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    throw new TypeError(`${label} fields differ`);
  }
  return record;
}

function parseManifest(value: unknown): FrozenManifest {
  const manifest = exactRecord(value, ["schema_version", "scenarios"], "manifest");
  if (manifest.schema_version !== 1) {
    throw new TypeError("manifest schema_version must be 1");
  }
  const scenarios = recordValue(manifest.scenarios, "manifest scenarios");
  for (const [scenarioId, unknownEntry] of Object.entries(scenarios)) {
    const entry = exactRecord(unknownEntry, ["path", "sha256"], `manifest scenario ${scenarioId}`);
    if (typeof entry.path !== "string" || !/^[a-z0-9.-]+\.json$/u.test(entry.path)) {
      throw new TypeError(`manifest scenario ${scenarioId} path is invalid`);
    }
    if (typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256)) {
      throw new TypeError(`manifest scenario ${scenarioId} digest is invalid`);
    }
  }
  return manifest as unknown as FrozenManifest;
}

const legacyArtifactsProjectionSchema = {
  parse(value: unknown): JsonValue {
    if (!Array.isArray(value)) {
      throw new TypeError("legacy artifacts must be a list");
    }
    return value.map((unknownArtifact, index) => {
      const artifact = exactRecord(
        unknownArtifact,
        ["kind", "path", "sha256", "size"],
        `legacy artifact ${index}`,
      );
      const path = typeof artifact.path === "string" ? artifact.path : "";
      const productPath = path.startsWith("$ROOT/") ? path.slice("$ROOT/".length) : path;
      artifactRecordSchema.parse({
        ...artifact,
        created_at: materializedDateTime,
        path: productPath,
        schema_version: 1,
        task_id: materializedTaskId,
      });
      return artifact as JsonValue;
    });
  },
};

const legacyMetadataProjectionSchema = {
  parse(value: unknown): JsonValue {
    const metadata = recordValue(historyJsonValueSchema.parse(value), "legacy metadata");
    if (Object.hasOwn(metadata, "status")) {
      taskStatusSchema.parse(metadata.status);
    }
    if (Object.hasOwn(metadata, "task")) {
      taskMetadataSchema.parse(metadata.task);
    }
    return metadata as JsonValue;
  },
};

const legacyProgressEventsSchema = {
  parse(value: unknown): JsonValue {
    if (!Array.isArray(value)) {
      throw new TypeError("legacy progress events must be a list");
    }
    return value.map((unknownEvent, index) => {
      const event = exactRecord(
        unknownEvent,
        [
          "action",
          "event_type",
          "extra_info",
          "frame_current",
          "frame_total",
          "progress",
          "sequence",
          "step",
        ],
        `legacy progress event ${index}`,
      );
      const { sequence, ...productEvent } = event;
      if (typeof sequence !== "number" || !Number.isInteger(sequence) || sequence < 0) {
        throw new TypeError(`legacy progress event ${index} sequence is invalid`);
      }
      progressEventSchema.parse(productEvent);
      return event as JsonValue;
    });
  },
};

const legacyTraceProjectionSchema = {
  parse(value: unknown): JsonValue {
    if (!Array.isArray(value)) {
      throw new TypeError("legacy trace must be a list");
    }
    return value.map((unknownEvent, index) => {
      const event = exactRecord(
        unknownEvent,
        ["args", "error", "kind", "name", "result", "sequence"],
        `legacy trace event ${index}`,
      );
      traceEventSchema.parse({
        attributes: {
          args: event.args,
          error: event.error,
          kind: event.kind,
          result: event.result,
        },
        name: event.name,
        schema_version: 1,
        sequence: event.sequence,
        timestamp: materializedDateTime,
      });
      return event as JsonValue;
    });
  },
};

const legacyStoryboardProjectionSchema = {
  parse(value: unknown): JsonValue {
    const storyboard = recordValue(value, "legacy storyboard");
    return Object.keys(storyboard).length === 0
      ? {}
      : (storyboardSchema.parse(storyboard) as JsonValue);
  },
};

function mapJson(value: JsonValue, mapString: (input: string) => string): JsonValue {
  if (typeof value === "string") {
    return mapString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapJson(item, mapString));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapJson(item, mapString)]),
    );
  }
  return value;
}

function materialize(value: JsonValue): JsonValue {
  return mapJson(value, (input) => {
    if (input === "$DATETIME") {
      return materializedDateTime;
    }
    if (input === "$TASK") {
      return materializedTaskId;
    }
    if (input.startsWith("$ROOT/$TASK/")) {
      return `${materializedTaskId}/${input.slice("$ROOT/$TASK/".length)}`;
    }
    if (input.startsWith("$TASK/")) {
      return `${materializedTaskId}/${input.slice("$TASK/".length)}`;
    }
    return input;
  });
}

function dematerialize(value: JsonValue, reference: JsonValue): JsonValue {
  if (typeof reference === "string") {
    const materializedReference = materialize(reference);
    return value === materializedReference && materializedReference !== reference ? reference : value;
  }
  if (Array.isArray(reference) && Array.isArray(value)) {
    return value.map((item, index) =>
      index < reference.length ? dematerialize(item, reference[index]!) : item,
    );
  }
  if (
    reference !== null &&
    value !== null &&
    typeof reference === "object" &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        Object.hasOwn(reference, key)
          ? dematerialize(item, (reference as Record<string, JsonValue>)[key]!)
          : item,
      ]),
    );
  }
  return value;
}

function verifyDigest(bytes: Uint8Array, expected: string): void {
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) {
    throw new Error(`frozen fixture digest mismatch: expected ${expected}, received ${actual}`);
  }
}

describe("Deterministic core frozen Golden contract", () => {
  it("verifies all eight indexed raw fixtures before parsing and round-trips each Deterministic core projection", async () => {
    await readFrozenManifest(compatibilityDirectory, new URL("manifest.json", compatibilityDirectory));
    const manifestBytes = await readFile(new URL("manifest.json", referenceDirectory));
    const manifest = parseManifest(JSON.parse(manifestBytes.toString("utf8")));
    const scenarioIds = [...reviewedScenarioIds];

    expect(Object.keys(manifest.scenarios)).toEqual(expect.arrayContaining(scenarioIds));

    const verifiedFixtures = await Promise.all(
      scenarioIds.map(async (scenarioId) => {
        const entry = manifest.scenarios[scenarioId]!;
        const raw = await readFile(new URL(entry.path, referenceDirectory));
        verifyDigest(raw, entry.sha256);
        return { raw, scenarioId };
      }),
    );

    for (const { raw, scenarioId } of verifiedFixtures) {
      const reference = JSON.parse(raw.toString("utf8")) as Record<string, JsonValue>;
      expect(reference.scenario_id).toBe(scenarioId);

      const referenceProjection = {
        artifacts: reference.artifacts!,
        metadata: reference.metadata!,
        progress_events: reference.progress_events!,
        storyboard: reference.storyboard!,
        trace: reference.trace!,
      };
      const materialized = materialize(referenceProjection) as Record<string, JsonValue>;
      const projection = {
        artifacts: legacyArtifactsProjectionSchema.parse(materialized.artifacts),
        metadata: legacyMetadataProjectionSchema.parse(materialized.metadata),
        progress_events: legacyProgressEventsSchema.parse(materialized.progress_events),
        storyboard: legacyStoryboardProjectionSchema.parse(materialized.storyboard),
        trace: legacyTraceProjectionSchema.parse(materialized.trace),
      } as JsonValue;

      expect(compareValue("", referenceProjection, dematerialize(projection, referenceProjection))).toEqual(
        [],
      );
    }
  });

  it("rejects a fixture changed without changing the separately indexed digest", async () => {
    const manifest = parseManifest(
      JSON.parse((await readFile(new URL("manifest.json", referenceDirectory))).toString("utf8")),
    );
    const entry = manifest.scenarios[reviewedScenarioIds[0]]!;
    const raw = await readFile(new URL(entry.path, referenceDirectory));
    const changed = Buffer.concat([raw, Buffer.from(" ")]);

    expect(() => verifyDigest(changed, entry.sha256)).toThrow("frozen fixture digest mismatch");
  });

  it("keeps normalization sentinels outside product schemas", () => {
    expect(taskIdSchema.safeParse("$TASK").success).toBe(false);
    expect(isoDateTimeSchema.safeParse("$DATETIME").success).toBe(false);
    expect(relativeArtifactPathSchema.safeParse("$ROOT/$TASK/final.mp4").success).toBe(false);
  });
});
