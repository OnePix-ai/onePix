import {directVideoConfigurationSchema, type DirectVideoConfiguration} from "@onepix/model-ports/direct-video-configuration";
import type { VideoGenerationInput } from "@onepix/model-ports";
import { modelCapabilityStateSchema, type ModelCapabilityState } from "@onepix/model-ports/provider-capability-evidence";
import { speechConfigurationSchema, type SpeechConfiguration } from "@onepix/model-ports/speech-configuration";
import { modelContextWindowTokensSchema, modelReasoningCapabilityV1Schema, type ModelReasoningCapabilityV1, textReasoningModeSchema, planningVerificationConfigurationsSchema, type PlanningVerificationConfigurations } from "@onepix/model-ports/text-reasoning";
import {portableJsonSchemaFromZod} from "./portable-json-schema.js";
import {imageGenerationConstraintsSchema,type ImageGenerationConstraints} from "@onepix/model-ports/image-configuration";
import {creationAnalysisScopeSchema,productionCapabilitySchema,type ProductionCapabilityV1} from "@onepix/domain";
import {taskAgentFileReferenceSchema} from "@onepix/domain";
import {creationFileContextsSchema} from "./creation-file-context.js";
import { planningSkillSelectionSchema } from "./creation-resource-selection.js";
import {creationResourceContextIssuesSchema} from "./creation-port.js";
import {
  creationResourceSourceProofSchema, resourceCatalogCursorSchema, resourceRevisionRefSchema, resourceIdSchema, sha256Schema as resourceDigestSchema, knowledgeSourceMetadataSchema,
  resourceScopeSchema, taskSessionIdSchema, planningWorkspaceSelectionSchema,
  taskSourceSelectionsSchema,
  resourceCatalogPageSchema, creationResourceSourcePageSchema,
  contractVersionSchema,
  isoDateTimeSchema,
  pipelineStageSchema,
  providerProfileIdSchema,
} from "@onepix/domain";
import { z } from "zod";

import { budgetPolicySchema } from "./budget.js";
import {
  constraintsSchema,
  creativePlanSchema,
  targetArtifactSchema,
} from "./creative-plan.js";
import {
  addPreflightIssues,
  agentApprovalIdentifierSchema,
  agentDottedIdentifierSchema,
  agentPipelineReferenceSchema,
  agentSkillReferenceSchema,
  agentTaskIdSchema,
  agentToolReferenceSchema,
  preflightSafeJsonValue,
  secretSafeStringSchema,
  type JsonObject,
  type JsonPreflightOptions,
} from "./safety.js";
import {
  agentPublicDiagnosticV1Schema,
  agentPublicErrorCodeSchema,
} from "./planning-failure.js";

export const MAX_AGENT_GOAL_BYTES = 256 * 1_024;
export const MAX_AGENT_CONTEXT_BYTES = 512 * 1_024;
export const MAX_AGENT_EXECUTION_REQUEST_BYTES = 256 * 1_024;
export const MAX_AGENT_BUNDLE_BYTES = 1024 * 1_024;
export const MAX_AGENT_CONTEXT_SCOPES = 32;
export const MAX_AGENT_CAPABILITIES = 64;
export const MAX_AGENT_ARTIFACT_KINDS = 128;
export const MAX_AGENT_CONTEXT_ITEMS = 256;
export const MAX_AGENT_CITATIONS = 256;
export const MAX_AGENT_TOOLS = 256;
export const MAX_AGENT_SKILLS = 64;
export const MAX_AGENT_PIPELINES_V2 = 64;
export const MAX_AGENT_CAPABILITY_CATALOG_ENTRIES = 1_024;

const textEncoder = new TextEncoder();
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const opaqueIdSchema = secretSafeStringSchema(
  z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  "Scope ID contains secret-bearing text",
);
const artifactScopeIdSchema = z.string().regex(/^[a-f0-9]{64}$/u);

