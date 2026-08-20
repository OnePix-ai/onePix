import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { capabilitySelectionSchema } from "../capability.js";
import { draftSpeechSchema, normalizedSpeechSchema } from "../speech.js";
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

const textSelectionSchema = capabilitySelectionSchema.superRefine(
  (selection, context) => {
    if (selection.workflow_id !== undefined) {
      context.addIssue({
        code: "custom",
        message: "Digital Human Text cannot select a workflow",
        path: ["workflow_id"],
      });
    }
  },
);

const draftCapabilityUseSchema = z.object({
  parameters: standardSafeJsonRecordSchema.optional(),
  selection: capabilitySelectionSchema,
}).strict();

const normalizedCapabilityUseSchema = z.object({
  parameters: standardSafeJsonRecordSchema,
  selection: capabilitySelectionSchema,
}).strict();

const draftCommonFields = {
  character: resourceRefSchema,
  schema_version: z.literal(2),
  speech: draftSpeechSchema,
  text_selection: textSelectionSchema,
  user_direction: boundedText(maxDirectionCodePoints).optional(),
  video: draftCapabilityUseSchema,
};

const normalizedCommonFields = {
  character: resourceRefSchema,
  schema_version: z.literal(2),
  speech: normalizedSpeechSchema,
  text_selection: textSelectionSchema,
  user_direction: boundedText(maxDirectionCodePoints),
  video: normalizedCapabilityUseSchema,
};

const draftProductInputSchema = z.object({
  ...draftCommonFields,
  mode: z.literal("product"),
  presenter: draftCapabilityUseSchema,
  product: resourceRefSchema,
  product_name: boundedText(maxProductNameCodePoints).optional(),
  script: boundedText(maxScriptCodePoints).optional(),
}).strict().superRefine((value, context) => {
  if (
    (value.script === undefined || value.script.trim().length === 0) &&
    (value.product_name === undefined || value.product_name.trim().length === 0)
  ) {
    context.addIssue({
      code: "custom",
      message: "Product mode requires a script or product name",
    });
  }
});

const normalizedProductInputSchema = z.object({
  ...normalizedCommonFields,
  mode: z.literal("product"),
  presenter: normalizedCapabilityUseSchema,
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

const draftCustomInputSchema = z.object({
  ...draftCommonFields,
  mode: z.literal("custom"),
  script: boundedNonBlankText(maxScriptCodePoints),
}).strict();

const normalizedCustomInputSchema = z.object({
  ...normalizedCommonFields,
  mode: z.literal("custom"),
  script: boundedNonBlankText(maxScriptCodePoints),
}).strict();

function validateResourceOwnership(
  value: z.output<typeof normalizedProductInputSchema> | z.output<typeof normalizedCustomInputSchema>,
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

export const digitalHumanDraftInputSchema = z.discriminatedUnion("mode", [
  draftProductInputSchema,
  draftCustomInputSchema,
]);

export const digitalHumanInputSchema = z.discriminatedUnion("mode", [
  normalizedProductInputSchema,
  normalizedCustomInputSchema,
]).superRefine(validateResourceOwnership);

export type DigitalHumanDraftInputV2 = z.output<typeof digitalHumanDraftInputSchema>;
export type DigitalHumanInputV2 = z.output<typeof digitalHumanInputSchema>;
export type DigitalHumanProductInputV2 = z.output<typeof normalizedProductInputSchema>;
export type DigitalHumanCustomInputV2 = z.output<typeof normalizedCustomInputSchema>;
