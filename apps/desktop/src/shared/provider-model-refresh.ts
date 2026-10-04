import type { ProviderModelCatalogRefresh } from "@onepix/contracts";
import type {
  ModelDescriptor,
  StrictJsonRecord,
  StrictJsonValue,
} from "@onepix/model-ports";

const MAX_STRICT_JSON_DEPTH = 128;
const MAX_STRICT_JSON_VALUES = 100_000;

export function cloneAndFreezeProviderModelCatalogRefresh(
  value: ProviderModelCatalogRefresh,
): ProviderModelCatalogRefresh {
  try {
    const state = { values: 0 };
    return Object.freeze({
      models: Object.freeze(value.models.map((model) =>
        cloneAndFreezeModelDescriptor(model, state)
      )),
      profile_id: value.profile_id,
      stale: false,
    });
  } catch {
    throw new TypeError("Invalid provider model refresh");
  }
}

function cloneAndFreezeModelDescriptor(
  model: ModelDescriptor,
  state: { values: number },
): ModelDescriptor {
  return Object.freeze({
    ...model,
    adapter: Object.freeze({ ...model.adapter }),
    capabilities: Object.freeze([...model.capabilities]),
    input_modalities: Object.freeze([...model.input_modalities]),
    output_modalities: Object.freeze([...model.output_modalities]),
    parameter_schema: cloneStrictJsonRecord(model.parameter_schema, state),
  });
}

function cloneStrictJsonRecord(
  value: StrictJsonRecord,
  state: { values: number },
): StrictJsonRecord {
  const snapshot = cloneStrictJsonValue(value, state, new WeakSet(), 0);
  if (snapshot === null || Array.isArray(snapshot) || typeof snapshot !== "object") {
    throw new TypeError("Invalid provider model parameter schema");
  }
  return snapshot as StrictJsonRecord;
}

function cloneStrictJsonValue(
  value: unknown,
  state: { values: number },
  stack: WeakSet<object>,
  depth: number,
): StrictJsonValue {
  state.values += 1;
  if (state.values > MAX_STRICT_JSON_VALUES || depth > MAX_STRICT_JSON_DEPTH) {
    throw new TypeError("Invalid provider model parameter schema");
  }
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return value as StrictJsonValue;
  }
  if (typeof value !== "object" || stack.has(value)) {
    throw new TypeError("Invalid provider model parameter schema");
  }
  stack.add(value);
  try {
    return Array.isArray(value)
      ? cloneStrictJsonArray(value, state, stack, depth)
      : cloneStrictJsonObject(value, state, stack, depth);
  } finally {
    stack.delete(value);
  }
}

function cloneStrictJsonArray(
  value: readonly unknown[],
  state: { values: number },
  stack: WeakSet<object>,
  depth: number,
): readonly StrictJsonValue[] {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(value);
  const length = dataDescriptorValue(
    Object.getOwnPropertyDescriptor(value, "length"),
    false,
  );
  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    ownKeys.length !== length + 1
  ) {
    throw new TypeError("Invalid provider model parameter schema");
  }
  const snapshot: StrictJsonValue[] = [];
  for (let index = 0; index < length; index += 1) {
    const key = String(index);
    if (ownKeys[index] !== key) {
      throw new TypeError("Invalid provider model parameter schema");
    }
    snapshot.push(cloneStrictJsonValue(
      dataDescriptorValue(descriptors[key], true),
      state,
      stack,
      depth + 1,
    ));
  }
  if (ownKeys[length] !== "length") {
    throw new TypeError("Invalid provider model parameter schema");
  }
  return Object.freeze(snapshot);
}

function cloneStrictJsonObject(
  value: object,
  state: { values: number },
  stack: WeakSet<object>,
  depth: number,
): StrictJsonRecord {
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("Invalid provider model parameter schema");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    throw new TypeError("Invalid provider model parameter schema");
  }
  const snapshot: Record<string, StrictJsonValue> = {};
  for (const key of keys as string[]) {
    Object.defineProperty(snapshot, key, {
      enumerable: true,
      value: cloneStrictJsonValue(
        dataDescriptorValue(descriptors[key], true),
        state,
        stack,
        depth + 1,
      ),
      writable: true,
    });
  }
  return Object.freeze(snapshot);
}

function dataDescriptorValue(
  descriptor: PropertyDescriptor | undefined,
  enumerable: boolean,
): unknown {
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    descriptor.enumerable !== enumerable
  ) {
    throw new TypeError("Invalid provider model parameter schema");
  }
  return descriptor.value;
}