function containsAbsoluteLocalPath(value: string): boolean {
  return /[a-z]:[\\/]/iu.test(value) ||
    /\\\\[^\\/\p{White_Space}]+[\\/]/u.test(value) ||
    /(?:^|[\p{White_Space}\p{Ps}\p{Pi}"'`=,;:])\/(?!\/)/u.test(value);
}

const capabilityCatalogDisplayNameSchema = secretSafeStringSchema(
  z.string().min(1).max(256).superRefine((value, context) => {
    if (
      value.trim().length === 0 ||
      /[\p{Cc}\p{Cf}]/u.test(value) ||
      /\b[a-z][a-z0-9+.-]*:\/\//iu.test(value) ||
      containsAbsoluteLocalPath(value)
    ) {
      context.addIssue({
        code: "custom",
        message: "Capability catalog display identity is unsafe",
      });
    }
  }),
  "Capability catalog display identity contains secret-bearing text",
);
export const agentCapabilityModelIdSchema = secretSafeStringSchema(
  z.string().min(1).max(128).superRefine((value, context) => {
    if (
      /[\p{Cc}\p{Cf}]/u.test(value) ||
      containsAbsoluteLocalPath(value)
    ) {
      context.addIssue({ code: "custom", message: "Capability catalog model ID is unsafe" });
    }
  }),
  "Capability catalog model ID contains secret-bearing text",
);
const capabilityCatalogProviderIdSchema = secretSafeStringSchema(
  z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  "Capability catalog provider ID contains secret-bearing text",
);
const capabilityCatalogWorkflowIdSchema = secretSafeStringSchema(
  z.string().regex(/^[a-z][a-z0-9-]{0,127}$/u),
  "Capability catalog workflow ID contains secret-bearing text",
);
const agentCapabilitySchema = z.enum([
  "image",
  "speech",
  "text",
  "transcription",
  "video",
  "vision",
]);
export const agentExecutionModelCapabilitySchema = agentCapabilitySchema;
export const agentManagedToolNameSchema = z.enum([
  "web_search",
  "web_extractor",
  "code_interpreter",
  "web_search_image",
  "image_search",
]);
export const agentManagedToolsSchema = z.object({
  max_calls: z.number().int().min(1).max(8),
  tools: z.array(agentManagedToolNameSchema).min(1).max(5),
}).strict().superRefine((selection, context) => {
  if (new Set(selection.tools).size !== selection.tools.length) {
    context.addIssue({
      code: "custom",
      message: "Managed tools must be unique",
      path: ["tools"],
    });
  }
  if (
    selection.tools.includes("web_extractor") &&
    !selection.tools.includes("web_search")
  ) {
    context.addIssue({
      code: "custom",
      message: "Managed web extraction requires managed web search",
      path: ["tools"],
    });
  }
});
export type AgentManagedToolName = z.infer<typeof agentManagedToolNameSchema>;
export type AgentManagedToolsV1 = z.infer<typeof agentManagedToolsSchema>;
export type AgentCapability = z.infer<typeof agentCapabilitySchema>;
export interface AgentCapabilityCatalogEntryV1 {
  readonly production_capabilities?:readonly ProductionCapabilityV1[]|undefined;
  readonly context_window_tokens?: number | undefined;
  readonly reasoning_capability?: ModelReasoningCapabilityV1 | undefined;
  readonly image_configuration?:ImageGenerationConstraints|undefined;
  readonly speech_configuration?:SpeechConfiguration|undefined;
  readonly direct_video?: DirectVideoConfiguration | undefined;
  readonly local_audio_upload?: boolean | undefined;
  readonly local_video_upload?: boolean | undefined;
  readonly video_input_roles?:readonly VideoGenerationInput["kind"][]|undefined;
  readonly supports_structured_json?: boolean | undefined;
  readonly planning_capability?: "unknown" | "supported" | "unsupported" | undefined;
  readonly image_probe_state?: ModelCapabilityState | undefined;
  readonly planning_verification_key?: string | undefined;
  readonly planning_configurations?: PlanningVerificationConfigurations | undefined;
  readonly alias: string;
  readonly capabilities: readonly AgentCapability[];
  readonly model_display_name: string;
  readonly model_id: string;
  readonly managed_tools?: readonly AgentManagedToolName[] | undefined;
  readonly profile_id: string;
  readonly provider_display_name: string;
  readonly provider_id: string;
  readonly workflow?: Readonly<{
    display_name: string;
    workflow_id: string;
  }> | undefined;
}
export type AgentCapabilityCatalogV1 = readonly AgentCapabilityCatalogEntryV1[];
const agentCapabilityListSchema = z.array(agentCapabilitySchema).min(1).max(6)
  .superRefine((capabilities, context) => {
    if (new Set(capabilities).size !== capabilities.length) {
      context.addIssue({ code: "custom", message: "Catalog capabilities must be unique" });
    }
    if (capabilities.some((capability, index) =>
      index > 0 && capabilities[index - 1]! >= capability
    )) {
      context.addIssue({ code: "custom", message: "Catalog capabilities must be sorted" });
    }
  });
const agentCapabilityWorkflowSchema = z.object({
  display_name: capabilityCatalogDisplayNameSchema,
  workflow_id: capabilityCatalogWorkflowIdSchema,
}).strict();
const agentCapabilityCatalogEntryParsedSchema: z.ZodType<AgentCapabilityCatalogEntryV1> = z.object({
  production_capabilities:z.array(productionCapabilitySchema).min(1).max(3).optional(),
  context_window_tokens: modelContextWindowTokensSchema.optional(),
  reasoning_capability: modelReasoningCapabilityV1Schema.optional(),
  image_configuration:imageGenerationConstraintsSchema.optional(),
  speech_configuration:speechConfigurationSchema.optional(),
  direct_video: directVideoConfigurationSchema.optional(),
  local_audio_upload:z.boolean().optional(),
  local_video_upload:z.boolean().optional(),
  video_input_roles:z.array(z.enum(["first_frame","middle_frame","last_frame","first_clip","reference_image","reference_video","reference_audio","driving_audio","driving_audio_left","driving_audio_right"])).max(10).refine(roles=>new Set(roles).size===roles.length,"Video input roles must be unique").optional(),
  supports_structured_json: z.boolean().optional(),
  planning_capability: z.enum(["unknown", "supported", "unsupported"]).optional(),
  image_probe_state: modelCapabilityStateSchema.optional(),
  planning_verification_key: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  planning_configurations: planningVerificationConfigurationsSchema.optional(),
  alias: capabilityCatalogDisplayNameSchema,
  capabilities: agentCapabilityListSchema,
  model_display_name: capabilityCatalogDisplayNameSchema,
  model_id: agentCapabilityModelIdSchema,
  managed_tools: z.array(agentManagedToolNameSchema).max(5).optional(),
  profile_id: providerProfileIdSchema,
  provider_display_name: capabilityCatalogDisplayNameSchema,
  provider_id: capabilityCatalogProviderIdSchema,
  workflow: agentCapabilityWorkflowSchema.optional(),
}).strict().superRefine((entry, context) => {
  if(entry.production_capabilities){
    const seen=new Set<string>();for(const descriptor of entry.production_capabilities){
      if(descriptor.model_id!==entry.model_id||!entry.capabilities.includes(descriptor.capability)||seen.has(descriptor.capability)||Boolean(descriptor.workflow_binding)!==Boolean(entry.workflow)||descriptor.workflow_binding?.workflow_id!==entry.workflow?.workflow_id)context.addIssue({code:"custom",path:["production_capabilities"],message:"Production routes must match the exact catalog model, capability and workflow"});
      seen.add(descriptor.capability);
    }
  }
  if (entry.direct_video && (!entry.capabilities.includes("video") || entry.workflow ||
      !entry.video_input_roles || (entry.direct_video.max_reference_images > 0 && !entry.video_input_roles.includes("reference_image")) ||
      ((entry.direct_video.max_reference_videos ?? 0) > 0 && !entry.video_input_roles.includes("reference_video")) ||
      (entry.direct_video.max_reference_audio > 0 && !entry.video_input_roles.includes("reference_audio")))) {
    context.addIssue({code: "custom", path: ["direct_video"], message: "Direct video configuration must match the retained protocol roles"});
  }
  if(entry.video_input_roles!==undefined&&(!entry.capabilities.includes("video")||entry.workflow!==undefined))context.addIssue({code:"custom",path:["video_input_roles"],message:"Direct video input roles require a direct video catalog entry"});
  if (
    entry.managed_tools !== undefined &&
    new Set(entry.managed_tools).size !== entry.managed_tools.length
  ) {
    context.addIssue({
      code: "custom",
      message: "Catalog managed tools must be unique",
      path: ["managed_tools"],
    });
  }
  if (
    entry.workflow !== undefined &&
    entry.capabilities.some((capability) =>
      capability === "text" ||
      capability === "transcription" ||
      capability === "vision"
    )
  ) {
    context.addIssue({
      code: "custom",
      message: "Workflow catalog entries support only media capabilities",
      path: ["capabilities"],
    });
  }
}) as z.ZodType<AgentCapabilityCatalogEntryV1>;
const agentCapabilityCatalogParsedSchema: z.ZodType<AgentCapabilityCatalogV1> = z.array(agentCapabilityCatalogEntryParsedSchema)
  .max(MAX_AGENT_CAPABILITY_CATALOG_ENTRIES)
  .superRefine((entries, context) => {
    const seen = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      const key = `${entry.profile_id}\u0000${entry.model_id}\u0000${entry.workflow?.workflow_id ?? ""}`;
      if (seen.has(key)) {
        context.addIssue({
          code: "custom",
          message: "Capability catalog entries must be unique by exact selection",
          path: [index],
        });
      }
      seen.add(key);
    }
  }) as z.ZodType<AgentCapabilityCatalogV1>;

export const agentCapabilityCatalogEntrySchema = safeSnapshotSchema(
  agentCapabilityCatalogEntryParsedSchema,
  8 * 1_024,
);
export const agentCapabilityCatalogSchema = safeSnapshotSchema(
  agentCapabilityCatalogParsedSchema,
  256 * 1_024,
);

export const agentSessionIdSchema = z.string().regex(/^agt_[a-f0-9]{32}$/u);
export const agentPlanIdSchema = z.string().regex(/^pln_[a-f0-9]{32}$/u);

const ingressOptions = (maxSerializedBytes: number): JsonPreflightOptions => ({
  maxArrayItems: 4_096,
  maxDepth: 64,
  maxNodes: 32_768,
  maxObjectKeys: 1_024,
  maxSerializedBytes,
  maxStringBytes: maxSerializedBytes,
});

function safeSnapshotSchema<T>(
  schema: z.ZodType<T>,
  maxSerializedBytes: number,
): z.ZodType<T> {
  return z
    .unknown()
    .transform((value, context) => {
      const snapshot = preflightSafeJsonValue(value, ingressOptions(maxSerializedBytes));
      if (!snapshot.ok) {
        addPreflightIssues(context, snapshot.issues);
        return z.NEVER;
      }
      const parsed = schema.safeParse(snapshot.value);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          context.addIssue({
            code: "custom",
            message: issue.message,
            path: [...issue.path],
          });
        }
        return z.NEVER;
      }
      return parsed.data;
    });
}

