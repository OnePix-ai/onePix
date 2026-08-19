import {
  modelDescriptorSchema,
  safeProviderProfileV4Schema,
  speechRequestSchema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type SpeechSynthesisRequest,
} from "@onepix/model-ports";

import {
  directTtsProtocolBindingSchema,
  type DirectTtsProtocolBinding,
} from "./binding.js";

interface SnapshotBudget {
  nodes: number;
}

const MAX_SNAPSHOT_DEPTH = 128;
const MAX_SNAPSHOT_NODES = 100_000;

export function pinTtsBinding(value: unknown): DirectTtsProtocolBinding {
  return pinWithSchema(value, directTtsProtocolBindingSchema);
}

export function pinTtsProfile(value: unknown): SafeProviderProfileV4 {
  return pinWithSchema(value, safeProviderProfileV4Schema);
}

export function pinTtsModel(value: unknown): ModelDescriptor {
  return pinWithSchema(value, modelDescriptorSchema);
}

export function pinTtsRequest(value: unknown): SpeechSynthesisRequest {
  return pinWithSchema(value, speechRequestSchema);
}

function pinWithSchema<Value>(
  value: unknown,
  schema: { parse(candidate: unknown): Value },
): Value {
  return freezeValue(schema.parse(snapshotPlainData(
    value,
    0,
    { nodes: 0 },
    new WeakSet<object>(),
  )));
}

function snapshotPlainData(
  value: unknown,
  depth: number,
  budget: SnapshotBudget,
  ancestors: WeakSet<object>,
): unknown {
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_SNAPSHOT_DEPTH || budget.nodes >= MAX_SNAPSHOT_NODES) {
    throw invalidInput();
  }
  budget.nodes += 1;
  if (ancestors.has(value)) throw invalidInput();
  ancestors.add(value);
  try {
    const prototype = Object.getPrototypeOf(value);
    const keys = Reflect.ownKeys(value);
    if (Array.isArray(value)) {
      if (prototype !== Array.prototype) throw invalidInput();
      const length = ownDataValue(value, "length", false);
      if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) {
        throw invalidInput();
      }
      if (keys.length !== length + 1) throw invalidInput();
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
    if (prototype !== Object.prototype && prototype !== null) throw invalidInput();
    const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      if (typeof key !== "string") throw invalidInput();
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
    throw invalidInput();
  }
  return descriptor.value;
}

function freezeValue<Value>(value: Value): Value {
  if (Array.isArray(value)) {
    for (const nested of value) freezeValue(nested);
    return Object.freeze(value);
  }
  if (value !== null && typeof value === "object") {
    for (const nested of Object.values(value)) freezeValue(nested);
    return Object.freeze(value);
  }
  return value;
}

function invalidInput(): TypeError {
  return new TypeError("Direct TTS input is invalid");
}
