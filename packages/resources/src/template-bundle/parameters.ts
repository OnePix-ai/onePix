export type TemplateParameterType = "boolean" | "integer" | "number" | "string";

export interface TemplateParameterSchema {
  readonly default?: boolean | number | string;
  readonly enum?: readonly (boolean | number | string)[];
  readonly maximum?: number;
  readonly minimum?: number;
  readonly type: TemplateParameterType;
}

type ParameterValues = Readonly<Record<string, unknown>>;

const maximumArrayIndex = 2 ** 32 - 2;

function isArrayIndex(key: string): boolean {
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index <= maximumArrayIndex && String(index) === key;
}

function assertPlainData(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== "object") {
    return;
  }
  if (seen.has(value)) {
    throw new TypeError("Cyclic values are not supported");
  }
  seen.add(value);

  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) {
      throw new TypeError("Arrays must use Array.prototype exactly");
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new TypeError("Symbol properties are not supported");
    }

    const descriptors = Object.getOwnPropertyDescriptors(value);
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    if (lengthDescriptor === undefined || !("value" in lengthDescriptor)) {
      throw new TypeError("Arrays must have a data length property");
    }
    let indexedProperties = 0;
    for (const key of Object.getOwnPropertyNames(descriptors)) {
      if (key === "length") {
        continue;
      }
      if (!isArrayIndex(key)) {
        throw new TypeError("Arrays may only contain indexed data properties");
      }
      const descriptor = descriptors[key];
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
        throw new TypeError("Arrays require enumerable indexed data properties");
      }
      indexedProperties += 1;
    }
    const length = lengthDescriptor.value as number;
    if (indexedProperties !== length) {
      throw new TypeError("Sparse arrays are not supported");
    }
    for (let index = 0; index < length; index += 1) {
      const descriptor = descriptors[String(index)];
      if (descriptor === undefined || !("value" in descriptor)) {
        throw new TypeError("Sparse arrays are not supported");
      }
      assertPlainData(descriptor.value, seen);
    }
    return;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("Values must use plain object prototypes");
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError("Symbol properties are not supported");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of Object.getOwnPropertyNames(descriptors)) {
    const descriptor = descriptors[key];
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new TypeError("Accessors are not supported");
    }
  }
  for (const key of Object.getOwnPropertyNames(descriptors)) {
    const descriptor = descriptors[key]!;
    if (!("value" in descriptor)) {
      throw new TypeError("Accessors are not supported");
    }
    assertPlainData(descriptor.value, seen);
  }
}

function validateValue(schema: TemplateParameterSchema, value: unknown): void {
  const validType =
    (schema.type === "string" && typeof value === "string") ||
    (schema.type === "boolean" && typeof value === "boolean") ||
    (schema.type === "number" && typeof value === "number" && Number.isFinite(value)) ||
    (schema.type === "integer" && typeof value === "number" && Number.isInteger(value));
  if (!validType) {
    throw new TypeError(`Parameter must be a ${schema.type}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      throw new RangeError("Parameter is below its minimum");
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      throw new RangeError("Parameter is above its maximum");
    }
  }
  if (schema.enum !== undefined && !schema.enum.some((candidate) => Object.is(candidate, value))) {
    throw new RangeError("Parameter is not an allowed enum value");
  }
}

export function validateTemplateParameters(
  schemas: Readonly<Record<string, TemplateParameterSchema>>,
  values: unknown,
): Readonly<Record<string, boolean | number | string>> {
  assertPlainData(values);
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    throw new TypeError("Template parameters must be a plain object");
  }
  const result: Record<string, boolean | number | string> = {};
  for (const [key, value] of Object.entries(values as ParameterValues)) {
    const schema = schemas[key];
    if (schema === undefined) {
      throw new TypeError(`Unknown template parameter: ${key}`);
    }
    validateValue(schema, value);
    result[key] = value as boolean | number | string;
  }
  for (const key of Object.keys(schemas)) {
    if (!(key in result)) {
      const schema = schemas[key]!;
      if (schema.default === undefined) {
        throw new TypeError(`Missing template parameter: ${key}`);
      }
      validateValue(schema, schema.default);
      result[key] = schema.default;
    }
  }
  return Object.freeze(result);
}

export function assertTemplateData(value: unknown): void {
  assertPlainData(value);
}

export function validateParameterValue(schema: TemplateParameterSchema, value: unknown): void {
  validateValue(schema, value);
}