function boundedSecretText(maxBytes: number, label: string): z.ZodType<string> {
  return secretSafeStringSchema(
    z.string().min(1).max(maxBytes).superRefine((value, context) => {
      if (textEncoder.encode(value).byteLength > maxBytes) {
        context.addIssue({ code: "custom", message: `${label} exceeds UTF-8 byte limit` });
      }
    }),
    `${label} contains secret-bearing text`,
  );
}

const agentExactModelSelectionParsedSchema = z.object({
  model_id: agentCapabilityModelIdSchema,
  profile_id: providerProfileIdSchema,
  provider_id: capabilityCatalogProviderIdSchema,
  workflow_id: capabilityCatalogWorkflowIdSchema.optional(),
}).strict();

const agentExecutionModelSelectionsParsedSchema = z.object({
  image: agentExactModelSelectionParsedSchema.optional(),
  speech: agentExactModelSelectionParsedSchema.optional(),
  text: agentExactModelSelectionParsedSchema.optional(),
  transcription: agentExactModelSelectionParsedSchema.optional(),
  video: agentExactModelSelectionParsedSchema.optional(),
  vision: agentExactModelSelectionParsedSchema.optional(),
}).strict();

const agentModelOverridesV1ParsedSchema = z.object({
  reasoning_mode: textReasoningModeSchema.optional(),
  execution: agentExecutionModelSelectionsParsedSchema.optional(),
  planning: agentExactModelSelectionParsedSchema.optional(),
  schema_version: z.literal(1),
}).strict();

const agentAutomaticExecutionModelSelectionsParsedSchema = z.object({
  image: agentExactModelSelectionParsedSchema.nullable().optional(),
  speech: agentExactModelSelectionParsedSchema.nullable().optional(),
  text: agentExactModelSelectionParsedSchema.nullable().optional(),
  transcription: agentExactModelSelectionParsedSchema.nullable().optional(),
  video: agentExactModelSelectionParsedSchema.nullable().optional(),
  vision: agentExactModelSelectionParsedSchema.nullable().optional(),
}).strict();

const agentModelOverridesV2ParsedSchema = z.object({
  reasoning_mode: textReasoningModeSchema.optional(),
  execution: agentAutomaticExecutionModelSelectionsParsedSchema.optional(),
  planning: agentExactModelSelectionParsedSchema.nullable().optional(),
  schema_version: z.literal(2),
}).strict();

const agentModelOverridesParsedSchema = z.discriminatedUnion("schema_version", [
  agentModelOverridesV1ParsedSchema,
  agentModelOverridesV2ParsedSchema,
]);

const agentResolvedModelPolicyV1ParsedSchema = z.object({
  reasoning_mode: textReasoningModeSchema.optional(),
  execution: agentExecutionModelSelectionsParsedSchema,
  planning: agentExactModelSelectionParsedSchema,
  schema_version: z.literal(1),
}).strict();

const agentResolvedModelPolicyV2ParsedSchema = z.object({
  reasoning_mode: textReasoningModeSchema.optional(),
  automatic_execution: z.array(agentExecutionModelCapabilitySchema).max(6),
  execution: agentExecutionModelSelectionsParsedSchema,
  planning: agentExactModelSelectionParsedSchema,
  schema_version: z.literal(2),
}).strict().superRefine((policy, context) => {
  const seen = new Set<AgentCapability>();
  for (const [index, capability] of policy.automatic_execution.entries()) {
    if (seen.has(capability)) {
      context.addIssue({
        code: "custom",
        message: "Automatic execution capabilities must be unique",
        path: ["automatic_execution", index],
      });
    }
    seen.add(capability);
    if (policy.execution[capability] !== undefined) {
      context.addIssue({
        code: "custom",
        message: "An execution capability cannot be both exact and automatic",
        path: ["automatic_execution", index],
      });
    }
  }
});

const agentResolvedModelPolicyParsedSchema = z.discriminatedUnion("schema_version", [
  agentResolvedModelPolicyV1ParsedSchema,
  agentResolvedModelPolicyV2ParsedSchema,
]);

export const agentExactModelSelectionSchema = safeSnapshotSchema(
  agentExactModelSelectionParsedSchema,
  2 * 1_024,
);
export const agentExecutionModelSelectionsSchema = safeSnapshotSchema(
  agentExecutionModelSelectionsParsedSchema,
  16 * 1_024,
);
export const agentModelOverridesV1Schema = safeSnapshotSchema(
  agentModelOverridesV1ParsedSchema,
  16 * 1_024,
);
export const agentModelOverridesV2Schema = safeSnapshotSchema(
  agentModelOverridesV2ParsedSchema,
  16 * 1_024,
);
export const agentModelOverridesSchema = safeSnapshotSchema(
  agentModelOverridesParsedSchema,
  16 * 1_024,
);
export const agentResolvedModelPolicyV1Schema = safeSnapshotSchema(
  agentResolvedModelPolicyV1ParsedSchema,
  16 * 1_024,
);
export const agentResolvedModelPolicyV2Schema = safeSnapshotSchema(
  agentResolvedModelPolicyV2ParsedSchema,
  16 * 1_024,
);
export const agentResolvedModelPolicySchema = safeSnapshotSchema(
  agentResolvedModelPolicyParsedSchema,
  16 * 1_024,
);

function addDuplicateIssue<T>(
  values: readonly T[],
  keyOf: (value: T) => string,
  context: z.RefinementCtx,
  path: string,
): void {
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    const key = keyOf(value);
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        message: `${path} contains a duplicate value and must be unique`,
        path: [path, index],
      });
    }
    seen.add(key);
  }
}

