import {
  standardSafeJsonRecordSchema,
  type JsonObject,
} from "@onepix/application";

export type LegacyInputRecovery<Input> = (
  value: unknown,
  context: unknown,
) => Input;

export function recoverLegacyCheckpointContext<Input>(
  value: unknown,
  currentContextSchema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  recover: LegacyInputRecovery<Input> | undefined,
): unknown {
  if (currentContextSchema.safeParse(value).success || recover === undefined) {
    return value;
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("input" in value)
  ) {
    return value;
  }
  return {
    ...value,
    input: recover(value.input, value),
  };
}

export function projectV1InputCheckpointContext(
  context: JsonObject,
  sourceContext: JsonObject | undefined,
): JsonObject {
  const sourceInput = sourceContext?.input;
  if (
    sourceInput === null ||
    typeof sourceInput !== "object" ||
    Array.isArray(sourceInput) ||
    sourceInput.schema_version !== 1
  ) {
    return context;
  }
  return standardSafeJsonRecordSchema.parse({
    ...context,
    input: sourceInput,
  });
}
