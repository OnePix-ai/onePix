import { z } from "zod";

import { capabilitySelectionSchema, type CapabilitySelection } from "@onepix/application";

import { adapterIdentitySchema, type AdapterIdentity } from "../generation/common.js";
import {
  credentialRefSchema,
  providerCredentialKindSchema,
  type CredentialRef,
  type ProviderCredentialKind,
} from "./credential.js";
import { modelDescriptorSchema, type ModelDescriptor } from "./descriptor.js";
import {
  providerProfileIdSchema,
  type ProviderProfileId,
} from "./profile-id.js";

export {
  providerProfileIdSchema,
  type ProviderProfileId,
} from "./profile-id.js";

const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const displayNameSchema = z.string().min(1).max(256);
const durationSchema = z.number().int().safe().positive();

function isExactHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.hostname.includes("*") &&
      value === url.origin;
  } catch {
    return false;
  }
}

function isLegacyHttpsOrigin(value: string): boolean {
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

const legacyHttpsOriginSchema = z.string().refine(
  isLegacyHttpsOrigin,
  "Expected a legacy HTTPS origin",
);

const legacySafeProviderProxySchema = z.object({
  origin: legacyHttpsOriginSchema,
}).strict();

const resultOriginsSchema = z.array(exactHttpsOriginSchema).max(8)
  .refine(
    (items) => items.every(
      (item, index) => index === 0 || items[index - 1]! < item,
    ),
    "Result origins must be unique and sorted",
  );

function isExactLocalComfyUiOrigin(value: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  if (match === null) return false;
  const port = Number(match[1]);
  return Number.isSafeInteger(port) && port <= 65_535;
}

const exactLocalComfyUiOriginSchema = z.string().refine(
  isExactLocalComfyUiOrigin,
  "Expected an exact local ComfyUI origin",
);
const edgeSpeechOrigin = "https://speech.platform.bing.com" as const;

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
    }
  | {
      readonly kind: "edge-speech";
      readonly origin: typeof edgeSpeechOrigin;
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
  z.object({
    kind: z.literal("edge-speech"),
    origin: z.literal(edgeSpeechOrigin),
    proxy: z.null(),
  }).strict(),
]);

const legacyProviderEndpointSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("https"),
    origin: legacyHttpsOriginSchema,
    proxy: legacySafeProviderProxySchema.nullable(),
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
  readonly credential_kind: ProviderCredentialKind;
  readonly credential_ref?: CredentialRef;
  readonly display_name: string;
  readonly endpoint: ProviderEndpoint;
  readonly enabled: boolean;
  readonly limits: ProviderExecutionLimits;
  readonly models: readonly ModelDescriptor[];
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
  readonly result_origins: readonly string[];
}

const safeProviderProfileObjectSchema = z.object({
  adapter: adapterIdentitySchema,
  credential_kind: providerCredentialKindSchema,
  credential_ref: credentialRefSchema.optional(),
  display_name: displayNameSchema,
  endpoint: providerEndpointSchema,
  enabled: z.boolean(),
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  result_origins: resultOriginsSchema,
}).strict();

function refineSafeProviderProfile(
  profile: Omit<z.infer<typeof safeProviderProfileObjectSchema>, "profile_id">,
  context: z.RefinementCtx,
): void {
  if (profile.endpoint.kind === "https") {
    if (profile.credential_kind === "none") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "HTTPS provider profiles require a credential kind",
        path: ["credential_kind"],
      });
    }
    if (profile.enabled && profile.credential_ref === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Enabled provider profiles require a credential reference",
        path: ["credential_ref"],
      });
    }
  } else if (profile.endpoint.kind === "comfyui-local") {
    if (profile.credential_kind !== "none") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Local provider profiles must not declare credentials",
        path: ["credential_kind"],
      });
    }
    if (profile.credential_ref !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Local provider profiles reject credential references",
        path: ["credential_ref"],
      });
    }
    if (profile.result_origins.length !== 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Local provider profiles reject result origins",
        path: ["result_origins"],
      });
    }
  } else {
    if (profile.credential_kind !== "none") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Edge Speech profiles must not declare credentials",
        path: ["credential_kind"],
      });
    }
    if (profile.credential_ref !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Edge Speech profiles reject credential references",
        path: ["credential_ref"],
      });
    }
    if (profile.result_origins.length !== 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Edge Speech profiles reject result origins",
        path: ["result_origins"],
      });
    }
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
  readonly schema_version: 3;
}