export const agentContextScopeSchema = z.discriminatedUnion("kind", [
  z.object({ id: agentTaskIdSchema, kind: z.literal("run") }).strict(),
  z.object({ id: opaqueIdSchema, kind: z.literal("project") }).strict(),
  z.object({ id: opaqueIdSchema, kind: z.literal("user") }).strict(),
  z.object({ id: opaqueIdSchema, kind: z.literal("episodic") }).strict(),
  z.object({ id: artifactScopeIdSchema, kind: z.literal("artifact") }).strict(),
]);

const agentGoalRequestParsedSchema = z
  .object({
    budget: budgetPolicySchema,
    capability_requirements: z.array(agentDottedIdentifierSchema).max(MAX_AGENT_CAPABILITIES),
    constraints: constraintsSchema,
    context_scopes: z.array(agentContextScopeSchema).max(MAX_AGENT_CONTEXT_SCOPES),
    desired_artifact_kinds: z
      .array(agentDottedIdentifierSchema)
      .min(1)
      .max(MAX_AGENT_ARTIFACT_KINDS),
    goal: boundedSecretText(MAX_AGENT_GOAL_BYTES, "Agent goal"),
    managed_tools: agentManagedToolsSchema.optional(),
    model_overrides: agentModelOverridesParsedSchema.optional(),
    preferred_pipeline: agentPipelineReferenceSchema.optional(),
    prompt_version: contractVersionSchema,
    schema_version: z.literal(1),
    selected_skills: z.array(agentSkillReferenceSchema).max(MAX_AGENT_SKILLS).optional(),
    source_guidance:taskSourceSelectionsSchema.optional(),
    file_references:z.array(taskAgentFileReferenceSchema).max(16).optional(),
    source_guidance_context: z.object({
      scope: resourceScopeSchema,
      task_session_id: taskSessionIdSchema.optional(),
      attachment_selection: z.object({
        owner_id: z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/u),
        plan_operation_id: z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/u),
        selection_digest: sha256Schema,
      }).strict(),
    }).strict().optional(),
    skill_set_version: contractVersionSchema,
  })
  .strict()
  .superRefine((request, context) => {
    addDuplicateIssue(
      request.context_scopes,
      (scope) => `${scope.kind}:${scope.id}`,
      context,
      "context_scopes",
    );
    addDuplicateIssue(
      request.capability_requirements,
      (capability) => capability,
      context,
      "capability_requirements",
    );
    addDuplicateIssue(
      request.desired_artifact_kinds,
      (kind) => kind,
      context,
      "desired_artifact_kinds",
    );
    addDuplicateIssue(
      request.selected_skills ?? [],
      (skill) => `${skill.id}@${skill.version}`,
      context,
      "selected_skills",
    );
  });

export const agentGoalRequestSchema = safeSnapshotSchema(
  agentGoalRequestParsedSchema,
  512 * 1_024,
);

const agentPlanRequestV2ParsedSchema = z
  .object({
    agent_session_id: agentSessionIdSchema,
    budget: budgetPolicySchema,
    capability_requirements: z.array(agentDottedIdentifierSchema).max(MAX_AGENT_CAPABILITIES),
    constraints: constraintsSchema,
    context_scopes: z.array(agentContextScopeSchema).max(MAX_AGENT_CONTEXT_SCOPES),
    goal: boundedSecretText(MAX_AGENT_GOAL_BYTES, "Agent goal"),
    managed_tools: agentManagedToolsSchema.optional(),
    model_overrides: agentModelOverridesParsedSchema.optional(),
    pipeline: agentPipelineReferenceSchema,
    prompt_version: contractVersionSchema,
    schema_version: z.literal(2),
    skill_set_version: contractVersionSchema,
    resolved_model_policy: agentResolvedModelPolicyParsedSchema.optional(),
    target_artifacts: z.array(targetArtifactSchema).min(1).max(MAX_AGENT_ARTIFACT_KINDS),
  })
  .strict()
  .superRefine((request, context) => {
    addDuplicateIssue(
      request.context_scopes,
      (scope) => `${scope.kind}:${scope.id}`,
      context,
      "context_scopes",
    );
    addDuplicateIssue(
      request.capability_requirements,
      (capability) => capability,
      context,
      "capability_requirements",
    );
    addDuplicateIssue(
      request.target_artifacts,
      (artifact) => `${artifact.kind}\u0000${artifact.path}`,
      context,
      "target_artifacts",
    );
  });

export const agentPlanRequestV2Schema = safeSnapshotSchema(
  agentPlanRequestV2ParsedSchema,
  1_024 * 1_024,
);

const fileAttachmentCitationParsedSchema = z
  .object({
    chunk_id: opaqueIdSchema,
    content_digest: sha256Schema,
    display_label: boundedSecretText(1_024, "Citation label"),
    document_id: opaqueIdSchema,
    scope: agentContextScopeSchema,
  })
  .strict();

const sharedResourceCitationParsedSchema = z.object({
  kind: z.literal("shared_resource"), schema_version: z.literal(1),
  display_label: boundedSecretText(1_024, "Citation label"), scope: agentContextScopeSchema,
  supplied_text: boundedSecretText(32 * 1_024, "Cited exact resource text"),
  metadata: knowledgeSourceMetadataSchema,
  proof: z.discriminatedUnion("kind", [
    z.object({kind:z.literal("indexed_excerpt"),resource_ref:resourceRevisionRefSchema.refine(ref=>ref.kind==="knowledge"),section_id:resourceIdSchema,chunk_id:opaqueIdSchema,chunk_digest:resourceDigestSchema,source_digest:resourceDigestSchema}).strict(),
    z.object({kind:z.literal("section_page"),page:creationResourceSourceProofSchema.refine(page=>page.ref.kind==="knowledge"&&page.source.kind==="knowledge_section")}).strict(),
  ]),
}).strict().superRefine((citation, context) => {
  const proof=citation.proof;
  const ref=proof.kind==="indexed_excerpt"?proof.resource_ref:proof.page.ref;
  if(ref.scope.kind==="project"?(citation.scope.kind!=="project"||citation.scope.id!==ref.scope.project_id):(citation.scope.kind!=="user"||citation.scope.id!=="global")) context.addIssue({code:"custom",message:"Resource citation scope must match its exact owner"});
  if(proof.kind==="indexed_excerpt"&&proof.source_digest!==citation.metadata.source_digest) context.addIssue({code:"custom",message:"Indexed source digest differs from retained metadata"});
  if(proof.kind==="section_page"&&new TextEncoder().encode(citation.supplied_text).byteLength!==(proof.page.next_offset??proof.page.total_bytes)-proof.page.offset) context.addIssue({code:"custom",message:"Section citation must retain exactly the supplied raw byte range"});
});
const agentCitationParsedSchema = z.union([fileAttachmentCitationParsedSchema,sharedResourceCitationParsedSchema]);
export const agentCitationSchema = safeSnapshotSchema(agentCitationParsedSchema, 128 * 1_024);
/** Model output guidance; untrusted citations still enter through agentCitationSchema. */
export const agentCitationOutputJsonSchema = portableJsonSchemaFromZod(agentCitationParsedSchema);
/** Distinct file attachments and resource proofs never share synthetic document identities. */
export function agentCitationIdentity(citation: z.infer<typeof agentCitationSchema>): string {
  return "kind" in citation ? JSON.stringify(citation.proof) : `${citation.document_id}\u0000${citation.chunk_id}\u0000${citation.content_digest}`;
}

