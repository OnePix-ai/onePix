import { z } from "zod";

import { capabilitySelectionSchema, type CapabilitySelection } from "@onepix/application";

import { adapterIdentitySchema, type AdapterIdentity } from "../generation/common.js";
import { credentialRefSchema, type CredentialRef } from "./credential.js";
import { modelDescriptorSchema, type ModelDescriptor } from "./descriptor.js";

const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const displayNameSchema = z.string().min(1).max(256);
const durationSchema = z.number().int().safe().positive();

function isExactHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "";
  } catch {
    return false;
  }
}

const exactHttpsOriginSchema = z.string().refine(
  isExactHttpsOrigin,
  "Expected an exact HTTPS origin",
);

function isExactLocalComfyUiOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    const port = Number(url.port);
    return url.protocol === "http:" &&
      url.hostname === "127.0.0.1" &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      Number.isSafeInteger(port) &&
      port >= 1 &&
      port <= 65_535 &&
      value === url.origin;
  } catch {
    return false;
  }
}

const exactLocalComfyUiOriginSchema = z.string().refine(
  isExactLocalComfyUiOrigin,
  "Expected an exact local ComfyUI origin",
);

export const providerProfileIdSchema = z.string()
  .regex(/^provider_profile_[a-z0-9]{26}$/u);
export type ProviderProfileId = z.infer<typeof providerProfileIdSchema>;

export const providerSnapshotIdSchema = z.string()
  .regex(/^provider_snapshot_[a-f0-9]{64}$/u);
export type ProviderSnapshotId = z.infer<typeof providerSnapshotIdSchema>;

export interface ProviderExecutionLimits {
  readonly concurrency: number;
  readonly connect_timeout_ms: number;
  readonly first_byte_timeout_ms: number;
  readonly idle_timeout_ms: number;
  readonly max_attempts: number;
  readonly retry_base_delay_ms: number;
  readonly retry_max_delay_ms: number;
  readonly total_timeout_ms: number;
}

export const providerExecutionLimitsSchema = z.object({
  concurrency: z.number().int().safe().positive(),
  connect_timeout_ms: durationSchema,
  first_byte_timeout_ms: durationSchema,
  idle_timeout_ms: durationSchema,
  max_attempts: z.number().int().safe().positive(),
  retry_base_delay_ms: durationSchema,
  retry_max_delay_ms: durationSchema,
  total_timeout_ms: durationSchema,
}).strict().superRefine((value, context) => {
  if (value.retry_max_delay_ms < value.retry_base_delay_ms) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Retry maximum delay must not be less than retry base delay",
      path: ["retry_max_delay_ms"],
    });
  }
});

export interface SafeProviderProxy {
  readonly origin: string;
}

export const safeProviderProxySchema = z.object({
  origin: exactHttpsOriginSchema,
}).strict();

export type ProviderEndpoint =
  | {
      readonly kind: "https";
      readonly origin: string;
      readonly proxy: SafeProviderProxy | null;
    }
  | {
      readonly kind: "comfyui-local";
      readonly origin: string;
      readonly progress: "http" | "websocket";
      readonly proxy: null;
    };

export const providerEndpointSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("https"),
    origin: exactHttpsOriginSchema,
    proxy: safeProviderProxySchema.nullable(),
  }).strict(),
  z.object({
    kind: z.literal("comfyui-local"),
    origin: exactLocalComfyUiOriginSchema,
    progress: z.enum(["http", "websocket"]),
    proxy: z.null(),
  }).strict(),
]);

export interface SafeProviderProfile {
  readonly adapter: AdapterIdentity;
  readonly credential_ref?: CredentialRef;
  readonly display_name: string;
  readonly endpoint: ProviderEndpoint;
  readonly enabled: boolean;
  readonly limits: ProviderExecutionLimits;
  readonly models: readonly ModelDescriptor[];
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
}

const safeProviderProfileObjectSchema = z.object({
  adapter: adapterIdentitySchema,
  credential_ref: credentialRefSchema.optional(),
  display_name: displayNameSchema,
  endpoint: providerEndpointSchema,
  enabled: z.boolean(),
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
}).strict();

function refineSafeProviderProfile(
  profile: Omit<z.infer<typeof safeProviderProfileObjectSchema>, "profile_id">,
  context: z.RefinementCtx,
): void {
  if (
    profile.enabled &&
    profile.endpoint.kind === "https" &&
    profile.credential_ref === undefined
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Enabled provider profiles require a credential reference",
      path: ["credential_ref"],
    });
  }
  for (const [index, model] of profile.models.entries()) {
    if (model.provider_id !== profile.provider_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Model provider ID must match its profile",
        path: ["models", index, "provider_id"],
      });
    }
    if (model.adapter.id !== profile.adapter.id || model.adapter.version !== profile.adapter.version) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Model adapter must match its profile",
        path: ["models", index, "adapter"],
      });
    }
  }
}

export const safeProviderProfileSchema = safeProviderProfileObjectSchema
  .superRefine(refineSafeProviderProfile);

export interface ProviderProfileDraft extends Omit<SafeProviderProfile, "profile_id"> {
  readonly profile_id?: ProviderProfileId;
}

