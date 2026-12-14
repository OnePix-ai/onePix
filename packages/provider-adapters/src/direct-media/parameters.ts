import {
  strictJsonRecordSchema,
  type StrictJsonRecord,
  type StrictJsonValue,
} from "@onepix/model-ports";
import { z } from "zod";

export type DirectMediaEnumValue = string | number | boolean;

export type DirectMediaParameterDefinition =
  | {
      readonly default?: boolean;
      readonly kind: "boolean";
      readonly required?: boolean;
    }
  | {
      readonly default?: DirectMediaEnumValue;
      readonly kind: "enum";
      readonly required?: boolean;
      readonly values: readonly DirectMediaEnumValue[];
    }
  | {
      readonly default?: number;
      readonly kind: "integer" | "number";
      readonly maximum: number;
      readonly minimum: number;
      readonly required?: boolean;
    }
  | {
      readonly default?: string;
      readonly kind: "string";
      readonly maximum_length: number;
      readonly minimum_length: number;
      readonly required?: boolean;
    };

export type DirectMediaParameterDefinitions = Readonly<
  Record<string, DirectMediaParameterDefinition>
>;

export interface DirectMediaParameterValidator {
  readonly parameter_schema: StrictJsonRecord;
  parse(value: unknown): StrictJsonRecord;
}

export interface DirectMediaParameterValidatorOptions {
  readonly exactly_one_of?: readonly [string, string];
}

const parameterNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u);
const enumValueSchema = z.union([
  z.string().max(1_024),
  z.number().finite(),
  z.boolean(),
]);
const requiredSchema = z.boolean().optional();

const booleanDefinitionSchema = z.object({
  default: z.boolean().optional(),
  kind: z.literal("boolean"),
  required: requiredSchema,
}).strict();

const enumDefinitionSchema = z.object({
  default: enumValueSchema.optional(),
  kind: z.literal("enum"),
  required: requiredSchema,
  values: z.array(enumValueSchema).min(1).max(128),
}).strict().superRefine((value, context) => {
  const keys = value.values.map(enumValueKey);
  if (new Set(keys).size !== keys.length) {
    context.addIssue({
      code: "custom",
      message: "Direct media enum values must be unique",
      path: ["values"],
    });
  }
  if (
    value.default !== undefined &&
    !value.values.some((candidate) => sameEnumValue(candidate, value.default!))
  ) {
    context.addIssue({
      code: "custom",
      message: "Direct media enum default must be declared",
      path: ["default"],
    });
  }
});

const numericDefinitionSchema = z.object({
  default: z.number().finite().optional(),
  kind: z.enum(["integer", "number"]),
  maximum: z.number().finite(),
  minimum: z.number().finite(),
  required: requiredSchema,
}).strict().superRefine((value, context) => {
  if (value.minimum > value.maximum) {
    context.addIssue({
      code: "custom",
      message: "Direct media numeric minimum cannot exceed maximum",
      path: ["minimum"],
    });
  }
  if (value.kind === "integer" && (
    !Number.isSafeInteger(value.minimum) ||
    !Number.isSafeInteger(value.maximum) ||
    (value.default !== undefined && !Number.isSafeInteger(value.default))
  )) {
    context.addIssue({
      code: "custom",
      message: "Direct media integer bounds and defaults must be safe integers",
      path: ["kind"],
    });
  }
  if (
    value.default !== undefined &&
    (value.default < value.minimum || value.default > value.maximum)
  ) {
    context.addIssue({
      code: "custom",
      message: "Direct media numeric default is outside its range",
      path: ["default"],
    });
  }
});

const stringDefinitionSchema = z.object({
  default: z.string().optional(),
  kind: z.literal("string"),
  maximum_length: z.number().int().safe().nonnegative().max(1_000_000),
  minimum_length: z.number().int().safe().nonnegative().max(1_000_000),
  required: requiredSchema,
}).strict().superRefine((value, context) => {
  if (value.minimum_length > value.maximum_length) {
    context.addIssue({
      code: "custom",
      message: "Direct media string minimum length cannot exceed maximum length",
      path: ["minimum_length"],
    });
  }
  if (
    value.default !== undefined &&
    (value.default.length < value.minimum_length || value.default.length > value.maximum_length)
  ) {
    context.addIssue({
      code: "custom",
      message: "Direct media string default is outside its length range",
      path: ["default"],
    });
  }
});

