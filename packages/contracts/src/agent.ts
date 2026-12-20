import { textReasoningModeSchema } from "@onepix/model-ports/text-reasoning";
import {taskSourceSelectionsSchema,taskSessionIdSchema} from "@onepix/domain";
import {
  planningAttachmentOwnerReferenceSchema,
  planningAttachmentImportFailureSchema,
  planningAttachmentSelectionSchema,
  agentActivityEventSchema,
  agentActivitySnapshotSchema,
  agentCapabilityCatalogSchema,
  agentCapabilityModelIdSchema,
  agentCitationSchema,
  agentContextScopeSchema,
  agentExactModelSelectionSchema,
  agentExecutionModelSelectionsSchema,
  agentGoalRequestSchema,
  agentPlanIdSchema,
  agentPublicErrorSchema,
  agentSessionIdSchema,
  approvalPointSchema,
  budgetPolicySchema,
  MAX_AGENT_GOAL_BYTES,
  MAX_AGENT_SKILLS,
  type AgentExactModelSelectionV1,
} from "@onepix/agent-contracts";
import {
  contractVersionSchema,
  isoDateTimeSchema,
  pipelineReferenceSchema,
  pipelineStageSchema,
  taskIdSchema,
} from "@onepix/domain";
import { providerProfileIdSchema } from "@onepix/model-ports/provider-profile-id";
import { z } from "zod";

import { taskWorkspaceSelectionSchema } from "./project.js";
import { taskCreationDefaultsSchema } from "./task-creation.js";

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
export { MAX_AGENT_GOAL_BYTES };
const publicIdentifierSchema = z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u);
const dottedIdentifierSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const documentLabelSchema = z.string().min(1).refine(
  (value) => new TextEncoder().encode(value).byteLength <= 192,
  "Document labels must not exceed 192 UTF-8 bytes",
).refine(
  (value) => !value.includes("/") && !value.includes("\\") && !value.includes("\u0000"),
  "Document labels must not contain paths",
);

export const agentIpcChannels = {
  activityForTask: "agent:activity-for-task",
  approveAndStart: "agent:approve-and-start",
  cancel: "agent:cancel",
  documentImport: "agent:document-import",
  documentRemove: "agent:document-remove",
  plan: "agent:plan",
  reject: "agent:reject",
  sessionCurrent: "agent:session-current",
  subscribe: "agent:subscribe",
} as const;

export const agentChannelNames = Object.freeze(
  Object.values(agentIpcChannels).sort(),
);

export const agentOwnerTokenSchema = z.string().regex(/^agt_owner_[a-f0-9]{64}$/u);

const availableAgentSchema = z.object({
    available: z.literal(true),
    capability_defaults: agentExecutionModelSelectionsSchema,
    capability_catalog: agentCapabilityCatalogSchema,
    planning_default: agentExactModelSelectionSchema.optional(),
    reasoning_default: textReasoningModeSchema.optional(),
  }).strict().superRefine((availability, context) => {
    const matchesCatalog = (
      selection: AgentExactModelSelectionV1,
      capability: "image" | "speech" | "text" | "transcription" | "video" | "vision",
    ): boolean => availability.capability_catalog.some((entry) =>
      entry.profile_id === selection.profile_id &&
      entry.provider_id === selection.provider_id &&
      entry.model_id === selection.model_id &&
      entry.workflow?.workflow_id === selection.workflow_id &&
      entry.capabilities.includes(capability)
    );
    if (!availability.capability_catalog.some((entry) =>
      entry.capabilities.includes("text") && entry.workflow === undefined
    )) {
      context.addIssue({
        code: "custom",
        message: "Available Agent requires an exact non-workflow Text catalog entry",
        path: ["capability_catalog"],
      });
    }
    if (
      availability.planning_default !== undefined &&
      (
        availability.planning_default.workflow_id !== undefined ||
        !matchesCatalog(availability.planning_default, "text")
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "Agent planning default must exist in the exact non-workflow Text catalog",
        path: ["planning_default"],
      });
    }
    for (const capability of [
      "image",
      "speech",
      "text",
      "transcription",
      "video",
      "vision",
    ] as const) {
      const selection = availability.capability_defaults[capability];
      if (selection !== undefined && !matchesCatalog(selection, capability)) {
        context.addIssue({
          code: "custom",
          message: `Agent ${capability} default must exist in the exact capability catalog`,
          path: ["capability_defaults", capability],
        });
      }
    }
  });

export const agentAvailabilitySchema = z.discriminatedUnion("available", [
  availableAgentSchema,
  z.object({
    available: z.literal(false),
    reason: z.enum([
      "agent_disabled",
      "provider_unavailable",
      "registry_invalid",
      "storage_unavailable",
      "utility_unavailable",
    ]),
  }).strict(),
]);

