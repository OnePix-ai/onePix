import { textReasoningModeSchema, type TextReasoningMode } from "../generation/reasoning.js";
import { z } from "zod";

import {
  capabilitySelectionSchema,
  type CapabilitySelection,
} from "@onepix/domain";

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
import { isModelCapabilityCandidate, isRetiredArkEmbeddingDescriptor, modelDescriptorSchema, type ModelDescriptor } from "./descriptor.js";
import {
  managedToolNameSchema,
  type ManagedToolName,
} from "./managed-tool.js";
import {
  providerProfileIdSchema,
  type ProviderProfileId,
} from "./profile-id.js";
import type { ProviderTemplateId } from "./template.js";
import { providerSnapshotIdSchema, type ProviderSnapshotId } from "./snapshot-id.js";

export { providerSnapshotIdSchema, type ProviderSnapshotId } from "./snapshot-id.js";

export {
  providerProfileIdSchema,
  type ProviderProfileId,
} from "./profile-id.js";

const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);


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


const exactHttpsOriginSchema = z.string().refine(
  isExactHttpsOrigin,
  "Expected an exact HTTPS origin",
);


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
    readonly model_catalog_credential_ref?: CredentialRef | undefined;
    readonly credential_required?: false | undefined;
    readonly enabled: boolean;
    readonly endpoint: ProviderEndpoint;
    readonly models: readonly ModelDescriptor[];
    readonly provider_id: string;
    readonly result_origins: readonly string[];
  },
  context: z.RefinementCtx,
): void {
  if (profile.model_catalog_credential_ref !== undefined && profile.provider_id !== "volcengine-agent-plan") {
    context.addIssue({ code: "custom", path: ["model_catalog_credential_ref"], message: "Catalog credentials require the dedicated Agent Plan provider" });
  }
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
  readonly model_catalog_credential_ref?: CredentialRef | undefined;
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
  model_catalog_credential_ref: credentialRefSchema.optional(),
  endpoint: providerEndpointSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().safe().positive(),
}).strict();

export const safeProviderProfileV4Schema = safeProviderProfileV4ObjectSchema
  .superRefine(refineSafeProviderProfile);
export const safeProviderProfileV5Schema = safeProviderProfileV4Schema;
export type SafeProviderProfileV5 = SafeProviderProfileV4;

export const providerProfileDraftSchema = safeProviderProfileV4ObjectSchema
  .omit({ profile_id: true })
  .extend({ profile_id: providerProfileIdSchema.optional() })
  .superRefine(refineSafeProviderProfile);
export interface ProviderProfileDraft extends Omit<SafeProviderProfileV4, "profile_id"> {
  readonly profile_id?: ProviderProfileId;
}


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
  readonly reasoning_mode?: TextReasoningMode | undefined;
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
  reasoning_mode: textReasoningModeSchema.optional(),
  managed_tools: providerManagedToolsSchema.optional(),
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
        isModelCapabilityCandidate(model, capability)
      )
      : []
  );
  if (matchingModels.length !== 1) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Default ${capability} selection must resolve to exactly one enabled model candidate`,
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
          isModelCapabilityCandidate(model, "text")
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


const providerConfigSnapshotBodyObjectSchema = z.object({
  agent_defaults: providerAgentDefaultsSchema,
  defaults: exactProviderCapabilityDefaultsSchema,
  profiles: z.array(safeProviderProfileV5Schema),
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(6),
}).strict();

export const providerConfigSnapshotBodySchema = providerConfigSnapshotBodyObjectSchema
  .superRefine(refineProviderSnapshot)
  .superRefine((body, context) => {
    if (body.profiles.some(profile => profile.models.some(isRetiredArkEmbeddingDescriptor))) {
      context.addIssue({ code: "custom", path: ["profiles"], message: "Retired descriptors are readable only in frozen provider snapshots" });
    }
  });


export interface ProviderConfigSnapshot extends ProviderConfigSnapshotBody {
  readonly snapshot_id: ProviderSnapshotId;
}

export const providerConfigSnapshotSchema = providerConfigSnapshotBodyObjectSchema.extend({
  // Frozen snapshots retain their original hash and authorization identity; current settings do not expose this default.
  defaults: exactProviderCapabilityDefaultsSchema.extend({ embedding: capabilitySelectionSchema.optional() }),
  snapshot_id: providerSnapshotIdSchema,
}).superRefine(refineProviderSnapshot).superRefine((snapshot, context) => {
  const selected = snapshot.defaults.embedding;
  if (selected === undefined) return;
  const matches = snapshot.profiles.flatMap(profile => profile.enabled &&
    profile.provider_id === selected.provider_id && profile.profile_id === selected.profile_id
    ? profile.models.filter(model => model.model_id === selected.model_id && isRetiredArkEmbeddingDescriptor(model)) : []);
  if (selected.workflow_id !== undefined || matches.length !== 1) {
    context.addIssue({ code: "custom", path: ["defaults", "embedding"], message: "Frozen embedding defaults must target the exact retired descriptor" });
  }
});
