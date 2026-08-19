import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { capabilitySelectionSchema } from "./capability.js";
import { legacyCapabilitySelectionSchema } from "./capability-legacy.js";

const optionalResourceRefSchema = resourceRefSchema.nullable().optional();
const directSelectionSchema = capabilitySelectionSchema.superRefine(
  (selection, context) => {
    if (selection.workflow_id !== undefined) {
      context.addIssue({
        code: "custom",
        message: "Direct Speech cannot select a workflow",
        path: ["workflow_id"],
      });
    }
  },
);
const workflowSelectionSchema = capabilitySelectionSchema.superRefine(
  (selection, context) => {
    if (selection.workflow_id === undefined) {
      context.addIssue({
        code: "custom",
        message: "Workflow Speech requires an exact workflow",
        path: ["workflow_id"],
      });
    }
  },
);

export const draftSpeechSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("direct"),
    reference_audio: optionalResourceRefSchema,
    selection: directSelectionSchema,
    speed: z.number().min(0.5).max(2).optional(),
    voice_id: z.string().min(1).max(256).optional(),
  }).strict(),
  z.object({
    mode: z.literal("workflow"),
    reference_audio: optionalResourceRefSchema,
    selection: workflowSelectionSchema,
    speed: z.number().min(0.5).max(2).optional(),
    voice_id: z.string().min(1).max(256).optional(),
  }).strict(),
]);

export const normalizedSpeechSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("direct"),
    reference_audio: resourceRefSchema.nullable(),
    selection: directSelectionSchema,
    speed: z.number().min(0.5).max(2),
    voice_id: z.string().min(1).max(256),
  }).strict(),
  z.object({
    mode: z.literal("workflow"),
    reference_audio: resourceRefSchema.nullable(),
    selection: workflowSelectionSchema,
    speed: z.number().min(0.5).max(2),
    voice_id: z.string().min(1).max(256),
  }).strict(),
]);

export type DraftSpeechInput = z.output<typeof draftSpeechSchema>;
export type NormalizedSpeechInput = z.output<typeof normalizedSpeechSchema>;

export function normalizeSpeechInput(
  value: DraftSpeechInput,
): NormalizedSpeechInput {
  const common = {
    reference_audio: value.reference_audio ?? null,
    selection: value.selection,
    speed: value.speed ?? 1.2,
    voice_id: value.voice_id ?? "zh-CN-YunjianNeural",
  };
  return normalizedSpeechSchema.parse({ ...common, mode: value.mode });
}

// Frozen schema-version-1 readers are package-local compatibility details.
export const legacyDraftSpeechSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("local"),
    reference_audio: optionalResourceRefSchema,
    speed: z.number().min(0.5).max(2).optional(),
    voice_id: z.string().min(1).max(256).optional(),
  }).strict(),
  z.object({
    mode: z.literal("workflow"),
    reference_audio: optionalResourceRefSchema,
    selection: legacyCapabilitySelectionSchema,
    speed: z.number().min(0.5).max(2).optional(),
    voice_id: z.string().min(1).max(256).optional(),
  }).strict(),
]);

export const legacyNormalizedSpeechSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("local"),
    reference_audio: resourceRefSchema.nullable(),
    speed: z.number().min(0.5).max(2),
    voice_id: z.string().min(1).max(256),
  }).strict(),
  z.object({
    mode: z.literal("workflow"),
    reference_audio: resourceRefSchema.nullable(),
    selection: legacyCapabilitySelectionSchema,
    speed: z.number().min(0.5).max(2),
    voice_id: z.string().min(1).max(256),
  }).strict(),
]);

export type LegacyDraftSpeechInput = z.output<typeof legacyDraftSpeechSchema>;
export type LegacyNormalizedSpeechInput = z.output<
  typeof legacyNormalizedSpeechSchema
>;

export function normalizeLegacySpeechInput(
  value: LegacyDraftSpeechInput | undefined,
): LegacyNormalizedSpeechInput {
  const speech = value ?? { mode: "local" as const };
  const common = {
    reference_audio: speech.reference_audio ?? null,
    speed: speech.speed ?? 1.2,
    voice_id: speech.voice_id ?? "zh-CN-YunjianNeural",
  };
  return legacyNormalizedSpeechSchema.parse(speech.mode === "workflow"
    ? { ...common, mode: "workflow", selection: speech.selection }
    : { ...common, mode: "local" });
}