export const agentGoalRequestIpcSchema = agentGoalRequestSchema.superRefine(
  (request, context) => {
    if(request.source_guidance_context!==undefined)context.addIssue({code:"custom",path:["source_guidance_context"],message:"Planning resource scope is host-owned"});
    if (
      Object.hasOwn(request.constraints, "task_creation_defaults") &&
      !taskCreationDefaultsSchema.safeParse(
        request.constraints.task_creation_defaults,
      ).success
    ) {
      context.addIssue({
        code: "custom",
        message: "Desktop Agent task creation defaults are invalid",
        path: ["constraints", "task_creation_defaults"],
      });
    }
  },
);

export const agentPlanningSubmittedRequestSchema=z.object({task_session_id:taskSessionIdSchema.optional(),request:agentGoalRequestIpcSchema,workspace:taskWorkspaceSelectionSchema}).strict();
export const agentPlanningControlSchema=z.object({owner:planningAttachmentOwnerReferenceSchema.optional(),plan_operation_id:planningAttachmentSelectionSchema.shape.plan_operation_id,receipts:planningAttachmentSelectionSchema.shape.receipts}).strict();
export const agentDocumentImportIpcSchema=z.object({workspace:taskWorkspaceSelectionSchema,task_session_id:taskSessionIdSchema.optional(),operation_id:planningAttachmentSelectionSchema.shape.plan_operation_id,owner:planningAttachmentOwnerReferenceSchema.optional()}).strict();
export const agentPlanRequestIpcSchema=agentPlanningSubmittedRequestSchema.extend({planning:agentPlanningControlSchema.optional()}).strict();
/** Utility transport accepts only Main's immutable admission, never the renderer's control token. */
export const agentPlanRequestHostSchema=agentPlanningSubmittedRequestSchema.extend({host_selection:planningAttachmentSelectionSchema}).strict();

export const agentSessionRequestSchema = z.object({
  agent_session_id: agentSessionIdSchema,
  owner_token: agentOwnerTokenSchema,
}).strict();

const approvalBindingFields = {
  agent_session_id: agentSessionIdSchema,
  approval_id: publicIdentifierSchema,
  budget: budgetPolicySchema,
  bundle_digest: sha256Schema,
  context_digest: sha256Schema,
  owner_token: agentOwnerTokenSchema,
  plan_id: agentPlanIdSchema,
  schema_version: z.literal(1),
};

export const agentApprovalDecisionIpcSchema = z.discriminatedUnion("decision", [
  z.object({ ...approvalBindingFields, decision: z.literal("approved") }).strict(),
  z.object({
    ...approvalBindingFields,
    decision: z.literal("rejected"),
    reason: z.string().min(1).max(1_024),
  }).strict(),
]);

export const agentRejectRequestSchema = z.object({
  ...agentSessionRequestSchema.shape,
  reason: z.string().min(1).max(1_024),
}).strict();

export const agentDocumentRemoveRequestSchema = z.object({
  document_id: publicIdentifierSchema,
}).strict();

export const agentDocumentViewSchema = z.object({
  display_label: documentLabelSchema,
  document_id: publicIdentifierSchema,
  scope: agentContextScopeSchema,
  source_sha256: sha256Schema,
  attachment:z.object({owner:planningAttachmentOwnerReferenceSchema,operation_id:planningAttachmentSelectionSchema.shape.plan_operation_id,receipt_digest:sha256Schema}).strict().optional(),
}).strict();

const agentToolReferenceViewSchema = z.object({
  id: dottedIdentifierSchema,
  version: contractVersionSchema,
}).strict();

const agentSkillReferenceViewSchema = z.object({
  id: publicIdentifierSchema,
  version: contractVersionSchema,
}).strict();

export const agentPlanStepViewSchema = z.object({
  description: z.string().min(1).max(4_096),
  id: dottedIdentifierSchema,
  stage: pipelineStageSchema,
  tools: z.array(agentToolReferenceViewSchema).max(32),
}).strict();

const agentPlanCapabilitySelectionSchema = z.object({
  model_id: agentCapabilityModelIdSchema,
  profile_id: providerProfileIdSchema,
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  purpose: z.enum([
    "analysis",
    "animation",
    "presenter",
    "speech",
    "text",
    "transcription",
    "video",
    "visual",
  ]),
  workflow_id: z.string().regex(/^[a-z][a-z0-9-]{0,127}$/u).optional(),
}).strict();

