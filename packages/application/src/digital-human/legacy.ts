import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "../capability-legacy.js";
import { legacyNormalizedSpeechSchema } from "../speech.js";
import { standardSafeJsonRecordSchema } from "../standard/safety.js";

const maxScriptCodePoints = 20_000;
const maxProductNameCodePoints = 200;
const maxDirectionCodePoints = 2_000;

function boundedText(maximum: number) {
  return z.string().superRefine((value, context) => {
    if ([...value].length > maximum) {
      context.addIssue({
        code: "custom",
        message: `Expected at most ${maximum} Unicode code points`,
      });
    }
  });
}

function boundedNonBlankText(maximum: number) {
  return boundedText(maximum).superRefine((value, context) => {
    if (value.trim().length === 0) {
      context.addIssue({ code: "custom", message: "Expected non-whitespace text" });
    }
  });
}

const legacyCapabilityUseSchema = z.object({
  parameters: standardSafeJsonRecordSchema,
  selection: legacyCapabilitySelectionSchema,
}).strict();

const common = {
  character: resourceRefSchema,
  schema_version: z.literal(1),
  speech: legacyNormalizedSpeechSchema,
  user_direction: boundedText(maxDirectionCodePoints),
  video: legacyCapabilityUseSchema,
};

const product = z.object({
  ...common,
  mode: z.literal("product"),
  presenter: legacyCapabilityUseSchema,
  product: resourceRefSchema,
  product_name: boundedText(maxProductNameCodePoints),
  script: boundedText(maxScriptCodePoints),
}).strict().superRefine((value, context) => {
  if (value.script.length === 0 && value.product_name.length === 0) {
    context.addIssue({
      code: "custom",
      message: "Product mode requires a script or product name",
    });
  }
});

const custom = z.object({
  ...common,
  mode: z.literal("custom"),
  script: boundedNonBlankText(maxScriptCodePoints),
}).strict();

function validateResourceOwnership(
  value: z.output<typeof product> | z.output<typeof custom>,
  context: z.RefinementCtx,
): void {
  const references = value.mode === "product"
    ? [value.product, value.speech.reference_audio]
    : [value.speech.reference_audio];
  for (const reference of references) {
    if (reference !== null && reference.task_id !== value.character.task_id) {
      context.addIssue({
        code: "custom",
        message: "Digital Human resources must belong to one task",
      });
    }
  }
  if (
    value.mode === "product" &&
    (value.product.id === value.character.id || value.product.digest === value.character.digest)
  ) {
    context.addIssue({
      code: "custom",
      message: "Character and product resources must be distinct",
      path: ["product"],
    });
  }
}

export const legacyDigitalHumanInputSchema = z.discriminatedUnion("mode", [
  product,
  custom,
]).superRefine(validateResourceOwnership);

export type LegacyDigitalHumanInputV1 = z.output<
  typeof legacyDigitalHumanInputSchema
>;
