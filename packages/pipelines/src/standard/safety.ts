import { standardSafeJsonValueSchema } from "@onepix/application";
import { z } from "zod";

function boundedStandardSafeString(maximumCodePoints: number) {
  return z.string().superRefine((value, context) => {
    if (value.trim().length === 0) {
      context.addIssue({ code: "custom", message: "Expected non-whitespace text" });
    }
    if ([...value].length > maximumCodePoints) {
      context.addIssue({
        code: "custom",
        message: `Expected at most ${maximumCodePoints} Unicode code points`,
      });
    }
    const safe = standardSafeJsonValueSchema.safeParse(value);
    if (!safe.success) {
      context.addIssue({ code: "custom", message: "Expected Standard-safe text" });
    }
  });
}

export const standardNarrationSchema = boundedStandardSafeString(100_000);
export const standardCheckpointTitleSchema = boundedStandardSafeString(200);
export const standardVisualPromptSchema = boundedStandardSafeString(20_000);

export const standardNarrationArraySchema = z.array(standardNarrationSchema);
export const standardVisualPromptArraySchema = z.array(standardVisualPromptSchema);
