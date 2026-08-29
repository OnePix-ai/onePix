import { z } from "zod";

import {
  capabilitySelectionSchema,
  resolveLegacyCapabilitySelection,
  type CapabilitySelection,
} from "@onepix/application";

import {
  adapterIdentitySchema,
  strictJsonRecordSchema,
  type AdapterIdentity,
  type StrictJsonRecord,
} from "../generation/common.js";
import {
  credentialRefSchema,
  type CredentialRef,
} from "./credential.js";
import {
  providerCredentialKindSchema,
  type ProviderCredentialKind,
} from "./credential-kind.js";
import {
  providerBasePathSchema,
  providerEndpointSchema,
  providerExecutionLimitsSchema,
  resultOriginsSchema,
  safeProviderProxySchema,
  type ProviderEndpoint,
  type ProviderExecutionLimits,
} from "./endpoint.js";
import { modelDescriptorSchema, type ModelDescriptor } from "./descriptor.js";
import {
  managedToolNameSchema,
  type ManagedToolName,
} from "./managed-tool.js";
import {
  providerProfileIdSchema,
  type ProviderProfileId,
} from "./profile-id.js";
import type { ProviderTemplateId } from "./template.js";

export {
  providerProfileIdSchema,
  type ProviderProfileId,
} from "./profile-id.js";

const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const legacyCapabilitySelectionSchema = z.object({
  model_id: z.string().min(1).max(128),
  provider_id: providerIdSchema,
  workflow_id: z.string().min(1).max(256).optional(),
}).strict();
type LegacyCapabilitySelection = z.infer<typeof legacyCapabilitySelectionSchema>;
const displayNameSchema = z.string().min(1).max(256);
const providerTemplateIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const providerAliasSchema = z.string().transform((value, context) => {
  const alias = value.trim().replace(/[\p{White_Space}]+/gu, " ");
  if ([...alias].length < 1 || [...alias].length > 64 || /[\p{Cc}\p{Cf}]/gu.test(alias)) {
    context.addIssue({ code: "custom", message: "Provider alias is invalid" });
    return z.NEVER;
  }
  return alias;
});

function snapshotProviderConfigValue(
  value: unknown,
  ancestors = new WeakSet<object>(),
): unknown {
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) throw new TypeError("Provider config is cyclic");
  ancestors.add(value);
  try {
    const prototype = Object.getPrototypeOf(value);
    const keys = Reflect.ownKeys(value);
    if (Array.isArray(value)) {
      if (prototype !== Array.prototype) {
        throw new TypeError("Provider config array is invalid");
      }
      const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
      if (
        lengthDescriptor === undefined ||
        !("value" in lengthDescriptor) ||
        !Number.isSafeInteger(lengthDescriptor.value) ||
        lengthDescriptor.value < 0 ||
        lengthDescriptor.enumerable
      ) {
        throw new TypeError("Provider config array is invalid");
      }
      const items = new Array<unknown>(lengthDescriptor.value);
      for (const key of keys) {
        if (key === "length") continue;
        if (
          typeof key === "symbol" ||
          !/^(?:0|[1-9][0-9]*)$/u.test(key) ||
          Number(key) >= lengthDescriptor.value
        ) {
          throw new TypeError("Provider config array is invalid");
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (
          descriptor === undefined ||
          !("value" in descriptor) ||
          !descriptor.enumerable
        ) {
          throw new TypeError("Provider config array is invalid");
        }
        items[Number(key)] = snapshotProviderConfigValue(
          descriptor.value,
          ancestors,
        );
      }
      return items;
    }
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("Provider config record is invalid");
    }
    const record: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of keys) {
      if (typeof key === "symbol") {
        throw new TypeError("Provider config record is invalid");
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !("value" in descriptor) ||
        !descriptor.enumerable
      ) {
        throw new TypeError("Provider config record is invalid");
      }
      record[key] = snapshotProviderConfigValue(descriptor.value, ancestors);
    }
    return record;
  } finally {
    ancestors.delete(value);
  }
}

