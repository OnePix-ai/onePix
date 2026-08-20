import { z } from "zod";

import {
  modelIdSchema,
  providerIdSchema,
} from "../provider/descriptor.js";
import { providerProfileIdSchema } from "../provider/profile-id.js";

const unsafeVoiceIdPattern = /[/:\\?&#=\p{Cc}\p{Cf}]/u;
const credentialReferencePattern = /^credential_[a-z0-9]{26}$/u;
const localeSchema = z.string()
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u);
const voiceDisplayNameSchema = z.string().min(1).max(256).superRefine(
  (value, context) => {
    if (value !== value.trim() || /[\p{Cc}\p{Cf}]/u.test(value)) {
      context.addIssue({
        code: "custom",
        message: "Voice display name is unsafe",
      });
    }
  },
);

export const voiceIdSchema = z.string().min(1).max(256).superRefine(
  (value, context) => {
    if (
      value !== value.trim() ||
      unsafeVoiceIdPattern.test(value) ||
      credentialReferencePattern.test(value)
    ) {
      context.addIssue({
        code: "custom",
        message: "Voice ID is unsafe",
      });
    }
  },
);
export type VoiceId = z.infer<typeof voiceIdSchema>;

const voiceDescriptorObjectSchema = z.object({
  display_name: voiceDisplayNameSchema,
  locales: z.array(localeSchema).max(32),
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  verified: z.boolean(),
  voice_id: voiceIdSchema,
}).strict();

export const voiceDescriptorSchema = voiceDescriptorObjectSchema
  .superRefine((value, context) => {
    if (new Set(value.locales).size !== value.locales.length) {
      context.addIssue({
        code: "custom",
        message: "Voice locales must be unique",
        path: ["locales"],
      });
    }
  })
  .transform((value) => Object.freeze({
    ...value,
    locales: Object.freeze([...value.locales].sort()),
  }));
export type VoiceDescriptor = z.output<typeof voiceDescriptorSchema>;

const voiceCatalogObjectSchema = z.object({
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  revision: z.number().int().safe().positive(),
  schema_version: z.literal(1),
  stale: z.boolean(),
  voices: z.array(voiceDescriptorSchema).max(10_000),
}).strict();

export const voiceCatalogSchema = voiceCatalogObjectSchema
  .superRefine((value, context) => {
    const voiceIds = new Set<string>();
    for (const [index, voice] of value.voices.entries()) {
      if (
        voice.profile_id !== value.profile_id ||
        voice.provider_id !== value.provider_id ||
        voice.model_id !== value.model_id
      ) {
        context.addIssue({
          code: "custom",
          message: "Voice identity does not match its catalog",
          path: ["voices", index],
        });
      }
      if (voiceIds.has(voice.voice_id)) {
        context.addIssue({
          code: "custom",
          message: "Voice IDs must be unique",
          path: ["voices", index, "voice_id"],
        });
      }
      voiceIds.add(voice.voice_id);
    }
  })
  .transform((value) => Object.freeze({
    ...value,
    voices: Object.freeze([...value.voices].sort((left, right) =>
      left.display_name.localeCompare(right.display_name, "en") ||
      left.voice_id.localeCompare(right.voice_id, "en")
    )),
  }));
export type VoiceCatalog = z.output<typeof voiceCatalogSchema>;
