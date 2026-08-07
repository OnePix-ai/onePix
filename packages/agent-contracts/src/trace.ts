import {
  contractVersionSchema,
  historyJsonValueSchema,
} from "@onepix/domain";
import { z } from "zod";

import { approvalDecisionSchema } from "./approval.js";
import { budgetConsumptionSchema } from "./budget.js";
import {
  agentSkillReferenceSchema,
  agentTaskIdSchema,
  agentToolReferenceSchema,
  isSecretBearingKey,
  isSecretBearingString,
  REDACTED,
  secretSafeStringSchema,
  type JsonObject,
  type JsonValue,
} from "./safety.js";

const promptHashSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const MAX_ARGUMENT_DEPTH = 32;
const MAX_ARGUMENT_NODES = 4_096;
const MAX_OBJECT_KEYS = 256;
const MAX_ARRAY_ITEMS = 256;
const MAX_ARGUMENT_STRING_BYTES = 16 * 1_024;
const MAX_ARGUMENT_SERIALIZED_BYTES = 64 * 1_024;
const MAX_TRACE_EVENT_SERIALIZED_BYTES = 64 * 1_024;

interface SanitizeBudget {
  exceededSerializedBytes: boolean;
  serializedByteLimit: number;
  visitedNodes: number;
}

interface SanitizedValue {
  readonly serializedBytes: number;
  readonly value: JsonValue;
}

const metadataTextSchema = secretSafeStringSchema(
  z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  "Trace metadata contains secret-bearing text",
);

function stringByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function jsonPrimitiveByteLength(value: boolean | null | number | string): number {
  return stringByteLength(JSON.stringify(value));
}

function jsonSerializedByteLength(value: unknown): number {
  return stringByteLength(JSON.stringify(value));
}

function isArrayIndexKey(key: string): boolean {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(key)) {
    return false;
  }
  const index = Number(key);
  return Number.isSafeInteger(index) && index >= 0 && index <= 4_294_967_294;
}

function redactedValue(): SanitizedValue {
  return {
    serializedBytes: jsonPrimitiveByteLength(REDACTED),
    value: REDACTED,
  };
}