const agentBatchTopicsSchema = z.array(z.string().superRefine((value, context) => {
  if (value.trim().length === 0) {
    context.addIssue({ code: "custom", message: "Expected non-whitespace text" });
  }
  if ([...value].length > 10_000) {
    context.addIssue({
      code: "custom",
      message: "Expected at most 10000 Unicode code points",
    });
  }
})).min(1).max(100);

const agentPlanExecutionViewSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum([
      "action-transfer",
      "asset-based",
      "asset-preparation",
      "audio-transcription",
      "digital-human",
      "image-to-video",
      "series-production",
      "short-drama",
      "standard",
    ]),
  }).strict(),
  z.object({
    kind: z.literal("batch"),
    topics: agentBatchTopicsSchema,
  }).strict(),
]);

const count=z.number().int().safe().nonnegative();
const episodePlanSchema=z.strictObject({
  episode_id:z.string().optional(), frames:count, estimated_clock:z.boolean(),
  fps:z.strictObject({numerator:count,denominator:count}),
  sources:count,visual_inputs:count,audio_inputs:count,audio_clips:count.optional(),planes:count,speech_calls:count,
  native_shots:z.array(z.string()).max(64),reused_shots:z.array(z.string()).max(64),
  reasons:z.array(z.enum(["clock","sources","audio_inputs","planes","visual_inputs"])).max(5),
  premix:z.array(count).max(128),
  video:z.array(z.strictObject({start_frame:count,end_frame:count,clip_ids:z.array(z.string()).max(64),visual_inputs:count,planes:count})).max(128),
  seams:z.array(z.strictObject({from:z.string(),to:z.string(),frame:count,scene_break:z.boolean()})).max(64),
  blocked:z.literal("production_composition_capacity_unavailable").optional(),
});

export const agentPlanSummarySchema = z.object({
  episode_plans:z.array(episodePlanSchema).max(12).optional(),
  approval_points: z.array(approvalPointSchema).max(32),
  budget: budgetPolicySchema,
  bundle_digest: sha256Schema,
  capability_selections: z.array(agentPlanCapabilitySelectionSchema).max(16)
    .superRefine((selections, context) => {
      const seen = new Set<string>();
      for (const [index, selection] of selections.entries()) {
        const key = JSON.stringify([
          selection.purpose,
          selection.profile_id,
          selection.provider_id,
          selection.model_id,
          selection.workflow_id ?? null,
        ]);
        if (seen.has(key)) {
          context.addIssue({
            code: "custom",
            message: "Planned capability selections must be unique",
            path: [index],
          });
        }
        seen.add(key);
      }
    }),
  capability_requirements: z.array(dottedIdentifierSchema).max(64),
  citations: z.array(agentCitationSchema).max(256),
  context_digest: sha256Schema,
  estimates: z.object({
    approval_points: z.number().int().min(0).max(32),
    cost_microunits: z.number().int().min(0),
    time_ms: z.number().int().min(0),
    tool_calls: z.number().int().min(0).max(256),
  }).strict(),
  execution: agentPlanExecutionViewSchema.optional(),
  output_kinds: z.array(dottedIdentifierSchema).min(1).max(128),
  pipeline: pipelineReferenceSchema,
  plan_id: agentPlanIdSchema,
  skill: agentSkillReferenceViewSchema,
  steps: z.array(agentPlanStepViewSchema).min(1).max(64),
  warnings: z.array(agentPublicErrorSchema).max(32),
}).strict();