export const agentToolMetadataSchema = z
  .object({
    approval: z.enum(["never", "conditional", "always"]),
    description: boundedSecretText(4_096, "Tool description"),
    id: agentToolReferenceSchema.shape.id,
    idempotency: z.enum(["safe", "keyed", "unsafe"]),
    input_schema_digest: sha256Schema,
    output_schema_digest: sha256Schema,
    side_effect: z.enum(["none", "local-write", "external-cost", "research"]),
    stages: z.array(pipelineStageSchema).max(32).optional(),
    version: agentToolReferenceSchema.shape.version,
  })
  .strict();

const agentSkillExecutionMetadataSchema = z.object({
  allowed_commands: z.array(agentToolReferenceSchema).min(1).max(64),
  completion_artifact_kinds: z.array(agentDottedIdentifierSchema).min(1).max(32),
  max_retries: z.number().int().min(0).max(8),
  max_turns: z.number().int().min(1).max(32),
  worker_role: agentDottedIdentifierSchema,
}).strict().superRefine((execution, context) => {
  addDuplicateIssue(
    execution.allowed_commands,
    (command) => `${command.id}@${command.version}`,
    context,
    "allowed_commands",
  );
  addDuplicateIssue(
    execution.completion_artifact_kinds,
    (kind) => kind,
    context,
    "completion_artifact_kinds",
  );
});

export const agentSkillMetadataSchema = z
  .object({
    allowed_tools: z.array(agentToolReferenceSchema).max(64),
    execution: agentSkillExecutionMetadataSchema.optional(),
    id: agentSkillReferenceSchema.shape.id,
    input_schema_digest: sha256Schema,
    instructions: boundedSecretText(64 * 1_024, "Skill instructions"),
    output_schema_digest: sha256Schema,
    plan_template: boundedSecretText(64 * 1_024, "Skill plan template").optional(),
    retrieval_scopes: z.array(agentDottedIdentifierSchema).max(MAX_AGENT_CONTEXT_SCOPES),
    version: agentSkillReferenceSchema.shape.version,
  })
  .strict()
  .superRefine((skill, context) => {
    addDuplicateIssue(
      skill.allowed_tools,
      (tool) => `${tool.id}@${tool.version}`,
      context,
      "allowed_tools",
    );
    addDuplicateIssue(
      skill.retrieval_scopes,
      (scope) => scope,
      context,
      "retrieval_scopes",
    );
  });

const agentContextItemSchema = z
  .object({
    citation: agentCitationParsedSchema.optional(),
    content: boundedSecretText(64 * 1_024, "Context item"),
    content_digest: sha256Schema,
    scope: agentContextScopeSchema,
    stable_id: opaqueIdSchema,
    truncated: z.boolean(),
  })
  .strict()
  .superRefine((item, context) => {
    if (
      item.citation !== undefined &&
      (item.citation.scope.kind !== item.scope.kind || item.citation.scope.id !== item.scope.id)
    ) {
      context.addIssue({
        code: "custom",
        message: "Citation scope must match its context item",
        path: ["citation", "scope"],
      });
    }
  });

export const agentKnowledgeQueryReportSchema = z.object({
  schema_version: z.literal(1),
  query_digest: sha256Schema,
  query_truncated: z.boolean(),
  /** Exact document choices queried without enumerating the catalog. */
  direct_documents: z.number().int().min(0).max(32).optional(),
  catalog: z.object({
    pages: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    scanned: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    total: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    complete: z.boolean(),
    next_cursor: resourceCatalogCursorSchema.optional(),
  }).strict(),
  documents: z.object({
    eligible: z.number().int().min(0).max(128),
    indexed: z.number().int().min(0).max(128),
    searched: z.number().int().min(0).max(128),
    queried: z.number().int().min(0).max(128),
    ineligible: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    unindexed: z.number().int().min(0).max(128),
  }).strict(),
  supplied_count: z.number().int().min(0).max(16),
  retained_count: z.number().int().min(0).max(16).optional(),
  remaining_hits: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  remaining_hits_lower_bound: z.boolean(),
}).strict().superRefine((report, context) => {
  const catalog = report.catalog;
  if (catalog.scanned > catalog.total || catalog.complete !== (catalog.scanned === catalog.total) ||
      (catalog.complete && catalog.next_cursor !== undefined) ||
      (!catalog.complete && (!catalog.next_cursor || catalog.next_cursor.offset !== catalog.scanned)) ||
      report.documents.queried > catalog.scanned + (report.direct_documents ?? 0) ||
      report.documents.eligible !== report.documents.queried ||
      report.documents.eligible + report.documents.ineligible !== catalog.scanned + (report.direct_documents ?? 0) ||
      report.documents.indexed !== report.documents.queried - report.documents.unindexed ||
      report.documents.searched !== report.documents.indexed ||
      report.remaining_hits_lower_bound !== (!catalog.complete || report.documents.unindexed > 0) ||
      report.documents.unindexed > report.documents.queried ||
      (report.retained_count !== undefined && report.retained_count > report.supplied_count)) {
    context.addIssue({ code: "custom", message: "Knowledge coverage must describe actual bounded progress" });
  }
});
export type AgentKnowledgeQueryReportV1 = z.infer<typeof agentKnowledgeQueryReportSchema>;

const planningSkillRefSchema = resourceRevisionRefSchema.refine(
  (ref) => ref.kind === "skill",
  "Planning method proof must identify a Skill source",
);

/** Original retained host preparation identity; a stored proof cannot invoke a method. */
export const agentPlanningOwnerProofSchema = z.object({
    agent_session_id: agentSessionIdSchema,
    request_digest: sha256Schema,
    authoritative_goal_digest: sha256Schema,
    budget_digest: sha256Schema,
    model_digest: sha256Schema,
    provider_snapshot_id: opaqueIdSchema,
    grant_digest: sha256Schema,
    research: z.object({
      policy_digest: sha256Schema,
      commands: z.array(agentToolReferenceSchema).max(MAX_AGENT_TOOLS),
    }).strict().optional(),
}).strict();
export const agentPlanningResearchOwnerSchema = agentPlanningOwnerProofSchema.extend({
  schema_version: z.literal(1),
  evaluated_phase: z.literal("original_planning_capture"),
  research: z.object({
    policy_digest: sha256Schema,
    commands: z.array(agentToolReferenceSchema).min(1).max(MAX_AGENT_TOOLS),
  }).strict(),
}).strict().superRefine((owner, context) => {
  addDuplicateIssue(owner.research.commands, command => `${command.id}@${command.version}`, context, "research");
});
export type AgentPlanningResearchOwnerV1 = z.infer<typeof agentPlanningResearchOwnerSchema>;