const parameterDefinitionSchema = z.discriminatedUnion("kind", [
  booleanDefinitionSchema,
  enumDefinitionSchema,
  numericDefinitionSchema,
  stringDefinitionSchema,
]);
const parameterDefinitionsSchema = z.record(parameterNameSchema, parameterDefinitionSchema)
  .refine((value) => Object.keys(value).length <= 64, "Too many direct media parameters");
const parameterValidatorOptionsSchema = z.object({
  exactly_one_of: z.tuple([parameterNameSchema, parameterNameSchema]).optional(),
}).strict();
const validators = new WeakSet<object>();
const providerControlledParameterNames = new Set([
  "__proto__",
  "adapter",
  "capability",
  "constructor",
  "endpoint",
  "headers",
  "method",
  "operation",
  "origin",
  "output_policy",
  "protocol",
  "prototype",
  "proxy",
  "submission",
  "supports_cancel",
  "transport",
]);

export function createDirectMediaParameterValidator(
  value: DirectMediaParameterDefinitions,
  options: DirectMediaParameterValidatorOptions = {},
): DirectMediaParameterValidator {
  assertDefinitionRecord(value);
  const parsed = parameterDefinitionsSchema.parse(value) as Record<
    string,
    DirectMediaParameterDefinition
  >;
  const names = Object.keys(parsed).sort(compareStrings);
  for (const name of names) {
    if (isProviderControlledParameter(name)) {
      throw new TypeError("Direct media parameter definition is invalid");
    }
    strictJsonRecordSchema.parse({ [name]: null });
    const definition = parsed[name]!;
    for (const candidate of definitionValues(definition)) {
      strictJsonRecordSchema.parse({ value: candidate });
    }
  }

  const mutableDefinitions = Object.create(null) as Record<
    string,
    DirectMediaParameterDefinition
  >;
  for (const name of names) {
    mutableDefinitions[name] = freezeValue(parsed[name]) as DirectMediaParameterDefinition;
  }
  const definitions = Object.freeze(mutableDefinitions) as DirectMediaParameterDefinitions;
  const parsedOptions = parameterValidatorOptionsSchema.parse(options);
  const exactlyOneOf = parsedOptions.exactly_one_of;
  if (exactlyOneOf !== undefined) {
    const [left, right] = exactlyOneOf;
    if (
      left === right ||
      !Object.prototype.hasOwnProperty.call(definitions, left) ||
      !Object.prototype.hasOwnProperty.call(definitions, right) ||
      definitions[left]?.default !== undefined ||
      definitions[right]?.default !== undefined ||
      definitions[left]?.required === true ||
      definitions[right]?.required === true
    ) {
      throw new TypeError("Direct media parameter constraint is invalid");
    }
  }
  const required = names.filter((name) =>
    definitions[name]?.required === true && definitions[name]?.default === undefined
  );
  const properties = Object.fromEntries(names.map((name) => [
    name,
    definitionDescriptor(definitions[name]!),
  ]));
  const parameterSchema = freezeValue({
    additionalProperties: false,
    ...(exactlyOneOf === undefined ? {} : {
      oneOf: exactlyOneOf.map((name) => ({ required: [name] })),
    }),
    properties,
    ...(required.length === 0 ? {} : { required }),
    type: "object",
  }) as StrictJsonRecord;

  const validator: DirectMediaParameterValidator = Object.freeze({
    parameter_schema: parameterSchema,
    parse(input: unknown): StrictJsonRecord {
      const neutral = strictJsonRecordSchema.parse(input);
      const inputNames = Object.keys(neutral);
      if (inputNames.some((name) => !Object.prototype.hasOwnProperty.call(definitions, name))) {
        throw new TypeError("Direct media parameters are invalid");
      }
      if (
        exactlyOneOf !== undefined &&
        exactlyOneOf.filter((name) => Object.prototype.hasOwnProperty.call(neutral, name)).length !== 1
      ) {
        throw new TypeError("Direct media parameters are invalid");
      }
      const result: Record<string, StrictJsonValue> = {};
      for (const name of names) {
        const definition = definitions[name]!;
        const candidate = Object.prototype.hasOwnProperty.call(neutral, name)
          ? neutral[name]
          : definition.default;
        if (candidate === undefined) {
          if (definition.required === true) {
            throw new TypeError("Direct media parameters are invalid");
          }
          continue;
        }
        if (!matchesDefinition(candidate, definition)) {
          throw new TypeError("Direct media parameters are invalid");
        }
        result[name] = candidate;
      }
      return freezeValue(result) as StrictJsonRecord;
    },
  });
  validators.add(validator);
  return validator;
}