function validateDefault(
  capability: keyof ProviderCapabilityDefaults,
  selection: CapabilitySelection | undefined,
  profiles: readonly {
    readonly enabled: boolean;
    readonly models: readonly ModelDescriptor[];
    readonly provider_id: string;
  }[],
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

function refineProviderSnapshot(
  snapshot: {
    readonly defaults: {
      readonly [Key in keyof ProviderCapabilityDefaults]?:
        ProviderCapabilityDefaults[Key] | undefined;
    };
    readonly profiles: readonly {
      readonly enabled: boolean;
      readonly models: readonly ModelDescriptor[];
      readonly profile_id: string;
      readonly provider_id: string;
    }[];
  },
  context: z.RefinementCtx,
): void {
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
}

export const providerConfigSnapshotBodySchema = z.object({
  defaults: providerCapabilityDefaultsSchema,
  profiles: z.array(safeProviderProfileSchema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(3),
}).strict().superRefine(refineProviderSnapshot);

export interface ProviderConfigSnapshot extends ProviderConfigSnapshotBody {
  readonly snapshot_id: ProviderSnapshotId;
}

export const providerConfigSnapshotSchema = providerConfigSnapshotBodySchema.extend({
  snapshot_id: providerSnapshotIdSchema,
});

function refineLegacyProviderProfile(
  profile: {
    readonly adapter: AdapterIdentity;
    readonly credential_ref?: CredentialRef | undefined;
    readonly enabled: boolean;
    readonly models: readonly ModelDescriptor[];
    readonly provider_id: string;
  },
  context: z.RefinementCtx,
): void {
  if (profile.enabled && profile.credential_ref === undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Enabled provider profiles require a credential reference",
      path: ["credential_ref"],
    });
  }
  refineLegacyModelIdentity(profile, context);
}

function refineLegacyV2ProviderProfile(
  profile: z.infer<typeof legacyV2SafeProviderProfileObjectSchema>,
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
  refineLegacyModelIdentity(profile, context);
}

function refineLegacyModelIdentity(
  profile: {
    readonly adapter: AdapterIdentity;
    readonly models: readonly ModelDescriptor[];
    readonly provider_id: string;
  },
  context: z.RefinementCtx,
): void {
  for (const [index, model] of profile.models.entries()) {
    if (model.provider_id !== profile.provider_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Model provider ID must match its profile",
        path: ["models", index, "provider_id"],
      });
    }
    if (
      model.adapter.id !== profile.adapter.id ||
      model.adapter.version !== profile.adapter.version
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Model adapter must match its profile",
        path: ["models", index, "adapter"],
      });
    }
  }
}

const legacyV2SafeProviderProfileObjectSchema = z.object({
  adapter: adapterIdentitySchema,
  credential_ref: credentialRefSchema.optional(),
  display_name: displayNameSchema,
  endpoint: legacyProviderEndpointSchema,
  enabled: z.boolean(),
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
}).strict();

const legacyV2SafeProviderProfileSchema = legacyV2SafeProviderProfileObjectSchema
  .superRefine(refineLegacyV2ProviderProfile);

const legacyV2ProviderConfigSnapshotBodySchema = z.object({
  defaults: providerCapabilityDefaultsSchema,
  profiles: z.array(legacyV2SafeProviderProfileSchema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(2),
}).strict().superRefine(refineProviderSnapshot);

const legacyV1SafeProviderProfileSchema = z.object({
  adapter: adapterIdentitySchema,
  credential_ref: credentialRefSchema.optional(),
  display_name: displayNameSchema,
  enabled: z.boolean(),
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  origin: legacyHttpsOriginSchema,
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  proxy: legacySafeProviderProxySchema.nullable(),
}).strict().superRefine(refineLegacyProviderProfile);

const legacyV1ProviderConfigSnapshotBodySchema = z.object({
  defaults: providerCapabilityDefaultsSchema,
  profiles: z.array(legacyV1SafeProviderProfileSchema),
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

  const v2 = legacyV2ProviderConfigSnapshotBodySchema.safeParse(value);
  if (v2.success) return migrateV2ProviderSnapshotBody(v2.data);

  const v1 = legacyV1ProviderConfigSnapshotBodySchema.parse(value);
  const migratedV2 = legacyV2ProviderConfigSnapshotBodySchema.parse({
    defaults: v1.defaults,
    profiles: v1.profiles.map(({ origin, proxy, ...profile }) => ({
      ...profile,
      endpoint: { kind: "https", origin, proxy },
    })),
    revision: v1.revision,
    schema_version: 2,
  });
  return migrateV2ProviderSnapshotBody(migratedV2);
}

function migrateV2ProviderSnapshotBody(
  legacy: z.infer<typeof legacyV2ProviderConfigSnapshotBodySchema>,
): ProviderConfigSnapshotBody {
  return providerConfigSnapshotBodySchema.parse({
    defaults: legacy.defaults,
    profiles: legacy.profiles.map((profile) => {
      if (profile.endpoint.kind === "https") {
        const origin = new URL(profile.endpoint.origin).origin;
        return {
          ...profile,
          credential_kind: "bearer",
          endpoint: {
            ...profile.endpoint,
            origin,
            proxy: profile.endpoint.proxy === null
              ? null
              : { origin: new URL(profile.endpoint.proxy.origin).origin },
          },
          result_origins: [origin],
        };
      }
      const { credential_ref: _credentialRef, ...credentialFreeProfile } = profile;
      return {
        ...credentialFreeProfile,
        credential_kind: "none",
        result_origins: [],
      };
    }),
    revision: legacy.revision,
    schema_version: 3,
  }) as ProviderConfigSnapshotBody;
}