export const providerProfileConfigSchema: z.ZodType<StrictJsonRecord> = z.unknown()
  .transform((value, context): StrictJsonRecord => {
    try {
      const candidate = snapshotProviderConfigValue(value);
      if (
        candidate === null ||
        typeof candidate !== "object" ||
        Array.isArray(candidate)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Provider profile config is invalid",
        });
        return z.NEVER;
      }
      const ordinary: Record<string, unknown> = Object.create(null) as Record<
        string,
        unknown
      >;
      let basePath: string | undefined;
      for (const [key, candidateValue] of Object.entries(candidate)) {
        if (key === "base_path") {
          const parsed = providerBasePathSchema.safeParse(candidateValue);
          if (!parsed.success) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message: "Provider profile base path is invalid",
              path: [key],
            });
            return z.NEVER;
          }
          basePath = parsed.data;
        } else {
          ordinary[key] = candidateValue;
        }
      }
      const parsed = strictJsonRecordSchema.safeParse(ordinary);
      if (!parsed.success) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Provider profile config is invalid",
        });
        return z.NEVER;
      }
      return {
        ...parsed.data,
        ...(basePath === undefined ? {} : { base_path: basePath }),
      };
    } catch {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provider profile config is invalid",
      });
      return z.NEVER;
    }
  });

function normalizeProviderAlias(value: string): string {
  return providerAliasSchema.parse(value).normalize("NFKC").toLowerCase();
}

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

function isExactLoopbackHttpOrigin(value: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  if (match === null) return false;
  const port = Number(match[1]);
  return Number.isSafeInteger(port) && port <= 65_535;
}

const exactLocalComfyUiOriginSchema = z.string().refine(
  isExactLoopbackHttpOrigin,
  "Expected an exact local ComfyUI origin",
);
const edgeSpeechOrigin = "https://speech.platform.bing.com" as const;

export const providerSnapshotIdSchema = z.string()
  .regex(/^provider_snapshot_[a-f0-9]{64}$/u);
export type ProviderSnapshotId = z.infer<typeof providerSnapshotIdSchema>;

