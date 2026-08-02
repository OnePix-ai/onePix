import { isProxy } from "node:util/types";

const arrayIsArray = Array.isArray;
const arrayPrototype = Array.prototype;
const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const getOwnPropertyNames = Object.getOwnPropertyNames;
const getOwnPropertySymbols = Object.getOwnPropertySymbols;
const getPrototypeOf = Object.getPrototypeOf;
const objectPrototype = Object.prototype;

export function snapshotExactOwnDataRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  assertRecordShape(value);
  const names = getOwnPropertyNames(value);
  if (getOwnPropertySymbols(value).length !== 0) throw new TypeError("Invalid record");
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index]!;
    if (!contains(required, name) && !contains(optional, name)) {
      throw new TypeError("Invalid record");
    }
  }

  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (let index = 0; index < required.length; index += 1) {
    const name = required[index]!;
    snapshot[name] = ownEnumerableDataValue(value, name);
  }
  for (let index = 0; index < optional.length; index += 1) {
    const name = optional[index]!;
    const descriptor = getOwnPropertyDescriptor(value, name);
    if (descriptor === undefined) continue;
    if (!descriptor.enumerable || !("value" in descriptor)) throw new TypeError("Invalid record");
    snapshot[name] = descriptor.value;
  }
  return Object.freeze(snapshot);
}

export function snapshotOwnDataEntries(
  value: unknown,
): readonly (readonly [string, unknown])[] {
  assertRecordShape(value);
  if (getOwnPropertySymbols(value).length !== 0) throw new TypeError("Invalid record");
  const names = getOwnPropertyNames(value);
  const entries: Array<readonly [string, unknown]> = [];
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index]!;
    entries.push(Object.freeze([name, ownEnumerableDataValue(value, name)] as const));
  }
  return Object.freeze(entries);
}

export function snapshotExactOwnDataArray(value: unknown): readonly unknown[] {
  if (
    !arrayIsArray(value) ||
    isProxy(value) ||
    getPrototypeOf(value) !== arrayPrototype ||
    getOwnPropertySymbols(value).length !== 0
  ) {
    throw new TypeError("Invalid array");
  }
  const lengthDescriptor = getOwnPropertyDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    lengthDescriptor.enumerable ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0
  ) {
    throw new TypeError("Invalid array");
  }
  const length = lengthDescriptor.value as number;
  const names = getOwnPropertyNames(value);
  if (names.length !== length + 1) throw new TypeError("Invalid array");

  const snapshot: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    snapshot.push(ownEnumerableDataValue(value, String(index)));
  }
  return Object.freeze(snapshot);
}

function assertRecordShape(value: unknown): asserts value is object {
  if (
    value === null ||
    typeof value !== "object" ||
    arrayIsArray(value) ||
    isProxy(value) ||
    getPrototypeOf(value) !== objectPrototype
  ) {
    throw new TypeError("Invalid record");
  }
}

function ownEnumerableDataValue(value: object, name: string): unknown {
  const descriptor = getOwnPropertyDescriptor(value, name);
  if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
    throw new TypeError("Invalid record");
  }
  return descriptor.value;
}

function contains(values: readonly string[], expected: string): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] === expected) return true;
  }
  return false;
}
