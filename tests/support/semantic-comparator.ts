import { pipelineStages, type PipelineStage } from "@onepix/domain";

export type JsonValue = boolean | JsonObject | JsonValue[] | null | number | string;

export interface JsonObject {
  readonly [key: string]: JsonValue;
}

export interface SemanticDifference {
  readonly candidate: JsonValue;
  readonly pointer: string;
  readonly reason:
    | "list lengths differ"
    | "missing key"
    | "types differ"
    | "unexpected key"
    | "values differ";
  readonly reference: JsonValue;
}

export interface CanonicalStandardPipelineProgress {
  readonly action: string;
  readonly overall_progress: number;
  readonly stage:
    | "determine_title"
    | "finalize"
    | "generate_content"
    | "plan_visuals"
    | "post_production"
    | "produce_assets";
}

interface PythonProgressRecord {
  readonly action: null | string;
  readonly event_type: string;
  readonly extra_info: null | string;
  readonly frame_current: null | number;
  readonly frame_total: null | number;
  readonly progress: number;
  readonly sequence: number;
  readonly step: null | number;
}

interface TypeScriptProgressRecord {
  readonly action: string;
  readonly consumed_stage_progress: readonly number[];
  readonly projected_progress: number;
  readonly source_type:
    | "pipeline.cancelled"
    | "pipeline.completed"
    | "stage.completed"
    | "stage.progress"
    | "stage.started";
  readonly stage: CanonicalStandardPipelineProgress["stage"];
}

function escapePointer(value: string): string {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}

function joinPointer(pointer: string, value: number | string): string {
  return `${pointer}/${escapePointer(String(value))}`;
}