const providerProfileDraftEndpointSchema = z.discriminatedUnion("kind", [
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

const providerProfileDraftCredentialKindSchema = z.enum([
  "none",
  "bearer",
  "kling-access-secret",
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
  readonly credential_kind: z.infer<typeof providerProfileDraftCredentialKindSchema>;
  readonly credential_ref?: CredentialRef;
  readonly display_name: string;
  readonly endpoint: z.infer<typeof providerProfileDraftEndpointSchema>;
  readonly enabled: boolean;
  readonly limits: ProviderExecutionLimits;
  readonly models: readonly ModelDescriptor[];
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
  readonly result_origins: readonly string[];
}

const safeProviderProfileObjectSchema = z.object({
  adapter: adapterIdentitySchema,
  credential_kind: providerProfileDraftCredentialKindSchema,
  credential_ref: credentialRefSchema.optional(),
  display_name: displayNameSchema,
  endpoint: providerProfileDraftEndpointSchema,
  enabled: z.boolean(),
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  result_origins: resultOriginsSchema,
}).strict();

function refineSafeProviderProfile(
  profile: {
    readonly adapter: AdapterIdentity;
    readonly credential_kind: ProviderCredentialKind;
    readonly credential_ref?: CredentialRef | undefined;
    readonly credential_required?: false | undefined;
    readonly enabled: boolean;
    readonly endpoint: ProviderEndpoint;
    readonly models: readonly ModelDescriptor[];
    readonly provider_id: string;
    readonly result_origins: readonly string[];
  },
  context: z.RefinementCtx,
): void {
  if (profile.credential_required === false && profile.credential_kind !== "bearer") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Only Bearer provider profiles may make credentials optional",
      path: ["credential_required"],
    });
  }
  if (profile.endpoint.kind === "https") {
    if (profile.credential_kind === "none") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "HTTPS provider profiles require a credential kind",
        path: ["credential_kind"],
      });
    }
    if (
      profile.enabled &&
      profile.credential_required !== false &&
      profile.credential_ref === undefined
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Enabled provider profiles require a credential reference",
        path: ["credential_ref"],
      });
    }
  } else if (profile.endpoint.kind === "local-http") {
    if (profile.credential_kind === "none" && profile.credential_ref !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Credential-free local profiles reject credential references",
        path: ["credential_ref"],
      });
    }
    if (
      profile.enabled &&
      profile.credential_kind !== "none" &&
      profile.credential_required !== false &&
      profile.credential_ref === undefined
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Enabled credential-bearing local profiles require a credential reference",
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

export interface SafeProviderProfileV4 extends Omit<
  SafeProviderProfile,
  "credential_kind" | "credential_ref" | "endpoint"
> {
  readonly alias: string;
  readonly config: StrictJsonRecord;
  readonly credential_kind: ProviderCredentialKind;
  readonly credential_ref?: CredentialRef | undefined;
  readonly credential_required?: false | undefined;
  readonly endpoint: ProviderEndpoint;
  readonly template_id: ProviderTemplateId;
  readonly template_version: number;
}

const safeProviderProfileV4ObjectSchema = safeProviderProfileObjectSchema.omit({
  credential_kind: true,
  endpoint: true,
}).extend({
  alias: providerAliasSchema,
  config: providerProfileConfigSchema,
  credential_kind: providerCredentialKindSchema,
  credential_required: z.literal(false).optional(),
  endpoint: providerEndpointSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().safe().positive(),
}).strict();

export const safeProviderProfileV4Schema = safeProviderProfileV4ObjectSchema
  .superRefine(refineSafeProviderProfile);
export const safeProviderProfileV5Schema = safeProviderProfileV4Schema;
export type SafeProviderProfileV5 = SafeProviderProfileV4;

export const providerProfileDraftSchema = safeProviderProfileObjectSchema
  .omit({ profile_id: true })
  .extend({ profile_id: providerProfileIdSchema.optional() })
  .superRefine(refineSafeProviderProfile);
export interface ProviderProfileDraft extends Omit<SafeProviderProfile, "profile_id"> {
  readonly profile_id?: ProviderProfileId;
}

const legacyProviderCapabilityDefaultsSchema = z.object({
  image: legacyCapabilitySelectionSchema.optional(),
  speech: legacyCapabilitySelectionSchema.optional(),
  text: legacyCapabilitySelectionSchema.optional(),
  transcription: legacyCapabilitySelectionSchema.optional(),
  video: legacyCapabilitySelectionSchema.optional(),
  vision: legacyCapabilitySelectionSchema.optional(),
  workflow: legacyCapabilitySelectionSchema.optional(),
}).strict();

export interface ProviderCapabilityDefaults {
  readonly image?: LegacyCapabilitySelection;
  readonly speech?: LegacyCapabilitySelection;
  readonly text?: LegacyCapabilitySelection;
  readonly transcription?: LegacyCapabilitySelection;
  readonly video?: LegacyCapabilitySelection;
  readonly vision?: LegacyCapabilitySelection;
  readonly workflow?: LegacyCapabilitySelection;
}

export const providerCapabilityDefaultsSchema = legacyProviderCapabilityDefaultsSchema;

export interface ExactProviderCapabilityDefaults {
  readonly image?: CapabilitySelection | undefined;
  readonly "realtime-speech"?: CapabilitySelection | undefined;
  readonly speech?: CapabilitySelection | undefined;
  readonly text?: CapabilitySelection | undefined;
  readonly transcription?: CapabilitySelection | undefined;
  readonly video?: CapabilitySelection | undefined;
  readonly vision?: CapabilitySelection | undefined;
  readonly workflow?: CapabilitySelection | undefined;
}

export interface ProviderAgentDefaults {
  readonly managed_tools?: ProviderManagedTools | undefined;
  readonly planning?: CapabilitySelection | undefined;
}

export interface ProviderManagedTools {
  readonly max_calls: number;
  readonly tools: readonly ManagedToolName[];
}

export const providerManagedToolsSchema: z.ZodType<ProviderManagedTools> = z
  .object({
    max_calls: z.number().int().min(1).max(8),
    tools: z.array(managedToolNameSchema).min(1).max(5),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.tools).size !== value.tools.length) {
      context.addIssue({
        code: "custom",
        message: "Managed tools must be unique",
        path: ["tools"],
      });
    }
    if (
      value.tools.includes("web_extractor") &&
      !value.tools.includes("web_search")
    ) {
      context.addIssue({
        code: "custom",
        message: "Web extractor requires web search",
        path: ["tools"],
      });
    }
  });