export const providerProfileDraftSchema = safeProviderProfileObjectSchema
  .omit({ profile_id: true })
  .extend({ profile_id: providerProfileIdSchema.optional() })
  .superRefine(refineSafeProviderProfile);

export interface ProviderCapabilityDefaults {
  readonly image?: CapabilitySelection;
  readonly speech?: CapabilitySelection;
  readonly text?: CapabilitySelection;
  readonly video?: CapabilitySelection;
  readonly vision?: CapabilitySelection;
  readonly workflow?: CapabilitySelection;
}

export const providerCapabilityDefaultsSchema = z.object({
  image: capabilitySelectionSchema.optional(),
  speech: capabilitySelectionSchema.optional(),
  text: capabilitySelectionSchema.optional(),
  video: capabilitySelectionSchema.optional(),
  vision: capabilitySelectionSchema.optional(),
  workflow: capabilitySelectionSchema.optional(),
}).strict();

export interface ProviderConfigSnapshotBody {
  readonly defaults: ProviderCapabilityDefaults;
  readonly profiles: readonly SafeProviderProfile[];
  readonly revision: number;
  readonly schema_version: 2;
}

function validateDefault(
  capability: keyof ProviderCapabilityDefaults,
  selection: CapabilitySelection | undefined,
  profiles: readonly z.infer<typeof safeProviderProfileSchema>[],
  context: z.RefinementCtx,
): void {
  if (selection === undefined) return;
  const matchingModels = profiles.flatMap((profile) =>
    profile.provider_id === selection.provider_id && profile.enabled
      ? profile.models.filter((model) =>
        model.model_id === selection.model_id &&
        model.verified &&
        model.capabilities.includes(capability)
      )
      : []
  );
  if (matchingModels.length !== 1) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Default ${capability} selection must resolve to exactly one enabled verified model`,
      path: ["defaults", capability],
    });
  }
}

export const providerConfigSnapshotBodySchema = z.object({
  defaults: providerCapabilityDefaultsSchema,
  profiles: z.array(safeProviderProfileSchema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(2),
}).strict().superRefine((snapshot, context) => {
  const profileIds = new Set<string>();
  for (const [index, profile] of snapshot.profiles.entries()) {
    if (profileIds.has(profile.profile_id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provider profile IDs must be unique within a snapshot",
        path: ["profiles", index, "profile_id"],
      });
    }
    profileIds.add(profile.profile_id);
  }
  validateDefault("image", snapshot.defaults.image, snapshot.profiles, context);
  validateDefault("speech", snapshot.defaults.speech, snapshot.profiles, context);
  validateDefault("text", snapshot.defaults.text, snapshot.profiles, context);
  validateDefault("video", snapshot.defaults.video, snapshot.profiles, context);
  validateDefault("vision", snapshot.defaults.vision, snapshot.profiles, context);
  validateDefault("workflow", snapshot.defaults.workflow, snapshot.profiles, context);
});

export interface ProviderConfigSnapshot extends ProviderConfigSnapshotBody {
  readonly snapshot_id: ProviderSnapshotId;
}

export const providerConfigSnapshotSchema = providerConfigSnapshotBodySchema.extend({
  snapshot_id: providerSnapshotIdSchema,
});

const legacySafeProviderProfileSchema = z.object({
  adapter: adapterIdentitySchema,
  credential_ref: credentialRefSchema.optional(),
  display_name: displayNameSchema,
  enabled: z.boolean(),
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  origin: exactHttpsOriginSchema,
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  proxy: safeProviderProxySchema.nullable(),
}).strict().superRefine((profile, context) => {
  if (profile.enabled && profile.credential_ref === undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Enabled provider profiles require a credential reference",
      path: ["credential_ref"],
    });
  }
  for (const [index, model] of profile.models.entries()) {
    if (model.provider_id !== profile.provider_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Model provider ID must match its profile",
        path: ["models", index, "provider_id"],
      });
    }
    if (model.adapter.id !== profile.adapter.id || model.adapter.version !== profile.adapter.version) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Model adapter must match its profile",
        path: ["models", index, "adapter"],
      });
    }
  }
});

const legacyProviderConfigSnapshotBodySchema = z.object({
  defaults: providerCapabilityDefaultsSchema,
  profiles: z.array(legacySafeProviderProfileSchema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
}).strict().superRefine((snapshot, context) => {
  const profileIds = new Set<string>();
  for (const [index, profile] of snapshot.profiles.entries()) {
    if (profileIds.has(profile.profile_id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provider profile IDs must be unique within a snapshot",
        path: ["profiles", index, "profile_id"],
      });
    }
    profileIds.add(profile.profile_id);
  }
});

export function migrateProviderSnapshotBody(value: unknown): ProviderConfigSnapshotBody {
  const canonical = providerConfigSnapshotBodySchema.safeParse(value);
  if (canonical.success) return canonical.data as ProviderConfigSnapshotBody;

  const legacy = legacyProviderConfigSnapshotBodySchema.parse(value);
  return providerConfigSnapshotBodySchema.parse({
    defaults: legacy.defaults,
    profiles: legacy.profiles.map(({ origin, proxy, ...profile }) => ({
      ...profile,
      endpoint: { kind: "https", origin, proxy },
    })),
    revision: legacy.revision,
    schema_version: 2,
  }) as ProviderConfigSnapshotBody;
}