function assertJsonValue(
  value: unknown,
  label: string,
  seen: WeakSet<object>,
): asserts value is JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return;
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) {
      return;
    }
    throw new TypeError(`${label} must be JSON-compatible`);
  }
  if (typeof value !== "object") {
    throw new TypeError(`${label} must be JSON-compatible`);
  }
  if (seen.has(value)) {
    throw new TypeError(`${label} must be JSON-compatible`);
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      assertJsonValue(item, label, seen);
    }
    seen.delete(value);
    return;
  }
  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${label} must be JSON-compatible`);
  }
  for (const item of Object.values(value)) {
    assertJsonValue(item, label, seen);
  }
  seen.delete(value);
}

function valueType(
  value: JsonValue,
): "array" | "boolean" | "null" | "number" | "object" | "string" {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  switch (typeof value) {
    case "boolean":
      return "boolean";
    case "number":
      return "number";
    case "object":
      return "object";
    case "string":
      return "string";
    default:
      throw new TypeError("value must be JSON-compatible");
  }
}

function compareJsonValue(
  pointer: string,
  reference: JsonValue,
  candidate: JsonValue,
): SemanticDifference[] {
  if (valueType(reference) !== valueType(candidate)) {
    return [{ candidate, pointer, reason: "types differ", reference }];
  }
  if (Array.isArray(reference) && Array.isArray(candidate)) {
    if (reference.length !== candidate.length) {
      return [{ candidate, pointer, reason: "list lengths differ", reference }];
    }
    return reference.flatMap((item, index) =>
      compareJsonValue(joinPointer(pointer, index), item, candidate[index]!),
    );
  }
  if (
    reference !== null &&
    candidate !== null &&
    typeof reference === "object" &&
    typeof candidate === "object" &&
    !Array.isArray(reference) &&
    !Array.isArray(candidate)
  ) {
    const differences: SemanticDifference[] = [];
    const keys = new Set([...Object.keys(reference), ...Object.keys(candidate)]);
    for (const key of [...keys].sort()) {
      const childPointer = joinPointer(pointer, key);
      if (!Object.hasOwn(reference, key)) {
        differences.push({
          candidate: candidate[key]!,
          pointer: childPointer,
          reason: "unexpected key",
          reference: null,
        });
      } else if (!Object.hasOwn(candidate, key)) {
        differences.push({
          candidate: null,
          pointer: childPointer,
          reason: "missing key",
          reference: reference[key]!,
        });
      } else {
        differences.push(...compareJsonValue(childPointer, reference[key]!, candidate[key]!));
      }
    }
    return differences;
  }
  return reference === candidate
    ? []
    : [{ candidate, pointer, reason: "values differ", reference }];
}

export function compareValue(
  pointer: string,
  reference: unknown,
  candidate: unknown,
): SemanticDifference[] {
  if (pointer !== "" && !pointer.startsWith("/")) {
    throw new TypeError("pointer must be an empty string or JSON Pointer");
  }
  assertJsonValue(reference, "reference", new WeakSet());
  assertJsonValue(candidate, "candidate", new WeakSet());
  return compareJsonValue(pointer, reference, candidate);
}

function progressObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function finiteProgress(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    throw new TypeError(`${label} must be finite and between 0 and 1`);
  }
  return value;
}

function exactProgressKeys(
  record: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const actual = Object.keys(record).sort();
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    throw new TypeError(`${label} has unsupported fields`);
  }
}

function pythonProgress(value: unknown): CanonicalStandardPipelineProgress {
  const record = progressObject(value, "Python progress event");
  exactProgressKeys(
    record,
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
    "Python progress event",
  );
  const event = record as unknown as PythonProgressRecord;
  if (!Number.isSafeInteger(event.sequence) || event.sequence < 0) {
    throw new TypeError("Python progress event sequence is invalid");
  }
  const progress = finiteProgress(event.progress, "Python progress");
  const frame = event.frame_current;
  const requireNullAction = (): void => {
    if (event.action !== null) {
      throw new TypeError("Unsupported Python progress event action");
    }
  };
  switch (event.event_type) {
    case "splitting_script":
      requireNullAction();
      return { action: "split_script", overall_progress: progress, stage: "generate_content" };
    case "generating_narrations":
      requireNullAction();
      return { action: "generate_narrations", overall_progress: progress, stage: "generate_content" };
    case "generating_title":
      requireNullAction();
      return { action: "generate_title", overall_progress: progress, stage: "determine_title" };
    case "generating_image_prompts":
      requireNullAction();
      if (event.extra_info !== null && event.extra_info !== "done") {
        throw new TypeError("Unsupported Python progress event detail");
      }
      return {
        action: event.extra_info === "done" ? "visual_prompts.complete" : "visual_prompts.start",
        overall_progress: progress,
        stage: "plan_visuals",
      };
    case "processing_frame":
      requireNullAction();
      if (!Number.isSafeInteger(frame) || frame === null || frame <= 0) {
        throw new TypeError("Python frame progress requires a positive frame index");
      }
      return {
        action: `frame.${frame - 1}.start`,
        overall_progress: progress,
        stage: "produce_assets",
      };
    case "frame_step":
      if (
        event.action !== "video" ||
        !Number.isSafeInteger(frame) ||
        frame === null ||
        frame <= 0
      ) {
        throw new TypeError("Unsupported Python frame progress event");
      }
      return {
        action: `frame.${frame - 1}.complete`,
        overall_progress: progress,
        stage: "produce_assets",
      };
    case "concatenating":
      requireNullAction();
      return { action: "compose_final", overall_progress: progress, stage: "post_production" };
    case "completed":
      requireNullAction();
      return { action: "complete", overall_progress: progress, stage: "finalize" };
    default:
      throw new TypeError(`Unsupported Python progress event: ${String(event.event_type)}`);
  }
}

const standardPipelineStages = new Set<CanonicalStandardPipelineProgress["stage"]>([
  "determine_title",
  "finalize",
  "generate_content",
  "plan_visuals",
  "post_production",
  "produce_assets",
]);

function supportedTypeScriptProgress(event: TypeScriptProgressRecord): boolean {
  switch (event.stage) {
    case "generate_content":
      return (
        event.source_type === "stage.completed" &&
        (event.action === "split_script" ||
          event.action === "generate_narrations")
      );
    case "determine_title":
      return (
        event.source_type === "stage.completed" &&
        event.action === "generate_title"
      );
    case "plan_visuals":
      return (
        event.action === "visual_prompts.start" &&
          event.source_type === "stage.started"
      ) || (
        event.action === "visual_prompts.complete" &&
          event.source_type === "stage.completed"
      );
    case "produce_assets":
      return /^frame\.\d+\.start$/u.test(event.action)
        ? event.source_type === "stage.progress" ||
            event.source_type === "stage.started"
        : /^frame\.\d+\.complete$/u.test(event.action) &&
            event.source_type === "stage.progress";
    case "post_production":
      return (
        event.action === "compose_final" &&
        event.source_type === "stage.progress"
      );
    case "finalize":
      return (
        event.action === "complete" &&
        event.source_type === "pipeline.completed"
      );
  }
}

interface ParsedTypeScriptProgress {
  readonly event: TypeScriptProgressRecord;
  readonly sourceStageProgress: number;
}

function typeScriptProgress(value: unknown): ParsedTypeScriptProgress {
  const record = progressObject(value, "TypeScript progress event");
  exactProgressKeys(
    record,
    [
      "action",
      "consumed_stage_progress",
      "projected_progress",
      "source_type",
      "stage",
    ],
    "TypeScript progress event",
  );
  const event = record as unknown as TypeScriptProgressRecord;
  if (
    !standardPipelineStages.has(event.stage) ||
    typeof event.action !== "string" ||
    event.action.length === 0 ||
    ![
      "pipeline.cancelled",
      "pipeline.completed",
      "stage.completed",
      "stage.progress",
      "stage.started",
    ].includes(event.source_type) ||
    !supportedTypeScriptProgress(event)
  ) {
    throw new TypeError("Unsupported TypeScript progress event");
  }
  const projected = finiteProgress(
    event.projected_progress,
    "TypeScript Main projection",
  );
  if (
    !Array.isArray(event.consumed_stage_progress) ||
    event.consumed_stage_progress.some(
      (progress, index) =>
        !Number.isFinite(progress) ||
        progress < 0 ||
        progress > 1 ||
        (index > 0 && progress < event.consumed_stage_progress[index - 1]!),
    )
  ) {
    throw new TypeError("TypeScript stage-relative progress is invalid");
  }
  const consumed = event.consumed_stage_progress;
  const sourceStageProgress = event.source_type === "stage.progress"
    ? consumed.at(-1)
    : event.source_type === "stage.completed" ||
        event.source_type === "pipeline.completed"
      ? 1
      : 0;
  if (
    (event.source_type === "stage.progress" &&
      sourceStageProgress === undefined) ||
    (event.source_type !== "stage.progress" && consumed.length !== 0)
  ) {
    throw new TypeError("TypeScript stage-relative progress source is invalid");
  }
  const stageIndex = (pipelineStages as readonly PipelineStage[]).indexOf(
    event.stage as PipelineStage,
  );
  if (stageIndex < 0) {
    throw new TypeError("Unsupported TypeScript progress stage");
  }
  const expectedProjection = event.source_type === "pipeline.completed"
    ? 1
    : Math.min(
      0.99,
      (stageIndex + (sourceStageProgress ?? 0)) / pipelineStages.length,
    );
  if (Math.abs(projected - expectedProjection) > Number.EPSILON * 8) {
    throw new TypeError("TypeScript Main projection does not match its source event");
  }
  return { event, sourceStageProgress: sourceStageProgress ?? 0 };
}

function canonicalTypeScriptProgress(
  parsed: readonly ParsedTypeScriptProgress[],
): CanonicalStandardPipelineProgress[] {
  const frameCompletions = parsed.filter(({ event }) =>
    /^frame\.\d+\.complete$/u.test(event.action)
  ).length;
  const firstProduceUnit = parsed.find(
    ({ event }) =>
      event.stage === "produce_assets" &&
      event.consumed_stage_progress.length > 0,
  )?.event.consumed_stage_progress[0];
  let produceUnitsPerFrame = 0;
  let produceTotalUnits = 0;
  if (frameCompletions > 0) {
    if (firstProduceUnit === undefined || firstProduceUnit === 0) {
      throw new TypeError("TypeScript produce-assets unit progress is missing");
    }
    produceTotalUnits = Math.round(1 / firstProduceUnit);
    produceUnitsPerFrame = produceTotalUnits / frameCompletions;
    if (
      Math.abs(firstProduceUnit * produceTotalUnits - 1) >
        Number.EPSILON * 8 ||
      !Number.isSafeInteger(produceUnitsPerFrame) ||
      produceUnitsPerFrame < 1
    ) {
      throw new TypeError("TypeScript produce-assets unit progress is invalid");
    }
  }
  let completionOrdinal = 0;
  return parsed.map(({ event, sourceStageProgress }) => {
    let overall: number;
    switch (event.stage) {
      case "generate_content":
        overall = 0.05;
        break;
      case "determine_title":
        overall = 0.01;
        break;
      case "plan_visuals":
        overall = event.action === "visual_prompts.start" ? 0.15 : 0.3;
        break;
      case "produce_assets":
        if (event.action.endsWith(".start")) {
          overall = 0.2 + 0.6 * sourceStageProgress;
          break;
        }
        completionOrdinal += 1;
        if (frameCompletions === 0) {
          throw new TypeError("TypeScript frame completion count is invalid");
        }
        const expectedSource =
          (produceUnitsPerFrame * completionOrdinal - 1) / produceTotalUnits;
        if (
          Math.abs(sourceStageProgress - expectedSource) >
            Number.EPSILON * 8
        ) {
          throw new TypeError(
            "TypeScript frame completion source progress is invalid",
          );
        }
        overall =
          0.2 + 0.6 * ((completionOrdinal - 0.25) / frameCompletions);
        break;
      case "post_production":
        if (
          frameCompletions === 0 ||
          Math.abs(
            sourceStageProgress -
              (frameCompletions + 1) / (frameCompletions + 3),
          ) > Number.EPSILON * 8
        ) {
          throw new TypeError(
            "TypeScript post-production source progress is invalid",
          );
        }
        overall = 0.85;
        break;
      case "finalize":
        overall = 1;
        break;
    }
    return {
      action: event.action,
      overall_progress: Number(overall.toFixed(12)),
      stage: event.stage,
    };
  });
}

export function normalizeStandardPipelineProgress(
  source: "python" | "typescript",
  value: unknown,
): CanonicalStandardPipelineProgress[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Standard pipeline progress must be an array");
  }
  if (source === "python") return value.map(pythonProgress);
  const parsed = value.map(typeScriptProgress);
  const consumedByStage = new Map<string, readonly number[]>();
  for (const { event } of parsed) {
    if (event.source_type !== "stage.progress") continue;
    const previous = consumedByStage.get(event.stage) ?? [];
    if (
      event.consumed_stage_progress.length < previous.length ||
      previous.some(
        (progress, index) =>
          progress !== event.consumed_stage_progress[index],
      )
    ) {
      throw new TypeError(
        "TypeScript stage-relative progress is not a cumulative source slice",
      );
    }
    consumedByStage.set(event.stage, event.consumed_stage_progress);
  }
  return canonicalTypeScriptProgress(parsed);
}