const providerAgentDefaultsSchema = z.object({
  managed_tools: providerManagedToolsSchema.optional(),
  planning: capabilitySelectionSchema.optional(),
}).strict();

const legacyProviderAgentDefaultsSchema = z.object({
  planning: capabilitySelectionSchema.optional(),
}).strict();

const exactProviderCapabilityDefaultsSchema = z.object({
  image: capabilitySelectionSchema.optional(),
  "realtime-speech": capabilitySelectionSchema.optional(),
  speech: capabilitySelectionSchema.optional(),
  text: capabilitySelectionSchema.optional(),
  transcription: capabilitySelectionSchema.optional(),
  video: capabilitySelectionSchema.optional(),
  vision: capabilitySelectionSchema.optional(),
  workflow: capabilitySelectionSchema.optional(),
}).strict();

export interface ProviderConfigSnapshotBody {
  readonly agent_defaults: ProviderAgentDefaults;
  readonly defaults: ExactProviderCapabilityDefaults;
  readonly profiles: readonly SafeProviderProfileV5[];
  readonly revision: number;
  readonly schema_version: 6;
}

function validateDefault(
  capability: keyof ExactProviderCapabilityDefaults,
  selection: CapabilitySelection | undefined,
  profiles: readonly {
    readonly enabled: boolean;
    readonly models: readonly ModelDescriptor[];
    readonly profile_id: string;
    readonly provider_id: string;
  }[],
  context: z.RefinementCtx,
  path: readonly (string | number)[] = ["defaults", capability],
): void {
  if (selection === undefined) return;
  const matchingModels = profiles.flatMap((profile) =>
    profile.profile_id === selection.profile_id &&
      profile.provider_id === selection.provider_id &&
      profile.enabled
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
      path: [...path],
    });
  }
}

function refineProviderSnapshot(
  snapshot: {
    readonly defaults: {
      readonly [Key in keyof ExactProviderCapabilityDefaults]?:
        ExactProviderCapabilityDefaults[Key] | undefined;
    };
    readonly profiles: readonly {
      readonly enabled: boolean;
      readonly alias: string;
      readonly models: readonly ModelDescriptor[];
      readonly profile_id: string;
      readonly provider_id: string;
    }[];
    readonly agent_defaults?: ProviderAgentDefaults | undefined;
  },
  context: z.RefinementCtx,
): void {
  const profileIds = new Set<string>();
  const aliasesByProvider = new Map<string, Set<string>>();
  for (const [index, profile] of snapshot.profiles.entries()) {
    if (profileIds.has(profile.profile_id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provider profile IDs must be unique within a snapshot",
        path: ["profiles", index, "profile_id"],
      });
    }
    profileIds.add(profile.profile_id);
    const normalizedAlias = normalizeProviderAlias(profile.alias);
    const aliases = aliasesByProvider.get(profile.provider_id) ?? new Set<string>();
    if (aliases.has(normalizedAlias)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provider aliases must be unique within a provider",
        path: ["profiles", index, "alias"],
      });
    }
    aliases.add(normalizedAlias);
    aliasesByProvider.set(profile.provider_id, aliases);
  }
  validateDefault("image", snapshot.defaults.image, snapshot.profiles, context);
  validateDefault(
    "realtime-speech",
    snapshot.defaults["realtime-speech"],
    snapshot.profiles,
    context,
  );
  validateDefault("speech", snapshot.defaults.speech, snapshot.profiles, context);
  validateDefault("text", snapshot.defaults.text, snapshot.profiles, context);
  validateDefault(
    "transcription",
    snapshot.defaults.transcription,
    snapshot.profiles,
    context,
  );
  validateDefault("video", snapshot.defaults.video, snapshot.profiles, context);
  validateDefault("vision", snapshot.defaults.vision, snapshot.profiles, context);
  validateDefault("workflow", snapshot.defaults.workflow, snapshot.profiles, context);
  validateDefault(
    "text",
    snapshot.agent_defaults?.planning,
    snapshot.profiles,
    context,
    ["agent_defaults", "planning"],
  );
  const managedTools = snapshot.agent_defaults?.managed_tools;
  if (managedTools !== undefined) {
    const planning = snapshot.agent_defaults?.planning;
    if (planning === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Managed tools require an Agent planning selection",
        path: ["agent_defaults", "managed_tools"],
      });
      return;
    }
    const models = snapshot.profiles.flatMap((profile) =>
      profile.enabled &&
        profile.profile_id === planning.profile_id &&
        profile.provider_id === planning.provider_id
        ? profile.models.filter((model) =>
          model.model_id === planning.model_id &&
          model.verified &&
          model.capabilities.includes("text")
        )
        : []
    );
    const model = models.length === 1 ? models[0] : undefined;
    if (
      model === undefined ||
      managedTools.tools.some((tool) => !model.managed_tools?.includes(tool))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Managed tools must be supported by the exact Agent planning model",
        path: ["agent_defaults", "managed_tools", "tools"],
      });
    }
  }
}