export const agentSessionStatusViewSchema = z.enum([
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

const agentGoalViewSchema = z.string().min(1).refine(
  (value) => new TextEncoder().encode(value).byteLength <= MAX_AGENT_GOAL_BYTES,
  `Agent goal must not exceed ${String(MAX_AGENT_GOAL_BYTES)} UTF-8 bytes`,
);

export const agentSessionViewSchema = z.object({
  agent_session_id: agentSessionIdSchema,
  created_at: isoDateTimeSchema,
  error: agentPublicErrorSchema.optional(),
  goal: agentGoalViewSchema.optional(),
  interrupted_from: z.enum(["assembling", "planning", "starting"]).optional(),
  owner_token: agentOwnerTokenSchema,
  pipeline_task_id: taskIdSchema.optional(),
  plan: agentPlanSummarySchema.optional(),
  revision: z.number().int().min(0),
  schema_version: z.literal(1),
  selected_skills: z.array(agentSkillReferenceViewSchema).max(MAX_AGENT_SKILLS).optional(),
  source_guidance:taskSourceSelectionsSchema.optional(),
  status: agentSessionStatusViewSchema,
  updated_at: isoDateTimeSchema,
}).strict().superRefine((session, context) => {
  const selectedSkillIdentities = new Set<string>();
  for (const [index, skill] of (session.selected_skills ?? []).entries()) {
    const identity = `${skill.id}@${skill.version}`;
    if (selectedSkillIdentities.has(identity)) {
      context.addIssue({
        code: "custom",
        message: "Selected Skill references must be unique",
        path: ["selected_skills", index],
      });
    }
    selectedSkillIdentities.add(identity);
  }
  const planRequired = ["awaiting_approval", "rejected", "stale", "starting", "started"]
    .includes(session.status);
  const planForbidden = ["idle", "assembling", "planning"].includes(session.status);
  if (planRequired && session.plan === undefined) {
    context.addIssue({
      code: "custom",
      message: "Session status requires a public plan summary",
      path: ["plan"],
    });
  }
  if (planForbidden && session.plan !== undefined) {
    context.addIssue({
      code: "custom",
      message: "Session status must not expose a plan summary",
      path: ["plan"],
    });
  }
  if ((session.status === "started") !== (session.pipeline_task_id !== undefined)) {
    context.addIssue({
      code: "custom",
      message: "Only a started session exposes its Pipeline task ID",
      path: ["pipeline_task_id"],
    });
  }
  if ((session.status === "failed") !== (session.error !== undefined)) {
    context.addIssue({
      code: "custom",
      message: "Only a failed session exposes a public error",
      path: ["error"],
    });
  }
  if ((session.status === "interrupted") !== (session.interrupted_from !== undefined)) {
    context.addIssue({
      code: "custom",
      message: "Only an interrupted session exposes its previous state",
      path: ["interrupted_from"],
    });
  }
});

export const agentPlanningRecoveryRequestSchema = z.object({
  workspace: taskWorkspaceSelectionSchema,
  task_session_id: taskSessionIdSchema.optional(),
}).strict();
export const agentCurrentSessionRequestSchema = z.object({
  planning: agentPlanningRecoveryRequestSchema.optional(),
}).strict();
export const agentCurrentHostRequestSchema = z.object({
  host_selections: z.array(planningAttachmentSelectionSchema).max(1024),
}).strict().superRefine((request, context) => {
  const seen = new Set<string>();
  for (const selection of request.host_selections) {
    const key = `${selection.owner_id}:${selection.plan_operation_id}`;
    if (seen.has(key)) context.addIssue({ code: "custom", message: "Duplicate original selection" });
    seen.add(key);
  }
});
const originalPlanningStateFields = {
  owner_id: publicIdentifierSchema,
  plan_operation_id: publicIdentifierSchema,
};
export const agentPlanningStateSchema = z.discriminatedUnion("status", [
  z.object({ ...originalPlanningStateFields, status: z.literal("unknown") }).strict(),
  z.object({ ...originalPlanningStateFields, status: z.literal("available"), session: agentSessionViewSchema }).strict(),
]);
export const agentPlanningRecoverySchema = z.object({
  owner: planningAttachmentOwnerReferenceSchema,
  imports: z.array(z.object({
    operation_id: publicIdentifierSchema,
    status: z.enum(["pending", "cancelled", "committed", "failed", "unknown"]),
    failure: planningAttachmentImportFailureSchema.optional(),
    kind: z.enum(["file_picker", "project_file"]).optional(),
    receipt_digest: sha256Schema.optional(),
    document: agentDocumentViewSchema.optional(),
  }).strict().refine(value => (value.status === "committed") === (value.receipt_digest !== undefined),
    "Only committed imports carry receipt proof")
    .refine(value => (value.status === "failed") === (value.failure !== undefined),
      "Only failed imports carry a refusal diagnostic")
    .refine(value => value.document === undefined || value.status === "committed",
      "Only committed imports can be selectable documents")).max(1024),
  plans: z.array(z.discriminatedUnion("status", [
    z.object({plan_operation_id:publicIdentifierSchema,status:z.literal("unknown")}).strict(),
    z.object({plan_operation_id:publicIdentifierSchema,status:z.literal("admitted"),selection:planningAttachmentSelectionSchema}).strict(),
  ])).max(1024),
}).strict();

export const agentCurrentSessionValueSchema = z.object({
  planning_states: z.array(agentPlanningStateSchema).max(1024).optional(),
  planning_recovery: agentPlanningRecoverySchema.optional(),
  activity: z.lazy(() => agentActivitySnapshotViewSchema).optional(),
  availability: agentAvailabilitySchema,
  session: agentSessionViewSchema.nullable(),
}).strict();

export const agentStatusEventSchema = z.object({
  schema_version: z.literal(1),
  sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  session: agentSessionViewSchema,
  timestamp: isoDateTimeSchema,
}).strict();

export const agentActivitySnapshotViewSchema = z.discriminatedUnion("record_status", [
  z.object({
    record_status: z.literal("available"),
    snapshot: agentActivitySnapshotSchema,
  }).strict(),
  z.object({
    agent_session_id: agentSessionIdSchema,
    record_status: z.literal("missing"),
  }).strict(),
  z.object({
    agent_session_id: agentSessionIdSchema,
    record_status: z.literal("unavailable"),
  }).strict(),
]);

export const agentActivityStatusEventSchema = z.object({
  event: agentActivityEventSchema,
  schema_version: z.literal(1),
}).strict();

export const agentActivityRecordStatusEventSchema = z.object({
  activity: z.object({
    agent_session_id: agentSessionIdSchema,
    record_status: z.literal("unavailable"),
  }).strict(),
  schema_version: z.literal(1),
}).strict();

export const agentSubscriptionEventSchema = z.union([
  agentStatusEventSchema,
  agentActivityStatusEventSchema,
  agentActivityRecordStatusEventSchema,
]);

export const agentActivityForTaskRequestSchema = z.object({
  task_id: taskIdSchema,
}).strict();

export const agentDesktopErrorCodeSchema = z.enum([
  "agent_disabled",
  "cancelled",
  "denied",
  "document_invalid",
  "document_not_found",
  "execution_model_unavailable",
  "internal_error",
  "interrupted",
  "invalid_model_output",
  "invalid_request",
  "over_budget",
  "operation_unknown",
  "provider_error",
  "session_not_found",
  "stale_context",
  "storage_error",
  "unavailable",
  "untrusted_sender",
]);

export const agentDesktopErrorSchema = z.object({
  code: agentDesktopErrorCodeSchema,
  retryable: z.boolean(),
}).strict();

export type AgentAvailabilityV1 = z.infer<typeof agentAvailabilitySchema>;
export type AgentActivityForTaskRequestV1 = z.infer<typeof agentActivityForTaskRequestSchema>;
export type AgentActivitySnapshotViewV1 = z.infer<typeof agentActivitySnapshotViewSchema>;
export type AgentActivityRecordStatusEventV1 = z.infer<
  typeof agentActivityRecordStatusEventSchema
>;
export type AgentActivityStatusEventV1 = z.infer<typeof agentActivityStatusEventSchema>;
export type AgentApprovalDecisionV1 = z.infer<typeof agentApprovalDecisionIpcSchema>;
export type AgentApprovalDecisionIpcV1 = z.infer<typeof agentApprovalDecisionIpcSchema>;
export type AgentCurrentSessionValueV1 = z.infer<typeof agentCurrentSessionValueSchema>;
export type AgentCurrentHostRequestV1 = z.infer<typeof agentCurrentHostRequestSchema>;
export type AgentPlanningStateV1 = z.infer<typeof agentPlanningStateSchema>;
export type AgentDesktopErrorV1 = z.infer<typeof agentDesktopErrorSchema>;
export type AgentDocumentRemoveRequestV1 = z.infer<typeof agentDocumentRemoveRequestSchema>;
export type AgentDocumentImportIpcV1=z.infer<typeof agentDocumentImportIpcSchema>;
export type AgentPlanningSubmittedRequestV1=z.infer<typeof agentPlanningSubmittedRequestSchema>;
export type AgentPlanRequestHostV1=z.infer<typeof agentPlanRequestHostSchema>;
export type AgentDocumentViewV1 = z.infer<typeof agentDocumentViewSchema>;
export type AgentGoalRequestV1 = z.infer<typeof agentGoalRequestIpcSchema>;
export type AgentIpcChannel = (typeof agentIpcChannels)[keyof typeof agentIpcChannels];
export type AgentPlanRequestIpcV1 = z.infer<typeof agentPlanRequestIpcSchema>;
export type AgentPlanSummaryV1 = z.infer<typeof agentPlanSummarySchema>;
export type AgentRejectRequestV1 = z.infer<typeof agentRejectRequestSchema>;
export type AgentSessionRequestV1 = z.infer<typeof agentSessionRequestSchema>;
export type AgentSessionViewV1 = z.infer<typeof agentSessionViewSchema>;
export type AgentStatusEventV1 = z.infer<typeof agentStatusEventSchema>;
export type AgentSubscriptionEventV1 = z.infer<typeof agentSubscriptionEventSchema>;

export type AgentCurrentSessionRequestV1 = z.infer<typeof agentCurrentSessionRequestSchema>;
export type AgentPlanningRecoveryV1 = z.infer<typeof agentPlanningRecoverySchema>;