function sanitizeValue(
  value: unknown,
  budget: SanitizeBudget,
  depth: number,
  stack: WeakSet<object>,
  ancestorSerializedBytes: number,
): SanitizedValue {
  budget.visitedNodes += 1;
  if (budget.visitedNodes > MAX_ARGUMENT_NODES || depth > MAX_ARGUMENT_DEPTH) {
    return redactedValue();
  }
  if (value === null || typeof value === "boolean") {
    const serializedBytes = jsonPrimitiveByteLength(value);
    if (ancestorSerializedBytes + serializedBytes > budget.serializedByteLimit) {
      budget.exceededSerializedBytes = true;
      return redactedValue();
    }
    return { serializedBytes, value };
  }
  if (typeof value === "string") {
    const sanitized = isSecretBearingString(value) || stringByteLength(value) > MAX_ARGUMENT_STRING_BYTES
      ? redactedValue()
      : { serializedBytes: jsonPrimitiveByteLength(value), value };
    if (ancestorSerializedBytes + sanitized.serializedBytes > budget.serializedByteLimit) {
      budget.exceededSerializedBytes = true;
      return redactedValue();
    }
    return sanitized;
  }
  if (typeof value === "number") {
    const sanitized = Number.isFinite(value)
      ? { serializedBytes: jsonPrimitiveByteLength(value), value }
      : redactedValue();
    if (ancestorSerializedBytes + sanitized.serializedBytes > budget.serializedByteLimit) {
      budget.exceededSerializedBytes = true;
      return redactedValue();
    }
    return sanitized;
  }
  if (value === undefined || typeof value !== "object") {
    return redactedValue();
  }
  if (stack.has(value)) {
    return redactedValue();
  }
  stack.add(value);
  if (Array.isArray(value)) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    if (
      lengthDescriptor === undefined ||
      lengthDescriptor.enumerable ||
      !("value" in lengthDescriptor) ||
      !Number.isInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0 ||
      lengthDescriptor.value > MAX_ARRAY_ITEMS
    ) {
      stack.delete(value);
      return redactedValue();
    }
    const length = lengthDescriptor.value as number;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === "symbol" || (key !== "length" && !isArrayIndexKey(key))) {
        stack.delete(value);
        return redactedValue();
      }
      if (key !== "length" && Number(key) >= length) {
        stack.delete(value);
        return redactedValue();
      }
    }
    const sanitizedArray: JsonValue[] = [];
    let serializedBytes = 2;
    if (ancestorSerializedBytes + serializedBytes > budget.serializedByteLimit) {
      budget.exceededSerializedBytes = true;
      stack.delete(value);
      return redactedValue();
    }
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      let nested: SanitizedValue;
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        nested = redactedValue();
        if (ancestorSerializedBytes + serializedBytes + (sanitizedArray.length === 0 ? 0 : 1) + nested.serializedBytes > budget.serializedByteLimit) {
          budget.exceededSerializedBytes = true;
          stack.delete(value);
          return redactedValue();
        }
      } else {
        const commaBytes = sanitizedArray.length === 0 ? 0 : 1;
        nested = sanitizeValue(
          descriptor.value,
          budget,
          depth + 1,
          stack,
          ancestorSerializedBytes + serializedBytes + commaBytes,
        );
        if (budget.exceededSerializedBytes) {
          stack.delete(value);
          return redactedValue();
        }
      }
      serializedBytes += nested.serializedBytes + (sanitizedArray.length === 0 ? 0 : 1);
      if (ancestorSerializedBytes + serializedBytes > budget.serializedByteLimit) {
        budget.exceededSerializedBytes = true;
        stack.delete(value);
        return redactedValue();
      }
      sanitizedArray.push(nested.value);
    }
    stack.delete(value);
    return { serializedBytes, value: sanitizedArray };
  }

  const sanitized = Object.create(null) as JsonObject;
  const keys = Reflect.ownKeys(value).filter((key): key is string => typeof key === "string");
  let serializedBytes = 2;
  if (ancestorSerializedBytes + serializedBytes > budget.serializedByteLimit) {
    budget.exceededSerializedBytes = true;
    stack.delete(value);
    return redactedValue();
  }
  let outputKeys = 0;
  for (const key of keys.slice(0, MAX_OBJECT_KEYS)) {
    if (isSecretBearingKey(key)) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      continue;
    }
    const keyBytes = jsonPrimitiveByteLength(key);
    const commaBytes = outputKeys === 0 ? 0 : 1;
    const overheadBytes = keyBytes + 1 + commaBytes;
    if (ancestorSerializedBytes + serializedBytes + overheadBytes > budget.serializedByteLimit) {
      budget.exceededSerializedBytes = true;
      stack.delete(value);
      return redactedValue();
    }
    const nested = sanitizeValue(
      descriptor.value,
      budget,
      depth + 1,
      stack,
      ancestorSerializedBytes + serializedBytes + overheadBytes,
    );
    if (budget.exceededSerializedBytes) {
      stack.delete(value);
      return redactedValue();
    }
    serializedBytes += overheadBytes + nested.serializedBytes;
    if (ancestorSerializedBytes + serializedBytes > budget.serializedByteLimit) {
      budget.exceededSerializedBytes = true;
      stack.delete(value);
      return redactedValue();
    }
    Object.defineProperty(sanitized, key, {
      configurable: true,
      enumerable: true,
      value: nested.value,
      writable: true,
    });
    outputKeys += 1;
  }
  stack.delete(value);
  return { serializedBytes, value: sanitized };
}

function sanitizeArguments(value: unknown): Record<string, JsonValue> {
  const budget = {
    exceededSerializedBytes: false,
    serializedByteLimit: MAX_ARGUMENT_SERIALIZED_BYTES,
    visitedNodes: 0,
  };
  const sanitized = sanitizeValue(value, budget, 0, new WeakSet(), 0);
  if (
    budget.exceededSerializedBytes ||
    sanitized.value === null ||
    Array.isArray(sanitized.value) ||
    typeof sanitized.value !== "object"
  ) {
    return { redacted: REDACTED };
  }
  historyJsonValueSchema.parse(sanitized.value);
  return sanitized.value;
}

const sanitizedArgumentsSchema = z
  .unknown()
  .transform(sanitizeArguments);

export const agentTraceSchema = z
  .object({
    approval: approvalDecisionSchema,
    arguments: sanitizedArgumentsSchema,
    budget_consumption: budgetConsumptionSchema,
    model: z
      .object({
        id: metadataTextSchema,
        prompt_hash: promptHashSchema,
        prompt_version: contractVersionSchema,
      })
      .strict(),
    pipeline_task_id: agentTaskIdSchema,
    schema_version: z.literal(1),
    skill: agentSkillReferenceSchema,
    tool: agentToolReferenceSchema,
  })
  .strict()
  .transform((trace, context) => {
    if (jsonSerializedByteLength(trace) <= MAX_TRACE_EVENT_SERIALIZED_BYTES) {
      return trace;
    }
    const redactedTrace = { ...trace, arguments: { redacted: REDACTED } };
    if (jsonSerializedByteLength(redactedTrace) <= MAX_TRACE_EVENT_SERIALIZED_BYTES) {
      return redactedTrace;
    }
    context.addIssue({
      code: "custom",
      message: "Trace event exceeds serialized byte limit",
      path: ["arguments"],
    });
    return z.NEVER;
  });

export type AgentTraceEventV1 = z.infer<typeof agentTraceSchema>;
