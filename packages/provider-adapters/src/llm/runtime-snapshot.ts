import {
  modelDescriptorSchema,
  safeProviderProfileV4Schema,
  textGenerationImageRequestSchema,
  textGenerationRequestSchema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type TextGenerationImageRequest,
  type TextGenerationRequest,
} from "@onepix/model-ports";

import {
  llmProtocolBindingSchema,
  type LlmProtocolBinding,
} from "./binding.js";

interface SnapshotBudget {
  nodes: number;
}

const MAX_SNAPSHOT_DEPTH = 128;
const MAX_SNAPSHOT_NODES = 100_000;

export function pinLlmProfile(value: unknown): SafeProviderProfileV4 {
  return pinWithSchema(value, safeProviderProfileV4Schema);
}

export function pinLlmModel(value: unknown): ModelDescriptor {
  return pinWithSchema(value, modelDescriptorSchema);
}

export function pinLlmTextRequest(value: unknown): TextGenerationRequest {
  return pinWithSchema(value, textGenerationRequestSchema);
}

export function pinLlmTextImageRequest(value: unknown): TextGenerationImageRequest {
  return pinWithSchema(value, textGenerationImageRequestSchema);
}

export function pinLlmBinding(value: unknown): LlmProtocolBinding {
  return pinWithSchema(value, llmProtocolBindingSchema);
}

export function freezeLlmValue<Value>(value: Value): Value {
  if (Array.isArray(value)) {
    for (const nested of value) freezeLlmValue(nested);
    return Object.freeze(value);
  }
  if (value !== null && typeof value === "object") {
    for (const nested of Object.values(value)) freezeLlmValue(nested);
    return Object.freeze(value);
  }
  return value;
}

export function snapshotLlmData(value: unknown): unknown {
  return snapshotPlainData(value, 0, { nodes: 0 }, new WeakSet<object>());
}

function pinWithSchema<Value>(
  value: unknown,
  schema: { parse(candidate: unknown): Value },
): Value {
  const snapshot = snapshotLlmData(value);
  return freezeLlmValue(schema.parse(snapshot));
}

function snapshotPlainData(
  value: unknown,
  depth: number,
  budget: SnapshotBudget,
  ancestors: WeakSet<object>,
): unknown {
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_SNAPSHOT_DEPTH || budget.nodes >= MAX_SNAPSHOT_NODES) {
    throw new TypeError("LLM input is invalid");
  }
  budget.nodes += 1;
  if (ancestors.has(value)) throw new TypeError("LLM input is invalid");
  ancestors.add(value);
  try {
    const prototype = Object.getPrototypeOf(value);
    const keys = Reflect.ownKeys(value);
    if (Array.isArray(value)) {
      if (prototype !== Array.prototype) throw new TypeError("LLM input is invalid");
      const length = ownDataValue(value, "length", false);
      if (
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 0
      ) {
        throw new TypeError("LLM input is invalid");
      }
      if (keys.length !== length + 1) {
        throw new TypeError("LLM input is invalid");
      }
      const output: unknown[] = [];
      for (let index = 0; index < length; index += 1) {
        output.push(snapshotPlainData(
          ownDataValue(value, String(index), true),
          depth + 1,
          budget,
          ancestors,
        ));
      }
      return output;
    }
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("LLM input is invalid");
    }
    const output: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      if (typeof key !== "string") throw new TypeError("LLM input is invalid");
      output[key] = snapshotPlainData(
        ownDataValue(value, key, true),
        depth + 1,
        budget,
        ancestors,
      );
    }
    return output;
  } finally {
    ancestors.delete(value);
  }
}

function ownDataValue(
  value: object,
  name: string,
  enumerable: boolean,
): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    descriptor.enumerable !== enumerable
  ) {
    throw new TypeError("LLM input is invalid");
  }
  return descriptor.value;
}