/** Retained original preparation evidence, never an invocation grant. */
export const agentPlanningMethodProjectionSchema = z.object({
  schema_version: z.literal(1),
  evaluated_phase: z.literal("original_planning"),
  ref: planningSkillRefSchema,
  bundle_digest: sha256Schema,
  dependencies: z.array(planningSkillRefSchema).max(MAX_AGENT_SKILLS),
  role: z.enum(["primary_policy", "method"]),
  original_planning_eligibility: z.object({
    state: z.enum(["usable", "deferred"]),
    reason: z.enum([
      "eligible", "model_owner_unavailable", "research_owner_unavailable",
      "source_unavailable", "source_readiness_deferred", "dependency_unavailable",
      "unsupported_permissions", "command_unavailable", "budget_unavailable",
    ]),
  }).strict(),
  owner: agentPlanningOwnerProofSchema.optional(),
}).strict().superRefine((projection, context) => {
  const eligibility = projection.original_planning_eligibility;
  if ((eligibility.state === "usable") !== (eligibility.reason === "eligible") ||
      (eligibility.state === "usable" && !projection.owner)) {
    context.addIssue({ code: "custom", message: "Usable methods require original owner evidence" });
  }
  addDuplicateIssue(projection.dependencies, (ref) =>
    `${ref.kind}:${JSON.stringify(ref.scope)}:${ref.id}`, context, "dependencies");
  if (projection.owner?.research) {
    addDuplicateIssue(projection.owner.research.commands, (command) =>
      `${command.id}@${command.version}`, context, "owner");
  }
});
export type AgentPlanningMethodProjectionV1 = z.infer<typeof agentPlanningMethodProjectionSchema>;

const agentContextV2ParsedSchema = z
  .object({
    agent_session_id: agentSessionIdSchema,
    allocated_target_artifacts: z.array(targetArtifactSchema).min(1).max(MAX_AGENT_ARTIFACT_KINDS),
    available_pipelines: z.array(agentPipelineReferenceSchema).max(MAX_AGENT_PIPELINES_V2),
    available_skills: z.array(agentSkillReferenceSchema).max(MAX_AGENT_SKILLS),
    available_tools: z.array(agentToolMetadataSchema).max(MAX_AGENT_TOOLS),
    capability_catalog: agentCapabilityCatalogParsedSchema,
    context_digest: sha256Schema,
    context_items: z.array(agentContextItemSchema).max(MAX_AGENT_CONTEXT_ITEMS),
    resource_directory:resourceCatalogPageSchema.refine(page=>page.items.length<=16,"Resource directory exceeds 16 items").optional(),
    source_guidance:z.array(creationResourceSourcePageSchema).max(32).optional(),
    file_context:creationFileContextsSchema.optional(),
    source_guidance_issues:creationResourceContextIssuesSchema.optional(),
    knowledge_query: agentKnowledgeQueryReportSchema.optional(),
    planning_methods: z.array(agentPlanningMethodProjectionSchema).max(MAX_AGENT_SKILLS).optional(),
    planning_skill_selection: planningSkillSelectionSchema.optional(),
    planning_research_owner: agentPlanningResearchOwnerSchema.optional(),
    analysis_scope:creationAnalysisScopeSchema.optional(),
    prompt_digest: sha256Schema,
    registry_digest: sha256Schema,
    resolved_model_policy: agentResolvedModelPolicyParsedSchema.optional(),
    schema_version: z.literal(2),
    skill_manifests: z.array(agentSkillMetadataSchema).max(MAX_AGENT_SKILLS),
    skill_set_digest: sha256Schema,
  })
  .strict()
  .superRefine((agentContext, context) => {
    addDuplicateIssue(
      agentContext.allocated_target_artifacts,
      (artifact) => `${artifact.kind}\u0000${artifact.path}`,
      context,
      "allocated_target_artifacts",
    );
    addDuplicateIssue(
      agentContext.available_pipelines,
      (pipeline) => `${pipeline.id}@${pipeline.version}`,
      context,
      "available_pipelines",
    );
    addDuplicateIssue(
      agentContext.available_skills,
      (skill) => `${skill.id}@${skill.version}`,
      context,
      "available_skills",
    );
    addDuplicateIssue(
      agentContext.available_tools,
      (tool) => `${tool.id}@${tool.version}`,
      context,
      "available_tools",
    );
    addDuplicateIssue(
      agentContext.context_items,
      (item) => item.stable_id,
      context,
      "context_items",
    );
    addDuplicateIssue(
      agentContext.skill_manifests,
      (skill) => `${skill.id}@${skill.version}`,
      context,
      "skill_manifests",
    );
    const availableSkillKeys = new Set(
      agentContext.available_skills.map((skill) => `${skill.id}@${skill.version}`),
    );
    const manifestSkillKeys = new Set(
      agentContext.skill_manifests.map((skill) => `${skill.id}@${skill.version}`),
    );
    if (
      availableSkillKeys.size !== manifestSkillKeys.size ||
      [...availableSkillKeys].some((key) => !manifestSkillKeys.has(key))
    ) {
      context.addIssue({
        code: "custom",
        message: "Available Skills must exactly match Skill manifests",
        path: ["skill_manifests"],
      });
    }
    const availableToolKeys = new Set(
      agentContext.available_tools.map((tool) => `${tool.id}@${tool.version}`),
    );
    for (const [skillIndex, skill] of agentContext.skill_manifests.entries()) {
      for (const [toolIndex, tool] of skill.allowed_tools.entries()) {
        if (!availableToolKeys.has(`${tool.id}@${tool.version}`)) {
          context.addIssue({
            code: "custom",
            message: "Skill manifest references a Tool outside the registry snapshot",
            path: ["skill_manifests", skillIndex, "allowed_tools", toolIndex],
          });
        }
      }
    }
  });

export const agentContextV2Schema = safeSnapshotSchema(
  agentContextV2ParsedSchema,
  MAX_AGENT_CONTEXT_BYTES,
);

const executionRequestParsedSchema: z.ZodType<JsonObject> = z
  .unknown()
  .transform((request, context) => {
    if (request === null || Array.isArray(request) || typeof request !== "object") {
      context.addIssue({ code: "custom", message: "Execution request must be an object" });
      return z.NEVER;
    }
    return request as JsonObject;
  });

