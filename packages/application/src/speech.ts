import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "./capability-legacy.js";

const optionalResourceRefSchema = resourceRefSchema.nullable().optional();

export const draftSpeechSchema = z.discriminatedUnion("mode", [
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

export const normalizedSpeechSchema = z.discriminatedUnion("mode", [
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

export type DraftSpeechInput = z.output<typeof draftSpeechSchema>;
export type NormalizedSpeechInput = z.output<typeof normalizedSpeechSchema>;

export function normalizeSpeechInput(
  value: DraftSpeechInput | undefined,
): NormalizedSpeechInput {
  const speech = value ?? { mode: "local" as const };
  const common = {
    reference_audio: speech.reference_audio ?? null,
    speed: speech.speed ?? 1.2,
    voice_id: speech.voice_id ?? "zh-CN-YunjianNeural",
  };
  return normalizedSpeechSchema.parse(speech.mode === "workflow"
    ? { ...common, mode: "workflow", selection: speech.selection }
    : { ...common, mode: "local" });
}