export function isDirectMediaParameterValidator(
  value: unknown,
): value is DirectMediaParameterValidator {
  return value !== null && typeof value === "object" && validators.has(value);
}

// Generic chat descriptors carry {}. Keep that identity while validating
// vision calls with the same closed, parameterless validator as native vision.
export const chatVisionParameters = Object.freeze({
  parameter_schema: Object.freeze({}),
  parse: createDirectMediaParameterValidator({}).parse,
});
validators.add(chatVisionParameters);

function matchesDefinition(
  value: StrictJsonValue,
  definition: DirectMediaParameterDefinition,
): value is DirectMediaEnumValue {
  switch (definition.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "enum":
      return (typeof value === "string" || typeof value === "number" || typeof value === "boolean") &&
        definition.values.some((candidate) => sameEnumValue(candidate, value));
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value) &&
        value >= definition.minimum && value <= definition.maximum;
    case "number":
      return typeof value === "number" && Number.isFinite(value) &&
        value >= definition.minimum && value <= definition.maximum;
    case "string":
      return typeof value === "string" &&
        value.length >= definition.minimum_length && value.length <= definition.maximum_length;
  }
}

function definitionDescriptor(definition: DirectMediaParameterDefinition): StrictJsonRecord {
  switch (definition.kind) {
    case "boolean":
      return freezeValue({
        ...(definition.default === undefined ? {} : { default: definition.default }),
        type: "boolean",
      }) as StrictJsonRecord;
    case "enum":
      return freezeValue({
        ...(definition.default === undefined ? {} : { default: definition.default }),
        enum: [...definition.values],
      }) as StrictJsonRecord;
    case "integer":
    case "number":
      return freezeValue({
        ...(definition.default === undefined ? {} : { default: definition.default }),
        maximum: definition.maximum,
        minimum: definition.minimum,
        type: definition.kind,
      }) as StrictJsonRecord;
    case "string":
      return freezeValue({
        ...(definition.default === undefined ? {} : { default: definition.default }),
        maxLength: definition.maximum_length,
        minLength: definition.minimum_length,
        type: "string",
      }) as StrictJsonRecord;
  }
}

function definitionValues(
  definition: DirectMediaParameterDefinition,
): readonly DirectMediaEnumValue[] {
  if (definition.kind === "enum") {
    return definition.default === undefined
      ? definition.values
      : [...definition.values, definition.default];
  }
  return definition.default === undefined ? [] : [definition.default];
}

function enumValueKey(value: DirectMediaEnumValue): string {
  return `${typeof value}:${JSON.stringify(value)}`;
}

function sameEnumValue(left: DirectMediaEnumValue, right: DirectMediaEnumValue): boolean {
  return typeof left === typeof right && Object.is(left, right);
}

function isProviderControlledParameter(name: string): boolean {
  // HappyWan's generation mode is an enum, distinct from task-identity fields.
  if (name === "reference_task_type") return false;
  return providerControlledParameterNames.has(name) || name.split("_").some((segment) =>
    ["model", "path", "provider", "resource", "route", "task", "url"].includes(segment)
  );
}

function assertDefinitionRecord(value: unknown): asserts value is DirectMediaParameterDefinitions {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Direct media parameter definition is invalid");
  }
  const prototype = Object.getPrototypeOf(value);
  const ownKeys = Reflect.ownKeys(value);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    ownKeys.some((key) =>
      typeof key !== "string" ||
      !Object.prototype.propertyIsEnumerable.call(value, key) ||
      isProviderControlledParameter(key)
    )
  ) {
    throw new TypeError("Direct media parameter definition is invalid");
  }
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]),
    ));
  }
  return value;
}