export const agentExecutionRequestJsonSchema = safeSnapshotSchema(
  executionRequestParsedSchema,
  MAX_AGENT_EXECUTION_REQUEST_BYTES,
);

const agentPlanCandidateV2ParsedSchema = z
  .object({
    citations: z.array(agentCitationParsedSchema).max(MAX_AGENT_CITATIONS),
    execution_request: agentExecutionRequestJsonSchema,
    model_digest: sha256Schema,
    plan: creativePlanSchema,
    schema_version: z.literal(2),
    skill: agentSkillReferenceSchema,
  })
  .strict()
  .superRefine((candidate, context) => {
    addDuplicateIssue(
      candidate.citations,
      agentCitationIdentity,
      context,
      "citations",
    );
  });

/** Inspect model-authored fields only after applying the normal plan ingress bounds. */
export function snapshotAgentPlanProposal(value: unknown) {
  return preflightSafeJsonValue(value, ingressOptions(MAX_AGENT_BUNDLE_BYTES));
}

export const agentPlanCandidateV2Schema = safeSnapshotSchema(
  agentPlanCandidateV2ParsedSchema,
  MAX_AGENT_BUNDLE_BYTES,
);

const agentPlanBundleParsedSchema = z
  .object({
    agent_session_id: agentSessionIdSchema,
    bundle_digest: sha256Schema,
    citations: z.array(agentCitationParsedSchema).max(MAX_AGENT_CITATIONS),
    context_digest: sha256Schema,
    execution_request: agentExecutionRequestJsonSchema,
    model_digest: sha256Schema,
    plan: creativePlanSchema,
    plan_id: agentPlanIdSchema,
    prompt_digest: sha256Schema,
    research_context_items: z.array(agentContextItemSchema).max(16).optional(),
    planning_methods: z.array(agentPlanningMethodProjectionSchema).max(MAX_AGENT_SKILLS).optional(),
    planning_skill_selection: planningSkillSelectionSchema.optional(),
    planning_research_owner: agentPlanningResearchOwnerSchema.optional(),
    analysis_scope:creationAnalysisScopeSchema.optional(),
    registry_digest: sha256Schema,
    resolved_model_policy: agentResolvedModelPolicyParsedSchema.optional(),
    schema_version: z.literal(1),
    skill: agentSkillReferenceSchema,
    skill_set_digest: sha256Schema,
    status: z.literal("awaiting_approval"),
  })
  .strict()
  .superRefine((bundle, context) => {
    addDuplicateIssue(
      bundle.citations,
      agentCitationIdentity,
      context,
      "citations",
    );
  });

export const agentPlanBundleSchema = safeSnapshotSchema(
  agentPlanBundleParsedSchema,
  MAX_AGENT_BUNDLE_BYTES,
);

const approvalBindingFields = {
  agent_session_id: agentSessionIdSchema,
  approval_id: agentApprovalIdentifierSchema,
  budget: budgetPolicySchema,
  bundle_digest: sha256Schema,
  context_digest: sha256Schema,
  plan_id: agentPlanIdSchema,
  schema_version: z.literal(1),
};

const agentApprovalDecisionV1ParsedSchema = z.discriminatedUnion("decision", [
  z.object({ ...approvalBindingFields, decision: z.literal("approved") }).strict(),
  z
    .object({
      ...approvalBindingFields,
      decision: z.literal("rejected"),
      reason: boundedSecretText(1_024, "Rejection reason"),
    })
    .strict(),
]);

export const agentApprovalDecisionV1Schema = safeSnapshotSchema(
  agentApprovalDecisionV1ParsedSchema,
  16 * 1_024,
);

export const agentPublicErrorSchema = z
  .object({
    capability: agentExecutionModelCapabilitySchema.optional(),
    code: agentPublicErrorCodeSchema,
    diagnostic: agentPublicDiagnosticV1Schema.optional(),
    retryable: z.boolean(),
  })
  .strict()
  .superRefine((error, context) => {
    const requiresCapability = error.code === "execution_model_unavailable";
    if (requiresCapability !== (error.capability !== undefined)) {
      context.addIssue({
        code: "custom",
        message: requiresCapability
          ? "Execution model errors require a capability"
          : "Only execution model errors may expose a capability",
        path: ["capability"],
      });
    }
  });

const agentSessionStatusSchema = z.enum([
  "idle",
  "assembling",
  "planning",
  "awaiting_approval",
  "rejected",
  "stale",
  "starting",
  "started",
  "cancelled",
  "failed",
  "interrupted",
]);

const interruptedFromSchema = z.enum(["assembling", "planning", "starting"]);

export const planningOriginalHostRequestSchema = safeSnapshotSchema(z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("agent_plan"),
    schema_version: z.literal(1),
    plan_operation_id: z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/u),
    workspace: planningWorkspaceSelectionSchema,
    task_session_id: taskSessionIdSchema.optional(),
    request: agentGoalRequestSchema.refine(goal => goal.source_guidance_context === undefined,
      "Original renderer goal cannot supply host binding"),
  }).strict(),
  z.object({
    kind: z.literal("task_session_generate"),
    schema_version: z.literal(1),
    workspace: planningWorkspaceSelectionSchema,
    generate: z.object({
      schema_version: z.literal(1),
      task_session_id: taskSessionIdSchema,
      idempotency_key: z.string().regex(/^task_session_operation_[a-z0-9]{26}$/u),
      expected_revision: z.number().int().safe().nonnegative(),
    }).strict(),
  }).strict(),
]), 2 * MAX_AGENT_GOAL_BYTES);
const planningIdentifier = z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/u);
export const planningAttachmentSelectionSchema = z.object({
  schema_version: z.literal(1), owner_id: planningIdentifier, plan_operation_id: planningIdentifier,
  original_request_digest: sha256Schema, scope: resourceScopeSchema,
  task_session_id: taskSessionIdSchema.optional(),
  receipts: z.array(z.object({operation_id:planningIdentifier,receipt_digest:sha256Schema}).strict()).max(32),
  host_request: planningOriginalHostRequestSchema,
  selection_digest: sha256Schema,
}).strict().refine(value => new Set(value.receipts.map(receipt => receipt.operation_id)).size === value.receipts.length,
  "Selected import operations must be unique").superRefine((selection, context) => {
  const original = selection.host_request;
  const taskId = original.kind === "agent_plan" ? original.task_session_id : original.generate.task_session_id;
  const operation = original.kind === "agent_plan" ? original.plan_operation_id : original.generate.idempotency_key;
  const projectId = original.workspace.project_id;
  if (taskId !== selection.task_session_id || operation !== selection.plan_operation_id ||
      (projectId ? selection.scope.kind !== "project" || selection.scope.project_id !== projectId : selection.scope.kind !== "global")) {
    context.addIssue({code:"custom",message:"Original planning request scope/task/operation binding differs",path:["host_request"]});
  }
});
export type PlanningAttachmentSelectionV1 = z.infer<typeof planningAttachmentSelectionSchema>;
export type PlanningOriginalHostRequestV1 = z.infer<typeof planningOriginalHostRequestSchema>;