const legacyV4ProviderConfigSnapshotBodySchema = z.object({
  defaults: exactProviderCapabilityDefaultsSchema,
  profiles: z.array(safeProviderProfileV4Schema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(4),
}).strict().superRefine(refineProviderSnapshot);

export const providerConfigSnapshotBodySchema = z.object({
  agent_defaults: providerAgentDefaultsSchema,
  defaults: exactProviderCapabilityDefaultsSchema,
  profiles: z.array(safeProviderProfileV5Schema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(6),
}).strict().superRefine(refineProviderSnapshot);

const legacyV5ProviderConfigSnapshotBodySchema = z.object({
  agent_defaults: legacyProviderAgentDefaultsSchema,
  defaults: exactProviderCapabilityDefaultsSchema,
  profiles: z.array(safeProviderProfileV5Schema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(5),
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
  defaults: legacyProviderCapabilityDefaultsSchema,
  profiles: z.array(legacyV2SafeProviderProfileSchema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(2),
}).strict().superRefine(refineLegacySnapshotProfileIds);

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
  defaults: legacyProviderCapabilityDefaultsSchema,
  profiles: z.array(legacyV1SafeProviderProfileSchema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
}).strict().superRefine(refineLegacySnapshotProfileIds);

const legacyV3SafeProviderProfileObjectSchema = z.object({
  adapter: adapterIdentitySchema,
  credential_kind: providerProfileDraftCredentialKindSchema,
  credential_ref: credentialRefSchema.optional(),
  display_name: displayNameSchema,
  endpoint: providerProfileDraftEndpointSchema,
  enabled: z.boolean(),
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  result_origins: resultOriginsSchema,
}).strict();

const legacyV3SafeProviderProfileSchema = legacyV3SafeProviderProfileObjectSchema
  .superRefine(refineSafeProviderProfile);

export type ProviderProfileV3 = z.infer<typeof legacyV3SafeProviderProfileSchema>;

const legacyV3ProviderConfigSnapshotBodySchema = z.object({
  defaults: legacyProviderCapabilityDefaultsSchema,
  profiles: z.array(legacyV3SafeProviderProfileSchema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(3),
}).strict().superRefine(refineLegacySnapshotProfileIds);

type LegacyProviderCapabilityDefaults = z.infer<
  typeof legacyProviderCapabilityDefaultsSchema
>;
type LegacyProviderConfigSnapshotBodyV3 = z.infer<
  typeof legacyV3ProviderConfigSnapshotBodySchema
>;
type LegacyProviderConfigSnapshotBodyV4 = z.infer<
  typeof legacyV4ProviderConfigSnapshotBodySchema
>;
type LegacyProviderConfigSnapshotBodyV5 = z.infer<
  typeof legacyV5ProviderConfigSnapshotBodySchema
>;

export interface ProviderSnapshotMigrationCatalog {
  resolve(
    profile: ProviderProfileV3,
    context: Readonly<{ source_version: 1 | 2 | 3 }>,
  ): Readonly<{
    display_name: string;
    profile: ProviderProfileV3;
    template_id: ProviderTemplateId;
    template_version: number;
  }>;
}

const migrationResolutionSchema = z.object({
  display_name: displayNameSchema,
  profile: legacyV3SafeProviderProfileSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().safe().positive(),
}).strict();

type ProviderMigrationResolution = z.infer<typeof migrationResolutionSchema>;

function refineLegacySnapshotProfileIds(
  snapshot: { readonly profiles: readonly { readonly profile_id: string }[] },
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
}

export function migrateProviderSnapshotBody(
  value: unknown,
  catalog?: ProviderSnapshotMigrationCatalog,
): ProviderConfigSnapshotBody {
  const canonical = providerConfigSnapshotBodySchema.safeParse(value);
  if (canonical.success) return canonical.data as ProviderConfigSnapshotBody;

  const version = readLegacySnapshotVersion(value);
  if (version === undefined) {
    return providerConfigSnapshotBodySchema.parse(value) as ProviderConfigSnapshotBody;
  }
  if (version === 5) {
    return migrateV5ProviderSnapshotBody(
      legacyV5ProviderConfigSnapshotBodySchema.parse(value),
    );
  }
  if (version === 4) {
    return migrateV5ProviderSnapshotBody(
      migrateV4ProviderSnapshotBody(
        legacyV4ProviderConfigSnapshotBodySchema.parse(value),
      ),
    );
  }
  if (catalog === undefined) throw new Error("MIGRATION_CATALOG_REQUIRED");

  const legacyV3 = version === 3
    ? legacyV3ProviderConfigSnapshotBodySchema.parse(value)
    : version === 2
    ? migrateV2ProviderSnapshotBody(legacyV2ProviderConfigSnapshotBodySchema.parse(value))
    : migrateV2ProviderSnapshotBody(migrateV1ProviderSnapshotBody(value));
  return migrateV5ProviderSnapshotBody(
    migrateV4ProviderSnapshotBody(
      migrateV3ProviderSnapshotBody(legacyV3, catalog, version),
    ),
  );
}

function readLegacySnapshotVersion(value: unknown): 1 | 2 | 3 | 4 | 5 | undefined {
  if (value === null || typeof value !== "object" || !("schema_version" in value)) {
    return undefined;
  }
  const version = value.schema_version;
  return version === 1 || version === 2 || version === 3 || version === 4 || version === 5
    ? version
    : undefined;
}

function migrateV1ProviderSnapshotBody(
  value: unknown,
): z.infer<typeof legacyV2ProviderConfigSnapshotBodySchema> {
  const v1 = legacyV1ProviderConfigSnapshotBodySchema.parse(value);
  return legacyV2ProviderConfigSnapshotBodySchema.parse({
    defaults: v1.defaults,
    profiles: v1.profiles.map(({ origin, proxy, ...profile }) => ({
      ...profile,
      endpoint: { kind: "https", origin, proxy },
    })),
    revision: v1.revision,
    schema_version: 2,
  });
}

function migrateV2ProviderSnapshotBody(
  legacy: z.infer<typeof legacyV2ProviderConfigSnapshotBodySchema>,
): LegacyProviderConfigSnapshotBodyV3 {
  return legacyV3ProviderConfigSnapshotBodySchema.parse({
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
  });
}

function migrateV3ProviderSnapshotBody(
  legacy: LegacyProviderConfigSnapshotBodyV3,
  catalog: ProviderSnapshotMigrationCatalog,
  sourceVersion: 1 | 2 | 3,
): LegacyProviderConfigSnapshotBodyV4 {
  const resolutions = new Map(legacy.profiles.map((profile) => {
    const resolution = migrationResolutionSchema.parse(catalog.resolve(
      profile,
      { source_version: sourceVersion },
    ));
    assertPreservedMigrationState(profile, resolution.profile);
    return [profile.profile_id, resolution] as const;
  }));
  const normalizedProfiles = legacy.profiles.map((profile) => {
    const resolution = resolutions.get(profile.profile_id);
    if (resolution === undefined) throw new Error("PROVIDER_PROFILE_MIGRATION_FAILED");
    return resolution.profile;
  });
  const aliases = allocateMigratedAliases(normalizedProfiles, resolutions);
  const profiles = z.array(safeProviderProfileV4Schema).parse(normalizedProfiles.map((profile) => {
    const identity = resolutions.get(profile.profile_id);
    const alias = aliases.get(profile.profile_id);
    if (identity === undefined || alias === undefined) {
      throw new Error("PROVIDER_PROFILE_MIGRATION_FAILED");
    }
    return {
      ...profile,
      alias,
      config: {},
      display_name: identity.display_name,
      template_id: identity.template_id,
      template_version: identity.template_version,
    };
  })) as SafeProviderProfileV4[];
  return legacyV4ProviderConfigSnapshotBodySchema.parse({
    defaults: migrateLegacyDefaults(legacy.defaults, profiles),
    profiles,
    revision: legacy.revision,
    schema_version: 4,
  }) as LegacyProviderConfigSnapshotBodyV4;
}

function migrateV4ProviderSnapshotBody(
  legacy: LegacyProviderConfigSnapshotBodyV4,
): LegacyProviderConfigSnapshotBodyV5 {
  return legacyV5ProviderConfigSnapshotBodySchema.parse({
    agent_defaults: legacy.defaults.text === undefined
      ? {}
      : { planning: legacy.defaults.text },
    defaults: legacy.defaults,
    profiles: legacy.profiles,
    revision: legacy.revision,
    schema_version: 5,
  }) as LegacyProviderConfigSnapshotBodyV5;
}

function migrateV5ProviderSnapshotBody(
  legacy: LegacyProviderConfigSnapshotBodyV5,
): ProviderConfigSnapshotBody {
  return providerConfigSnapshotBodySchema.parse({
    ...legacy,
    schema_version: 6,
  }) as ProviderConfigSnapshotBody;
}

function allocateMigratedAliases(
  profiles: readonly ProviderProfileV3[],
  identities: ReadonlyMap<ProviderProfileId, ProviderMigrationResolution>,
): ReadonlyMap<ProviderProfileId, string> {
  const aliases = new Map<ProviderProfileId, string>();
  const usedByProvider = new Map<string, Set<string>>();
  const orderedProfiles = [...profiles].sort((left, right) =>
    left.profile_id < right.profile_id ? -1 : left.profile_id > right.profile_id ? 1 : 0
  );
  for (const profile of orderedProfiles) {
    const identity = identities.get(profile.profile_id);
    if (identity === undefined) throw new Error("PROVIDER_PROFILE_MIGRATION_FAILED");
    const used = usedByProvider.get(profile.provider_id) ?? new Set<string>();
    const candidate = providerAliasSchema.safeParse(profile.display_name);
    let alias = candidate.success ? candidate.data : undefined;
    if (alias === undefined || used.has(normalizeProviderAlias(alias))) {
      alias = allocateOrdinalAlias(identity.display_name, used);
    }
    used.add(normalizeProviderAlias(alias));
    usedByProvider.set(profile.provider_id, used);
    aliases.set(profile.profile_id, alias);
  }
  return aliases;
}

function assertPreservedMigrationState(
  source: ProviderProfileV3,
  normalized: ProviderProfileV3,
): void {
  if (
    normalized.profile_id !== source.profile_id ||
    normalized.provider_id !== source.provider_id ||
    normalized.display_name !== source.display_name ||
    normalized.enabled !== source.enabled ||
    normalized.credential_ref !== source.credential_ref
  ) {
    throw new Error("PROVIDER_PROFILE_MIGRATION_FAILED");
  }
}

function allocateOrdinalAlias(displayName: string, used: ReadonlySet<string>): string {
  for (let ordinal = 1; ordinal <= Number.MAX_SAFE_INTEGER; ordinal += 1) {
    const candidate = providerAliasSchema.parse(`${displayName} ${ordinal}`);
    if (!used.has(normalizeProviderAlias(candidate))) return candidate;
  }
  throw new Error("PROVIDER_ALIAS_EXHAUSTED");
}

function migrateLegacyDefaults(
  defaults: LegacyProviderCapabilityDefaults,
  profiles: readonly SafeProviderProfileV4[],
): ExactProviderCapabilityDefaults {
  const migrated: Record<string, CapabilitySelection> = {};
  for (const capability of [
    "image",
    "speech",
    "text",
    "transcription",
    "video",
    "vision",
    "workflow",
  ] as const) {
    const selection = defaults[capability];
    if (selection !== undefined) {
      migrated[capability] = resolveLegacyCapabilitySelection(
        selection,
        { profiles },
        capability,
      );
    }
  }
  return migrated;
}
