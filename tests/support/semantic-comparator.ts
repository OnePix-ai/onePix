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