function planningProofIdentity(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(planningProofIdentity).join(",")}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${planningProofIdentity(Reflect.get(value,key))}`).join(",")}}`;
}
export const agentPlanningAdmissionSchema = safeSnapshotSchema(z.object({
  schema_version: z.literal(1),
  host_selection: planningAttachmentSelectionSchema,
  original_request: planningOriginalHostRequestSchema,
  submitted_goal: agentGoalRequestSchema,
  submitted_goal_digest: sha256Schema,
}).strict().superRefine((admission, context) => {
  if (planningProofIdentity(admission.original_request) !== planningProofIdentity(admission.host_selection.host_request)) {
    context.addIssue({code:"custom",message:"Original Main request differs from selection",path:["original_request"]});
  }
  if (admission.original_request.kind === "agent_plan" &&
      planningProofIdentity(admission.original_request.request) !== planningProofIdentity(admission.submitted_goal)) {
    context.addIssue({code:"custom",message:"Submitted goal differs from original agent request",path:["submitted_goal"]});
  }
}), 4 * MAX_AGENT_GOAL_BYTES);

const agentSessionParsedSchema = z
  .object({
    agent_session_id: agentSessionIdSchema,
    approval_id: agentApprovalIdentifierSchema.optional(),
    bundle: agentPlanBundleParsedSchema.optional(),
    created_at: isoDateTimeSchema,
    error: agentPublicErrorSchema.optional(),
    goal_request: agentGoalRequestParsedSchema,
    planning_admission: agentPlanningAdmissionSchema.optional(),
    authoritative_goal_digest: sha256Schema.optional(),
    interrupted_from: interruptedFromSchema.optional(),
    pipeline_task_id: agentTaskIdSchema.optional(),
    revision: z.number().int().min(0),
    schema_version: z.literal(1),
    status: agentSessionStatusSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict()
  .superRefine((session, context) => {
    if (
      ["awaiting_approval", "rejected", "stale", "starting", "started"].includes(session.status) &&
      session.bundle === undefined
    ) {
      context.addIssue({ code: "custom", message: "Session status requires a plan bundle", path: ["bundle"] });
    }
    if (session.status === "started" && session.pipeline_task_id === undefined) {
      context.addIssue({ code: "custom", message: "Started session requires a Pipeline task ID", path: ["pipeline_task_id"] });
    }
    if (session.status !== "started" && session.pipeline_task_id !== undefined) {
      context.addIssue({ code: "custom", message: "Only a started session may contain a Pipeline task ID", path: ["pipeline_task_id"] });
    }
    if (session.status === "failed" && session.error === undefined) {
      context.addIssue({ code: "custom", message: "Failed session requires a public error", path: ["error"] });
    }
    if (session.status !== "failed" && session.error !== undefined) {
      context.addIssue({ code: "custom", message: "Only a failed session may contain a public error", path: ["error"] });
    }
    if (session.status === "interrupted" && session.interrupted_from === undefined) {
      context.addIssue({ code: "custom", message: "Interrupted session requires its previous state", path: ["interrupted_from"] });
    }
    if (session.status !== "interrupted" && session.interrupted_from !== undefined) {
      context.addIssue({ code: "custom", message: "Only an interrupted session may contain interrupted_from", path: ["interrupted_from"] });
    }
    if (
      session.approval_id !== undefined &&
      !["starting", "started", "cancelled", "failed", "interrupted"]
        .includes(session.status)
    ) {
      context.addIssue({
        code: "custom",
        message: "Only a session that reached execution may contain an approval ID",
        path: ["approval_id"],
      });
    }
  });

export const agentSessionSchema = safeSnapshotSchema(
  agentSessionParsedSchema,
  2 * MAX_AGENT_BUNDLE_BYTES,
);

export const agentTraceLinkSchema = safeSnapshotSchema(
  z
    .object({
      agent_session_id: agentSessionIdSchema,
      bundle_digest: sha256Schema,
      pipeline_task_id: agentTaskIdSchema,
      plan_id: agentPlanIdSchema,
      schema_version: z.literal(1),
      type: z.literal("agent.pipeline-linked"),
    })
    .strict(),
  8 * 1_024,
);

export type AgentContextScopeV1 = z.infer<typeof agentContextScopeSchema>;
export type AgentExactModelSelectionV1 = z.infer<typeof agentExactModelSelectionSchema>;
export type AgentExecutionModelCapability = z.infer<typeof agentExecutionModelCapabilitySchema>;
export type AgentExecutionModelSelectionsV1 = z.infer<typeof agentExecutionModelSelectionsSchema>;
export type AgentGoalRequestV1 = z.infer<typeof agentGoalRequestSchema>;
export type AgentModelOverridesV1 = z.infer<typeof agentModelOverridesV1Schema>;
export type AgentModelOverridesV2 = z.infer<typeof agentModelOverridesV2Schema>;
export type AgentModelOverrides = z.infer<typeof agentModelOverridesSchema>;
export type AgentPlanRequestV2 = z.infer<typeof agentPlanRequestV2Schema>;
export type AgentCitationV1 = z.infer<typeof agentCitationSchema>;
export type AgentToolMetadataV1 = z.infer<typeof agentToolMetadataSchema>;
export type AgentSkillMetadataV1 = z.infer<typeof agentSkillMetadataSchema>;
export type AgentSkillReferenceV1 = z.infer<typeof agentSkillReferenceSchema>;
export type AgentContextItemV1 = z.infer<typeof agentContextItemSchema>;
export type AgentContextV2 = z.infer<typeof agentContextV2Schema>;
export type AgentExecutionRequestJson = z.infer<typeof agentExecutionRequestJsonSchema>;
export type AgentPlanCandidateV2 = z.infer<typeof agentPlanCandidateV2Schema>;
export type AgentPlanBundleV1 = z.infer<typeof agentPlanBundleSchema>;
export type AgentApprovalDecisionV1 = z.infer<typeof agentApprovalDecisionV1Schema>;
export type AgentPublicErrorV1 = z.infer<typeof agentPublicErrorSchema>;
export type AgentResolvedModelPolicyV1 = z.infer<typeof agentResolvedModelPolicyV1Schema>;
export type AgentResolvedModelPolicyV2 = z.infer<typeof agentResolvedModelPolicyV2Schema>;
export type AgentResolvedModelPolicy = z.infer<typeof agentResolvedModelPolicySchema>;
export type AgentSessionStatus = z.infer<typeof agentSessionStatusSchema>;
export type AgentSessionV1 = z.infer<typeof agentSessionSchema>;
export type AgentTraceLinkV1 = z.infer<typeof agentTraceLinkSchema>;

export type AgentPlanningAdmissionV1 = z.infer<typeof agentPlanningAdmissionSchema>;
