import { voiceRequestSchema, voiceResponseSchema, conversationPreferencesSchema, researchPreferencesSchema } from "./settings.js";
import { cloudDownloadRequestSchema, cloudDownloadResultSchema } from "./cloud-tasks.js";
import { productionManifestRequestSchema, productionManifestResultSchema } from "./production-manifest.js";
import {materialFileRequestSchema,materialFileValueSchema} from "./materials.js";
import { modelTextSettingsSchema, textReasoningModeSchema, planningVerificationConfigurationsSchema, providerModelTypeAssignmentsSchema } from "@onepix/model-ports";
import {
  providerModelCapabilityProbeRequestV1Schema,
  providerModelCapabilityProbeResultV1Schema,
} from "./provider-model-capabilities.js";
import { workspaceGrantGetSchema, workspaceGrantUpdateSchema, workspaceGrantViewSchema, workspaceFilesChangedSchema } from "./workspace-ui.js";
import { settingsResourceRequestSchema } from "./settings-resources.js";
import { cliSkillDownloadResultSchema, cliSkillInstallResultSchema, cliSkillInstallSchema, cliSkillStatusSchema } from "./cli-skill.js";
import { taskResourceListSchema,taskResourceResolveSchema,taskResourceReadSchema,taskResourceImportSchema,taskResourceRendererResultSchema,taskResourceImportSkillSchema,taskResourceExportSkillSchema,taskResourceImportSkillResultSchema,taskResourceExportSkillResultSchema } from "./task-resources.js";
import { z } from "zod";
import { capabilitySelectionSchema } from "@onepix/application";
import {
  creationAuthorizationSchema,
  taskAgentFileReferenceSchema,
  taskMessageImageTypeSchema,
  pipelineRequestSchema,
  taskSessionIdSchema,
  previewRefSchema,
  renderStyleRecordSchema,
  resourceRefSchema,
  taskDisplayTitleSchema,
  taskIdSchema,
  taskWorkspaceRecordSchema,
  templateBundleRefSchema,
} from "@onepix/domain";
import { renderCanvasSchema } from "@onepix/media";
import {
  adapterIdentitySchema,
  displayNameSchema,
  providerAliasSchema,
  providerCapabilitySchema,
  providerCredentialKindSchema,
  providerDescriptorSchema,
  providerEndpointSchema,
  providerExecutionLimitsSchema,
  providerIdSchema,
  modelDescriptorSchema,
  modelCapabilityStateSchema,
  modelIdSchema,
  providerEditableFieldNameSchema,
  providerManagedToolsSchema,
  providerProfileConfigSchema,
  providerProfileIdSchema,
  providerTemplateIdSchema,
  providerTemplateSchema,
  cloneRendererSafeMetadataValue,
  resultOriginsSchema,
  safeProviderProxySchema,
  workflowIdSchema,
  workflowCatalogEntrySchema,
} from "@onepix/model-ports";

import { providerVoiceCatalogResultSchema } from "./provider-voice-catalog.js";
import {
  searchConnectorCredentialRequestSchema,
  searchConnectorEnabledRequestSchema,
  searchConnectorIdRequestSchema,
  searchConnectorSettingsViewSchema,
  searchConnectorTestResultSchema,
} from "./search-connectors.js";

import { taskActivitySchema } from "./task-activity.js";
import { actionTransferCapabilityEntrySchema } from "./action-transfer.js";
import { imageToVideoCapabilityEntrySchema } from "./image-to-video.js";
import {
  historyDeleteResultSchema,
  historyDetailSchema,
  historyExportResultSchema,
  historyListQuerySchema,
  historyPageSchema,
  taskResourceUsageSchema,
  historyVideoSaveResultSchema,
} from "./history.js";
import {
  batchActivitySchema,
  desktopBatchCreateInputSchema,
} from "./batch.js";
import { updateStatusV1Schema } from "./update.js";
import {
  agentActivityForTaskRequestSchema,
  agentActivitySnapshotViewSchema,
  agentApprovalDecisionIpcSchema,
  agentCurrentSessionValueSchema,
  agentCurrentSessionRequestSchema,
  agentDesktopErrorSchema,
  agentDocumentRemoveRequestSchema,
  agentDocumentViewSchema,
  agentDocumentImportIpcSchema,
  agentIpcChannels,
  agentPlanRequestIpcSchema,
  agentRejectRequestSchema,
  agentSessionRequestSchema,
  agentSessionViewSchema,
  agentSubscriptionEventSchema,
} from "./agent.js";
import {
  projectFileNodeSchema,
  projectFilePageSchema,
  projectFilePreviewSchema,
  projectFolderSelectionSchema,
  projectResourceValueSchema,
  rendererProjectSummarySchema,
  taskWorkspaceSelectionSchema,
  workspaceFileScopeSchema,
} from "./project.js";
import {
  taskSessionApproveRequestSchema,
  taskSessionCreationBudgetExpandRequestSchema,
  taskSessionCreationNewIntentRequestSchema,

  taskSessionCreationPolicyRequestSchema,
  taskSessionCreationContinueRequestSchema,
  taskSessionCreationEditRequestSchema,
  taskSessionCreationUndoRequestSchema,
  taskSessionCreationRedoRequestSchema,
  taskSessionCreationConfirmReviewRequestSchema,
  taskSessionCreationAssessmentRequestSchema,
  taskSessionCreationSeriesAdoptionRequestSchema,

  taskSessionCancelRequestSchema,
  taskSessionCreateAgentRequestSchema,
  taskSessionCreateManualRequestSchema,
  taskSessionDeleteRequestSchema,
  taskSessionDeleteResultSchema,
  taskSessionDesktopErrorSchema,
  taskSessionDetailViewSchema,
  taskSessionGenerateRequestSchema,
  taskSessionGetRequestSchema,
  taskSessionIpcChannels,
  taskSessionListRequestSchema,
  taskSessionPageViewSchema,
  taskSessionRejectRequestSchema,
  taskSessionSendRequestSchema,
  taskSessionSubscribeRequestSchema,
  taskSessionSubscriptionEventSchema,
  taskSessionActivityEventSchema,
  taskSessionUpdateRequestSchema,
} from "./task-session.js";

export { taskIdSchema } from "@onepix/domain";

export const ipcChannels = {
  agentActivityForTask: agentIpcChannels.activityForTask,
  agentApproveAndStart: agentIpcChannels.approveAndStart,
  agentCancel: agentIpcChannels.cancel,
  agentDocumentImport: agentIpcChannels.documentImport,
  agentDocumentRemove: agentIpcChannels.documentRemove,
  agentPlan: agentIpcChannels.plan,
  agentReject: agentIpcChannels.reject,
  agentSessionCurrent: agentIpcChannels.sessionCurrent,
  agentSubscribe: agentIpcChannels.subscribe,
  batchCancel: "batch:cancel",
  batchStart: "batch:start",
  batchSubscribe: "batch:subscribe",
  appOpenRepository: "app:open-repository",
  appCopyVideoScreenshot: "app:copy-video-screenshot",
  cliSkillStatus: "cli-skill:status",
  cliSkillInstall: "cli-skill:install",
  cliSkillDownload: "cli-skill:download",
  healthGet: "health:get",
  historyDeleteTask: "history:delete-task",
  historyExportTask: "history:export-task",
  historyGet: "history:get",
  historyList: "history:list",
  historyRecoverDownload: "history:recover-download",
  historySaveVideo: "history:save-video",
  taskResourcesSettings: "task-resources:settings",
  taskResourcesList: "task-resources:list",
  taskResourcesResolve: "task-resources:resolve",
  taskResourcesRead: "task-resources:read",
  taskResourcesImport: "task-resources:import",
  taskResourcesImportSkill: "task-resources:import-skill",
  taskResourcesExportSkill: "task-resources:export-skill",
  projectCreate: "project:create",
  projectFileAgentReference: "project-files:agent-reference",
  projectFilePreview: "project-files:preview",
  projectFileReference: "project-files:reference",
  projectFileCreationReference: "project-files:creation-reference",
  projectAttachmentCapture: "project-files:attachment-capture",
  projectMessageImageImport: "project-files:message-image-import",
  projectMessageImagePreview: "project-files:message-image-preview",
  workspaceGrantGet: "workspace-grant:get",
  workspaceGrantUpdate: "workspace-grant:update",
  workspaceFilesChanged: "workspace-files:changed",
  projectFilesList: "project-files:list",
  projectFolderOpen: "project-folder:open",
  materialFiles: "materials:files",
  projectList: "project:list",
  projectPickFolder: "project:pick-folder",
  projectRelocate: "project:relocate",
  projectRemove: "project:remove",
  projectRename: "project:rename",
  providerActionTransferCatalog: "provider:action-transfer-catalog",
  providerAgentDefaultSet: "provider:agent-default-set",
  providerCapabilityCatalog: "provider:capability-catalog",
  providerCatalog: "provider:catalog",
  providerCreate: "provider:create",
  providerCredentialSet: "provider:credential-set",
  providerGlobalModelSettingsSet: "provider:global-model-settings-set",
  providerI2vCatalog: "provider:i2v-catalog",
  providerList: "provider:list",
  providerModelCapabilityProbe: "provider:model-capability-probe",
  providerModelRefresh: "provider:model-refresh",
  providerVoiceList: "provider:voice-list",
  providerVoiceRefresh: "provider:voice-refresh",
  providerRemove: "provider:remove",
  providerSetDefault: "provider:set-default",
  providerTemplateList: "provider:template-list",
  providerTest: "provider:test",
  providerUpdate: "provider:update",
  providerWorkflowCatalog: "provider:workflow-catalog",
  providerWorkflowRefresh: "provider:workflow-refresh",
  resourceSelect: "resource:select",
  resourceSelectAssets: "resource:select-assets",
  resourceSelectImages: "resource:select-images",
  searchConnectorGet: "search-connector:get",
  searchConnectorRemoveCredential: "search-connector:remove-credential",
  searchConnectorSetCredential: "search-connector:set-credential",
  searchConnectorSetEnabled: "search-connector:set-enabled",
  searchConnectorSetPrimary: "search-connector:set-primary",
  searchConnectorTest: "search-connector:test",
  voiceInput: "voice:input",
  settingsGet: "settings:get",
  settingsUpdate: "settings:update",
  storageCacheClear: "storage:cache-clear",
  storageCacheStatus: "storage:cache-status",
  taskCancel: "task:cancel",
  taskPrepare: "task:prepare",
  taskResourceUsage: "task:resource-usage",
  taskRename: "task:rename",
  taskResume: "task:resume",
  taskStart: "task:start",
  productionManifest: "production:manifest",
  taskSubscribe: "task:subscribe",
  taskSessionActivity: "task-session:activity",
  taskSessionApprove: taskSessionIpcChannels.approve,
  taskSessionCreationBudgetExpand: taskSessionIpcChannels.creationBudgetExpand,
  taskSessionCreationNewIntent: taskSessionIpcChannels.creationNewIntent,

  taskSessionCreationPolicy: taskSessionIpcChannels.creationPolicy,
  taskSessionCreationContinue: taskSessionIpcChannels.creationContinue,
  taskSessionCreationEdit: taskSessionIpcChannels.creationEdit,
  taskSessionCreationUndo: taskSessionIpcChannels.creationUndo,
  taskSessionCreationRedo: taskSessionIpcChannels.creationRedo,
  taskSessionCreationConfirmReview: taskSessionIpcChannels.creationConfirmReview,
  taskSessionCreationAssessment: taskSessionIpcChannels.creationAssessment,
  taskSessionCreationSeriesAdoption: taskSessionIpcChannels.creationSeriesAdoption,

  taskSessionCancel: taskSessionIpcChannels.cancel,
  taskSessionCreateAgent: taskSessionIpcChannels.createAgent,
  taskSessionCreateManual: taskSessionIpcChannels.createManual,
  taskSessionDelete: taskSessionIpcChannels.delete,
  taskSessionGenerate: taskSessionIpcChannels.generate,
  taskSessionGet: taskSessionIpcChannels.get,
  taskSessionList: taskSessionIpcChannels.list,
  taskSessionReject: taskSessionIpcChannels.reject,
  taskSessionSend: taskSessionIpcChannels.send,
  taskSessionSubscribe: taskSessionIpcChannels.subscribe,
  taskSessionUpdate: taskSessionIpcChannels.update,
  templateList: "template:list",
  templatePreview: "template:preview",
  updatesCheck: "updates:check",
  updatesDismissReminder: "updates:dismiss-reminder",
  updatesDownload: "updates:download",
  updatesGet: "updates:get",
  updatesRestartAndInstall: "updates:restart-and-install",
  updatesStatus: "updates:status",
} as const;

export type IpcChannel = (typeof ipcChannels)[keyof typeof ipcChannels];

const credentialPresenceKeys = new Set(["api_key_configured"]);
const sensitiveKeyParts = [
  "authorization",
  "bearer",
  "cookie",
  "setcookie",
  "apikey",
  "accesskey",
  "privatekey",
  "credential",
  "password",
  "secret",
  "token",
] as const;

export function isSensitiveSettingKey(key: string): boolean {
  if (credentialPresenceKeys.has(key)) {
    return false;
  }
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/gu, "");
  return sensitiveKeyParts.some((part) => normalized.includes(part));
}

function hasSensitiveSettingKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasSensitiveSettingKey);
  }
  if (value === null || typeof value !== "object") {
    return false;
  }
  return Object.entries(value).some(
    ([key, nested]) =>
      isSensitiveSettingKey(key) || hasSensitiveSettingKey(nested),
  );
}

export const ipcErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
  })
  .strict();

const emptyRequestSchema = z.object({}).strict();
const emptyValueSchema = z.object({}).strict();
const taskRequestSchema = z.object({ task_id: taskIdSchema }).strict();
const taskValueSchema = z.object({ task_id: taskIdSchema }).strict();
const expectedRevisionSchema = z.number().int().safe().nonnegative();
const projectIdRequestSchema = z.object({
  project_id: rendererProjectSummarySchema.shape.project_id,
}).strict();
const projectRevisionRequestSchema = projectIdRequestSchema.extend({
  expected_revision: expectedRevisionSchema,
}).strict();
const projectCreateRequestSchema = z.object({
  display_name: rendererProjectSummarySchema.shape.display_name,
  selection_id: projectFolderSelectionSchema.shape.selection_id,
}).strict();
const projectRenameRequestSchema = projectRevisionRequestSchema.extend({
  display_name: rendererProjectSummarySchema.shape.display_name,
}).strict();
const projectFileListRequestSchema = z.object({
  cursor: projectFilePageSchema.shape.cursor,
  node_id: projectFileNodeSchema.shape.node_id.nullable(),
  scope: workspaceFileScopeSchema,
}).strict();
const projectFileRequestSchema = z.object({
  node_id: projectFileNodeSchema.shape.node_id,
  scope: workspaceFileScopeSchema,
}).strict();
const projectFileReferenceRequestSchema = projectFileRequestSchema.extend({
  analysis_selection: capabilitySelectionSchema.optional(),
  purpose: z.enum(["happywan","wan-video","seedance-video","compose"]).optional(),
  task_id: taskIdSchema,
}).strict();
const projectFileCreationReferenceRequestSchema=projectFileRequestSchema.extend({node_id:projectFileNodeSchema.shape.node_id.nullable(),task_session_id:taskSessionIdSchema.optional()}).strict();
const projectFileAgentReferenceRequestSchema = projectFileRequestSchema.extend({
  workspace: taskWorkspaceSelectionSchema,
  task_session_id: taskSessionIdSchema.optional(),
  operation_id: z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/u),
}).strict();
const projectFolderOpenRequestSchema = z.object({
  scope: workspaceFileScopeSchema,
}).strict();
const taskRenameRequestSchema = z.object({
  display_name: taskDisplayTitleSchema,
  task_id: taskIdSchema,
}).strict();
const batchRequestSchema = z.object({ batch_id: taskIdSchema }).strict();
const batchValueSchema = z.object({ batch_id: taskIdSchema }).strict();
const batchStartRequestSchema = z.object({
  task_session_id: taskSessionIdSchema.optional(),
  creation_authorization: creationAuthorizationSchema.optional(),
  input: desktopBatchCreateInputSchema,
  workspace: taskWorkspaceSelectionSchema,
}).strict().refine(value=>value.creation_authorization===undefined||value.task_session_id!==undefined,{message:"Batch budget owner required",path:["task_session_id"]});
const batchEventSchema = z.object({
  activity: batchActivitySchema,
  batch_id: taskIdSchema,
}).strict().superRefine((value, context) => {
  if (value.batch_id !== value.activity.batch_id) {
    context.addIssue({
      code: "custom",
      message: "Batch event ownership must match its activity",
      path: ["activity", "batch_id"],
    });
  }
});
const settingsSchema = z.record(z.string(), z.json()).refine(
  settings => !Object.hasOwn(settings, "beacon_enabled") || typeof settings.beacon_enabled === "boolean",
  { path: ["beacon_enabled"], message: "Temporary video hosting requires a boolean preference" },
);
const settingsUpdateSchema = settingsSchema.superRefine((settings, context) => {
  if (settings.research !== undefined && !researchPreferencesSchema.safeParse(settings.research).success) {
    context.addIssue({code:"custom",message:"Invalid research settings",path:["research"]});
  }
  if (settings.conversation !== undefined && !conversationPreferencesSchema.safeParse(settings.conversation).success) {
    context.addIssue({code:"custom",message:"Invalid conversation settings"});
  }
  if (hasSensitiveSettingKey(settings)) {
    context.addIssue({
      code: "custom",
      message: "Sensitive settings are not accepted",
    });
  }
});
const settingsRequestSchema = z.object({ settings: settingsUpdateSchema }).strict();
const settingsValueSchema = z.object({ settings: settingsSchema }).strict();
const cacheStatusSchema = z.object({
  bytes: z.number().int().safe().nonnegative(),
  entries: z.number().int().safe().nonnegative().max(100_000),
}).strict();
const cacheClearValueSchema = z.object({
  cleared: z.boolean(),
  removed: cacheStatusSchema,
}).strict();
const providerProfileFields = {
  adapter: adapterIdentitySchema,
  alias: providerAliasSchema,
  credential_kind: providerCredentialKindSchema,
  credential_required: z.literal(false).optional(),
  display_name: displayNameSchema,
  enabled: z.boolean(),
  limits: providerExecutionLimitsSchema,
  endpoint: providerEndpointSchema,
  provider_id: providerIdSchema,
  result_origins: resultOriginsSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().safe().positive(),
};

const rendererEditableValueSchema = z.union([
  z.boolean(),
  z.number().int().safe(),
  z.string().max(128),
]).refine((value) => cloneRendererSafeMetadataValue(value) !== undefined, {
  message: "Provider editable value is not Renderer-safe",
});
const rendererEditableConfigSchema = z.record(
  providerEditableFieldNameSchema,
  rendererEditableValueSchema,
).refine((config) => Object.keys(config).length <= 64 &&
  Object.keys(config).every((key) => !isSensitiveSettingKey(key)), {
  message: "Provider editable config is not Renderer-safe",
});
const rendererEditableLimitsSchema = z.object(providerExecutionLimitsSchema.shape)
  .partial()
  .strict();

function refineRendererProviderProfile(
  profile: {
    readonly adapter: { readonly id: string; readonly version: string };
    readonly credential_kind: "none" | "bearer" | "api-key" | "kling-access-secret";
    readonly credential_required?: false | undefined;
    readonly endpoint: {
      readonly kind: "https" | "comfyui-local" | "local-http" | "edge-speech";
    };
    readonly models: readonly {
      readonly adapter: { readonly id: string; readonly version: string };
      readonly provider_id: string;
    }[];
    readonly provider_id: string;
    readonly result_origins: readonly string[];
  },
  context: z.RefinementCtx,
): void {
  if (profile.credential_required === false && profile.credential_kind !== "bearer") {
    context.addIssue({
      code: "custom",
      message: "Only Bearer provider profiles may make credentials optional",
      path: ["credential_required"],
    });
  }
  if (
    (profile.endpoint.kind === "https" && profile.credential_kind === "none") ||
    (profile.endpoint.kind !== "https" &&
      profile.endpoint.kind !== "local-http" && (
      profile.credential_kind !== "none" || profile.result_origins.length !== 0
    )) ||
    (profile.endpoint.kind === "local-http" && profile.result_origins.length !== 0)
  ) {
    context.addIssue({
      code: "custom",
      message: "Provider credential kind must match its endpoint",
      path: ["credential_kind"],
    });
  }
  for (const [index, model] of profile.models.entries()) {
    if (model.provider_id !== profile.provider_id) {
      context.addIssue({
        code: "custom",
        message: "Model provider ID must match its profile",
        path: ["models", index, "provider_id"],
      });
    }
    if (
      model.adapter.id !== profile.adapter.id ||
      model.adapter.version !== profile.adapter.version
    ) {
      context.addIssue({
        code: "custom",
        message: "Model adapter must match its profile",
        path: ["models", index, "adapter"],
      });
    }
  }
}

export const rendererProviderProfileSchema = z.object({
  ...providerProfileFields,
  models: z.array(modelDescriptorSchema.extend({
    planning_capability: modelCapabilityStateSchema.optional(),
    image_probe_state: modelCapabilityStateSchema.optional(),
    planning_verification_key: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
    planning_configurations: planningVerificationConfigurationsSchema.optional(),
  })).max(10_000),
  agent_default: z.object({
    managed_tools: providerManagedToolsSchema.optional(),
    model_id: modelIdSchema,
    profile_id: providerProfileIdSchema,
    provider_id: providerIdSchema,
  }).strict().optional(),
  connection_mode: z.enum(["local-validation", "remote-safe"]).optional(),
  credential_configured: z.boolean(),
  model_catalog_credential_configured: z.boolean().optional(),
  bailian_chat_protocol: z.enum(["openai", "dashscope"]).optional(),
  editable_config: rendererEditableConfigSchema,
  editable_limits: rendererEditableLimitsSchema,
  profile_id: providerProfileIdSchema,
  result_sources: z.object({
    origins: z.array(resultOriginsSchema.element).max(9),
    provider_managed: z.boolean(),
  }).strict().optional(),
}).strict().superRefine((profile, context) => {
  refineRendererProviderProfile(profile, context);
  if (
    profile.enabled &&
    profile.credential_required !== false &&
    (profile.endpoint.kind === "https" ||
      (profile.endpoint.kind === "local-http" && profile.credential_kind !== "none")) &&
    !profile.credential_configured
  ) {
    context.addIssue({
      code: "custom",
      message: "Enabled provider profiles require a configured credential",
      path: ["credential_configured"],
    });
  }
  if (
    profile.credential_kind === "none" &&
    profile.credential_configured
  ) {
    context.addIssue({
      code: "custom",
      message: "Credential-free provider profiles reject configured credentials",
      path: ["credential_configured"],
    });
  }
});

const invalidRendererProviderTemplateInput = Object.freeze({ invalid: true });

function cloneRendererProviderTemplateInput(value: unknown): unknown {
  try {
    return cloneRendererSafeMetadataValue(value) ?? invalidRendererProviderTemplateInput;
  } catch {
    return invalidRendererProviderTemplateInput;
  }
}

/** Catalog-authored templates have no mutable config or credential reference. */
export const rendererProviderTemplateSchema = z.preprocess(
  cloneRendererProviderTemplateInput,
  providerTemplateSchema,
);

const providerProfileIdRequestSchema = z.object({
  profile_id: providerProfileIdSchema,
}).strict();
const providerMutationResultSchema = z.object({
  alias: providerAliasSchema,
  enabled: z.boolean(),
  profile_id: providerProfileIdSchema,
}).strict();
const providerEditableEndpointSchema = z.object({
  origin: z.string().min(1).max(2_048).optional(),
  progress: z.enum(["http", "websocket"]).optional(),
  proxy: safeProviderProxySchema.nullable().optional(),
}).strict().superRefine((value, context) => {
  if (value.origin === undefined && value.progress === undefined && value.proxy === undefined) {
    context.addIssue({
      code: "custom",
      message: "At least one editable endpoint field is required",
    });
  }
});
const providerEditableLimitsSchema = z.object(providerExecutionLimitsSchema.shape)
  .partial()
  .strict()
  .refine((limits) => Object.keys(limits).length > 0, {
    message: "At least one editable provider limit is required",
  });
const providerCreateRequestSchema = z.object({
  alias: providerAliasSchema.optional(),
  config: providerProfileConfigSchema.optional(),
  endpoint: providerEditableEndpointSchema.optional(),
  limits: providerEditableLimitsSchema.optional(),
  model_ids: z.array(z.string().min(1).max(128)).min(1).max(64).optional(),
  model_settings: z.array(modelTextSettingsSchema).min(1).max(64).optional(),
  template_id: providerTemplateIdSchema,
}).strict();
const providerUpdateRequestSchema = z.object({
  alias: providerAliasSchema.optional(),
  config: providerProfileConfigSchema.optional(),
  enabled: z.boolean().optional(),
  endpoint: providerEditableEndpointSchema.optional(),
  limits: providerEditableLimitsSchema.optional(),
  model_ids: z.array(modelIdSchema).max(10_000).optional(),
  model_settings: z.array(modelTextSettingsSchema).min(1).max(10_000).optional(),
  model_types: providerModelTypeAssignmentsSchema.optional(),
  profile_id: providerProfileIdSchema,
}).strict();
const providerSetDefaultRequestSchema = z.object({
  capability: providerCapabilitySchema,
  model_id: z.string().min(1).max(128),
  profile_id: providerProfileIdSchema,
  workflow_id: workflowIdSchema.optional(),
}).strict().superRefine((value, context) => {
  if ((value.capability === "workflow") !== (value.workflow_id !== undefined)) {
    context.addIssue({
      code: "custom",
      message: "Workflow defaults require exactly one workflow identity",
      path: ["workflow_id"],
    });
  }
});
const providerSetDefaultValueSchema = providerSetDefaultRequestSchema.extend({
  provider_id: providerIdSchema,
}).strict();
const providerAgentDefaultSetRequestSchema = z.object({
  managed_tools: providerManagedToolsSchema.optional(),
  model_id: z.string().min(1).max(128),
  profile_id: providerProfileIdSchema,
}).strict();
const providerAgentDefaultSetValueSchema = providerAgentDefaultSetRequestSchema.extend({
  provider_id: providerIdSchema,
}).strict();
const providerGlobalModelSettingsSchema = z.object({
  agent_defaults: z.object({
    reasoning_mode: textReasoningModeSchema.optional(),
    managed_tools: providerManagedToolsSchema.optional(),
    planning: capabilitySelectionSchema.optional(),
  }).strict().superRefine((value, context) => {
    if (value.managed_tools !== undefined && value.planning === undefined) {
      context.addIssue({
        code: "custom",
        message: "Managed tools require an exact Agent planning model",
        path: ["managed_tools"],
      });
    }
  }),
  defaults: z.object({
    image: capabilitySelectionSchema.optional(),
    speech: capabilitySelectionSchema.optional(),
    text: capabilitySelectionSchema.optional(),
    transcription: capabilitySelectionSchema.optional(),
    video: capabilitySelectionSchema.optional(),
    vision: capabilitySelectionSchema.optional(),
    workflow: capabilitySelectionSchema.optional(),
  }).strict(),
}).strict();
const providerCredentialInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bearer"),
    secret: z.string().min(1).max(65_536),
  }).strict(),
  z.object({
    kind: z.literal("api-key"),
    secret: z.string().min(1).max(65_536),
  }).strict(),
  z.object({
    access_key: z.string().min(1).max(256).regex(/^[A-Za-z0-9._~+/=-]+$/u),
    kind: z.literal("kling-access-secret"),
    secret_key: z.string().min(1).max(512).regex(/^[A-Za-z0-9._~+/=-]+$/u),
  }).strict(),
  z.object({
    access_key: z.string().min(1).max(256).regex(/^[A-Za-z0-9._~+/=-]+$/u),
    kind: z.literal("volcengine-access-secret"),
    secret_key: z.string().min(1).max(512).regex(/^[A-Za-z0-9._~+/=-]+$/u),
  }).strict(),
]);
const providerCredentialSetRequestSchema = providerProfileIdRequestSchema.extend({
  credential: providerCredentialInputSchema,
  purpose: z.literal("model-catalog").optional(),
}).strict().superRefine((value, context) => {
  if ((value.purpose === "model-catalog") !== (value.credential.kind === "volcengine-access-secret")) context.addIssue({ code: "custom", path: ["credential"], message: "Catalog signing credentials require the catalog purpose" });
});
const providerConnectionTestValueSchema = z.object({
  mode: z.enum(["local-validation", "remote-safe"]),
  model_id: modelIdSchema.optional(),
  provider_id: providerIdSchema,
}).strict();
const rendererCapabilitySelectionSchema = z.object({
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  workflow_id: workflowIdSchema.optional(),
}).strict();
const rendererSpeechSpeedSchema = z.object({
  default: z.number().finite().min(0.5).max(2),
  maximum: z.number().finite().min(0.5).max(2),
  minimum: z.number().finite().min(0.5).max(2),
}).strict().superRefine((speed, context) => {
  if (speed.minimum > speed.default || speed.default > speed.maximum) {
    context.addIssue({
      code: "custom",
      message: "Default Speech speed must be within the supported range",
      path: ["default"],
    });
  }
});
export const rendererCapabilityCatalogEntrySchema = z.object({
  planning_capability: modelCapabilityStateSchema.optional(),
  supports_structured_json: z.boolean().optional(),
  alias: providerAliasSchema,
  capability: providerCapabilitySchema,
  enabled: z.boolean(),
  model_display_name: z.string().min(1).max(256),
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
  provider_display_name: z.string().min(1).max(256),
  provider_id: providerIdSchema,
  speech_speed: rendererSpeechSpeedSchema.optional(),
  verified: z.boolean(),
  voice_catalog: z.literal("profile-scoped").optional(),
  workflow_display_name: z.string().min(1).max(256).optional(),
  workflow_id: workflowIdSchema.optional(),
}).strict().superRefine((entry, context) => {
  if ((entry.workflow_id === undefined) !== (entry.workflow_display_name === undefined)) {
    context.addIssue({
      code: "custom",
      message: "Workflow identity and display name must appear together",
      path: ["workflow_id"],
    });
  }
  if (
    (entry.voice_catalog !== undefined || entry.speech_speed !== undefined) &&
    (entry.capability !== "speech" || entry.workflow_id !== undefined)
  ) {
    context.addIssue({
      code: "custom",
      message: "Speech authorities are available only for direct Speech entries",
      path: [entry.voice_catalog !== undefined ? "voice_catalog" : "speech_speed"],
    });
  }
});
export const rendererCapabilityCatalogValueSchema = z.object({
  defaults: z.object({
    image: rendererCapabilitySelectionSchema.optional(),
    speech: rendererCapabilitySelectionSchema.optional(),
    text: rendererCapabilitySelectionSchema.optional(),
    transcription: rendererCapabilitySelectionSchema.optional(),
    video: rendererCapabilitySelectionSchema.optional(),
    vision: rendererCapabilitySelectionSchema.optional(),
    workflow: rendererCapabilitySelectionSchema.optional(),
  }).strict(),
  entries: z.array(rendererCapabilityCatalogEntrySchema).max(2_048),
}).strict();
export const workflowAvailabilitySummarySchema = z.object({
  mapping_required: z.number().int().safe().nonnegative(),
  ready: z.number().int().safe().nonnegative(),
  total: z.number().int().safe().nonnegative(),
  unsupported_output: z.number().int().safe().nonnegative(),
}).strict().superRefine((summary, context) => {
  if (
    summary.total !==
      summary.ready + summary.mapping_required + summary.unsupported_output
  ) {
    context.addIssue({
      code: "custom",
      message: "Workflow availability total must equal its parts",
      path: ["total"],
    });
  }
});
const providerWorkflowRefreshValueSchema = z.object({
  profile_id: providerProfileIdSchema,
  workflow_availability: workflowAvailabilitySummarySchema,
}).strict();
const providerModelRefreshValueSchema = z.object({
  models: z.array(modelDescriptorSchema).max(10_000),
  profile_id: providerProfileIdSchema,
  stale: z.literal(false),
}).strict();
const providerVoiceCatalogRequestSchema = z.object({
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
}).strict();
const taskStartRequestSchema = z
  .object({
    creation_authorization: creationAuthorizationSchema.optional(),
    task_session_id: taskSessionIdSchema.optional(),
    input: pipelineRequestSchema,
    task_id: taskIdSchema,
    workspace: taskWorkspaceSelectionSchema,
  })
  .strict();
const resourceSelectRequestSchema = z
  .object({ kind: z.enum(["audio", "image", "video"]), task_id: taskIdSchema, purpose: z.enum(["happywan","wan-video","seedance-video"]).optional() })
  .strict();
const resourceSelectValueSchema = z.union([
  emptyValueSchema,
  z.object({
    display_name: z.string().min(1).max(255),
    resource: resourceRefSchema,
  }).strict(),
]);
const selectedAssetSchema = z.object({
  display_name: z.string().min(1).max(255),
  kind: z.enum(["image", "video"]),
  resource: resourceRefSchema,
}).strict();
const resourceSelectAssetsValueSchema = z.union([
  emptyValueSchema,
  z.object({
    assets: z.array(selectedAssetSchema).min(1).max(16),
  }).strict().superRefine((value, context) => {
    const resourceIds = new Set<string>();
    for (const [index, asset] of value.assets.entries()) {
      if (resourceIds.has(asset.resource.id)) {
        context.addIssue({
          code: "custom",
          message: "Selected asset resources must be unique",
          path: ["assets", index, "resource", "id"],
        });
      }
      resourceIds.add(asset.resource.id);
    }
  }),
]);
const selectedImageSchema = z.object({
  display_name: z.string().min(1).max(255),
  resource: resourceRefSchema,
}).strict();
const resourceSelectImagesValueSchema = z.union([
  emptyValueSchema,
  z.object({
    images: z.array(selectedImageSchema).min(1).max(16),
  }).strict().superRefine((value, context) => {
    const resourceIds = new Set<string>();
    for (const [index, image] of value.images.entries()) {
      if (resourceIds.has(image.resource.id)) {
        context.addIssue({
          code: "custom",
          message: "Selected image resources must be unique",
          path: ["images", index, "resource", "id"],
        });
      }
      resourceIds.add(image.resource.id);
    }
  }),
]);
const taskEventSchema = z
  .object({
    event: taskActivitySchema,
    task_id: taskIdSchema,
  })
  .strict();
const templateParameterScalarSchema = z.union([
  z.boolean(),
  z.number().finite(),
  z.string(),
]);
const stringParameterSchema = z
  .object({
    default: z.string().optional(),
    enum: z.array(z.string()).nonempty().optional(),
    type: z.literal("string"),
  })
  .strict();
const booleanParameterSchema = z
  .object({
    default: z.boolean().optional(),
    enum: z.array(z.boolean()).nonempty().optional(),
    type: z.literal("boolean"),
  })
  .strict();
const numericParameterFields = {
  maximum: z.number().finite().optional(),
  minimum: z.number().finite().optional(),
};
const numberParameterSchema = z
  .object({
    default: z.number().finite().optional(),
    enum: z.array(z.number().finite()).nonempty().optional(),
    ...numericParameterFields,
    type: z.literal("number"),
  })
  .strict();
const integerParameterSchema = z
  .object({
    default: z.number().int().optional(),
    enum: z.array(z.number().int()).nonempty().optional(),
    ...numericParameterFields,
    type: z.literal("integer"),
  })
  .strict();

export const templateParameterSummarySchema = z
  .discriminatedUnion("type", [
    booleanParameterSchema,
    integerParameterSchema,
    numberParameterSchema,
    stringParameterSchema,
  ])
  .superRefine((schema, context) => {
    if (
      "minimum" in schema &&
      schema.minimum !== undefined &&
      schema.maximum !== undefined &&
      schema.minimum > schema.maximum
    ) {
      context.addIssue({
        code: "custom",
        message: "minimum must not exceed maximum",
        path: ["minimum"],
      });
    }
    if (
      schema.default !== undefined &&
      schema.enum !== undefined &&
      !schema.enum.some((candidate) => Object.is(candidate, schema.default))
    ) {
      context.addIssue({
        code: "custom",
        message: "default must be an enum value",
        path: ["default"],
      });
    }
    if ("minimum" in schema) {
      const candidates = [
        ...(schema.default === undefined
          ? []
          : [{ path: ["default"], value: schema.default }]),
        ...(schema.enum ?? []).map((value, index) => ({
          path: ["enum", index],
          value,
        })),
      ];
      for (const candidate of candidates) {
        if (
          (schema.minimum !== undefined && candidate.value < schema.minimum) ||
          (schema.maximum !== undefined && candidate.value > schema.maximum)
        ) {
          context.addIssue({
            code: "custom",
            message: "numeric value must respect minimum and maximum",
            path: candidate.path,
          });
        }
      }
    }
    if (
      schema.type === "integer" &&
      Math.ceil(schema.minimum ?? Number.NEGATIVE_INFINITY) >
        Math.floor(schema.maximum ?? Number.POSITIVE_INFINITY)
    ) {
      context.addIssue({
        code: "custom",
        message: "integer bounds must contain at least one value",
        path: ["minimum"],
      });
    }
  });

export const templateSummarySchema = z
  .object({
    agentMetadata: z
      .object({
        compatibleInputs: z.array(z.enum(["image", "video"])),
        summary: z.string().min(1),
        tags: z.array(z.string().min(1)),
        visualTraits: z.array(z.string().min(1)),
      })
      .strict(),
    canvas: renderCanvasSchema.safeExtend({ dpr: z.literal(1) }),
    category: z.enum(["static", "image", "video"]),
    ...templateBundleRefSchema.shape,
    displayName: z.string().min(1),
    hidden: z.boolean(),
    parameters: z.record(z.string().min(1), templateParameterSummarySchema),
  })
  .strict();

export const renderStyleCatalogSchema = z.object({
  builtins: z.array(templateSummarySchema).max(500),
  managed: z.array(renderStyleRecordSchema).max(500),
}).strict();

const templateBundleIdentityIpcSchema = z
  .object({ ...templateBundleRefSchema.shape })
  .strict();

export const templatePreviewRequestSchema = z
  .object({
    bundle: templateBundleIdentityIpcSchema,
    parameters: z.record(z.string(), templateParameterScalarSchema),
    resources: z.record(z.string(), resourceRefSchema),
  })
  .strict();

const responseSchemaWithError = <Value extends z.ZodType, ErrorSchema extends z.ZodType>(
  value: Value,
  error: ErrorSchema,
) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }).strict(),
    z.object({ error, ok: z.literal(false) }).strict(),
  ]);

const responseSchema = <Value extends z.ZodType>(value: Value) =>
  responseSchemaWithError(value, ipcErrorSchema);

const taskSessionDetailResponseSchema: z.ZodType<
  {ok:true;value:z.output<typeof taskSessionDetailViewSchema>}|{ok:false;error:z.output<typeof taskSessionDesktopErrorSchema>},
  {ok:true;value:z.input<typeof taskSessionDetailViewSchema>}|{ok:false;error:z.input<typeof taskSessionDesktopErrorSchema>}
> = responseSchemaWithError(taskSessionDetailViewSchema, taskSessionDesktopErrorSchema);

const taskSessionContract = {
  [ipcChannels.taskSessionCreationPolicy]: {
    request: taskSessionCreationPolicyRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreationContinue]: {
    request: taskSessionCreationContinueRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreationEdit]: {
    request: taskSessionCreationEditRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreationUndo]: {
    request: taskSessionCreationUndoRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreationRedo]: {
    request: taskSessionCreationRedoRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreationAssessment]: {request:taskSessionCreationAssessmentRequestSchema,response:taskSessionDetailResponseSchema},
  [ipcChannels.taskSessionCreationSeriesAdoption]: {request:taskSessionCreationSeriesAdoptionRequestSchema,response:taskSessionDetailResponseSchema},
  [ipcChannels.taskSessionCreationConfirmReview]: {
    request: taskSessionCreationConfirmReviewRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreationBudgetExpand]: {
    request: taskSessionCreationBudgetExpandRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreationNewIntent]: {
    request: taskSessionCreationNewIntentRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionApprove]: {
    request: taskSessionApproveRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCancel]: {
    request: taskSessionCancelRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreateAgent]: {
    request: taskSessionCreateAgentRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionCreateManual]: {
    request: taskSessionCreateManualRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionDelete]: {
    request: taskSessionDeleteRequestSchema,
    response: responseSchemaWithError(taskSessionDeleteResultSchema, taskSessionDesktopErrorSchema),
  },
  [ipcChannels.taskSessionGenerate]: {
    request: taskSessionGenerateRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionGet]: {
    request: taskSessionGetRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionList]: {
    request: taskSessionListRequestSchema,
    response: responseSchemaWithError(taskSessionPageViewSchema, taskSessionDesktopErrorSchema),
  },
  [ipcChannels.taskSessionReject]: {
    request: taskSessionRejectRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionSend]: {
    request: taskSessionSendRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionSubscribe]: {
    event: taskSessionSubscriptionEventSchema,
    request: taskSessionSubscribeRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
  [ipcChannels.taskSessionUpdate]: {
    request: taskSessionUpdateRequestSchema,
    response: taskSessionDetailResponseSchema,
  },
} as const;

const agentIpcContract = {
  [ipcChannels.agentActivityForTask]: {
    request: agentActivityForTaskRequestSchema,
    response: responseSchemaWithError(
      agentActivitySnapshotViewSchema.nullable(),
      agentDesktopErrorSchema,
    ),
  },
  [ipcChannels.agentApproveAndStart]: {
    request: agentApprovalDecisionIpcSchema,
    response: responseSchemaWithError(agentSessionViewSchema, agentDesktopErrorSchema),
  },
  [ipcChannels.agentCancel]: {
    request: agentSessionRequestSchema,
    response: responseSchemaWithError(agentSessionViewSchema, agentDesktopErrorSchema),
  },
  [ipcChannels.agentDocumentImport]: {
    request: agentDocumentImportIpcSchema,
    response: responseSchemaWithError(agentDocumentViewSchema, agentDesktopErrorSchema),
  },
  [ipcChannels.agentDocumentRemove]: {
    request: agentDocumentRemoveRequestSchema,
    response: responseSchemaWithError(emptyValueSchema, agentDesktopErrorSchema),
  },
  [ipcChannels.agentPlan]: {
    request: agentPlanRequestIpcSchema,
    response: responseSchemaWithError(agentSessionViewSchema, agentDesktopErrorSchema),
  },
  [ipcChannels.agentReject]: {
    request: agentRejectRequestSchema,
    response: responseSchemaWithError(agentSessionViewSchema, agentDesktopErrorSchema),
  },
  [ipcChannels.agentSessionCurrent]: {
    request: agentCurrentSessionRequestSchema,
    response: responseSchemaWithError(agentCurrentSessionValueSchema, agentDesktopErrorSchema),
  },
  [ipcChannels.agentSubscribe]: {
    event: agentSubscriptionEventSchema,
    request: agentSessionRequestSchema,
    response: responseSchemaWithError(agentSessionViewSchema, agentDesktopErrorSchema),
  },
} as const;

const coreIpcContract = {
  [ipcChannels.batchCancel]: {
    request: batchRequestSchema,
    response: responseSchema(batchValueSchema),
  },
  [ipcChannels.batchStart]: {
    request: batchStartRequestSchema,
    response: responseSchema(batchValueSchema),
  },
  [ipcChannels.batchSubscribe]: {
    event: batchEventSchema,
    request: batchRequestSchema,
    response: responseSchema(batchValueSchema),
  },
  [ipcChannels.appOpenRepository]: {
    request: emptyRequestSchema,
    response: responseSchema(emptyValueSchema),
  },
  [ipcChannels.appCopyVideoScreenshot]: {
    request: z.object({ png_base64: z.string().min(4).max(12 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }).strict(),
    response: responseSchema(emptyValueSchema),
  },
  [ipcChannels.cliSkillStatus]: { request: emptyRequestSchema, response: responseSchema(cliSkillStatusSchema) },
  [ipcChannels.cliSkillInstall]: { request: cliSkillInstallSchema, response: responseSchema(cliSkillInstallResultSchema) },
  [ipcChannels.cliSkillDownload]: { request: emptyRequestSchema, response: responseSchema(cliSkillDownloadResultSchema) },
  [ipcChannels.healthGet]: {
    request: emptyRequestSchema,
    response: responseSchema(emptyValueSchema),
  },
  [ipcChannels.historyDeleteTask]: {
    request: taskRequestSchema,
    response: responseSchema(historyDeleteResultSchema),
  },
  [ipcChannels.historyExportTask]: {
    request: taskRequestSchema,
    response: responseSchema(historyExportResultSchema),
  },
  [ipcChannels.historyGet]: {
    request: taskRequestSchema,
    response: responseSchema(historyDetailSchema),
  },
  [ipcChannels.historyList]: {
    request: z.object({ query: historyListQuerySchema }).strict(),
    response: responseSchema(historyPageSchema),
  },
  [ipcChannels.historyRecoverDownload]: {
    request: cloudDownloadRequestSchema,
    response: responseSchema(cloudDownloadResultSchema),
  },
  [ipcChannels.historySaveVideo]: {
    request: taskRequestSchema,
    response: responseSchema(historyVideoSaveResultSchema),
  },
  [ipcChannels.taskResourcesSettings]: { request:settingsResourceRequestSchema,response:responseSchema(taskResourceRendererResultSchema) },
  [ipcChannels.taskResourcesList]: { request:taskResourceListSchema,response:responseSchema(taskResourceRendererResultSchema) },
  [ipcChannels.taskResourcesResolve]: { request:taskResourceResolveSchema,response:responseSchema(taskResourceRendererResultSchema) },
  [ipcChannels.taskResourcesRead]: { request:taskResourceReadSchema,response:responseSchema(taskResourceRendererResultSchema) },
  [ipcChannels.taskResourcesImport]: { request:taskResourceImportSchema,response:responseSchema(taskResourceRendererResultSchema) },
  [ipcChannels.taskResourcesImportSkill]: { request:taskResourceImportSkillSchema,response:responseSchema(taskResourceImportSkillResultSchema) },
  [ipcChannels.taskResourcesExportSkill]: { request:taskResourceExportSkillSchema,response:responseSchema(taskResourceExportSkillResultSchema) },
  [ipcChannels.projectCreate]: {
    request: projectCreateRequestSchema,
    response: responseSchema(rendererProjectSummarySchema),
  },
  [ipcChannels.projectFileAgentReference]: {
    request: projectFileAgentReferenceRequestSchema,
    response: responseSchema(agentDocumentViewSchema),
  },
  [ipcChannels.projectFilePreview]: {
    request: projectFileRequestSchema.extend({ view: z.literal("browser").optional() }).strict(),
    response: responseSchema(z.union([
      projectFilePreviewSchema,
      z.object({ schema_version: z.literal(1), kind: z.literal("browser") }).strict(),
    ])),
  },
  [ipcChannels.projectFileReference]: {
    request: projectFileReferenceRequestSchema,
    response: responseSchema(projectResourceValueSchema),
  },
  [ipcChannels.projectFileCreationReference]: {request:projectFileCreationReferenceRequestSchema,response:responseSchema(taskAgentFileReferenceSchema)},
  [ipcChannels.projectAttachmentCapture]: {
    request: z.object({
      scope: workspaceFileScopeSchema,
      task_session_id: taskSessionIdSchema.optional(),
      source: z.discriminatedUnion("kind", [
        // Only the isolated preload resolves the path of a user-provided File.
        z.object({kind:z.literal("local"),absolute_path:z.string().min(1).max(32768).refine(p=>!p.includes("\0"))}).strict(),
        z.object({
          kind:z.literal("clipboard"),
          name:z.string().min(1).max(255).refine(name=>!name.startsWith(".") && !/[/\\:\u0000-\u001f\u007f]/u.test(name)),
          bytes:z.instanceof(Uint8Array).refine(b=>b.byteLength>0 && b.byteLength<=16*1024*1024),
        }).strict(),
      ]),
    }).strict(),
    response: responseSchema(z.discriminatedUnion("status", [
      z.object({status:z.literal("ready"),reference:taskAgentFileReferenceSchema}).strict(),
      z.object({status:z.literal("rejected"),reason:z.enum(["attachment_unsupported","attachment_too_large",
        "attachment_external_directory","attachment_document_failed","attachment_unreadable"])}).strict(),
    ])),
  },
  [ipcChannels.projectMessageImageImport]: {
    request: z.object({task_session_id:taskSessionIdSchema,media_type:taskMessageImageTypeSchema,base64:z.string().min(4).max(12*1024*1024),display_name:z.string().min(1).max(255).optional()}).strict(),
    response: responseSchema(taskAgentFileReferenceSchema),
  },
  [ipcChannels.projectMessageImagePreview]: {
    request: z.object({task_session_id:taskSessionIdSchema,reference:taskAgentFileReferenceSchema}).strict(),
    response: responseSchema(z.object({media_type:taskMessageImageTypeSchema,base64:z.string().min(4).max(12*1024*1024)}).strict()),
  },
  [ipcChannels.workspaceGrantGet]: { request: workspaceGrantGetSchema, response: responseSchema(workspaceGrantViewSchema) },
  [ipcChannels.workspaceGrantUpdate]: { request: workspaceGrantUpdateSchema, response: responseSchema(workspaceGrantViewSchema) },
  [ipcChannels.workspaceFilesChanged]: { request: emptyRequestSchema, response: responseSchema(emptyValueSchema), event: workspaceFilesChangedSchema },
  [ipcChannels.taskSessionActivity]: { request: emptyRequestSchema, response: responseSchema(emptyValueSchema), event: taskSessionActivityEventSchema },
  [ipcChannels.projectFilesList]: {
    request: projectFileListRequestSchema,
    response: responseSchema(projectFilePageSchema),
  },
  [ipcChannels.materialFiles]: {request:materialFileRequestSchema,response:responseSchema(materialFileValueSchema)},
  [ipcChannels.projectFolderOpen]: {
    request: projectFolderOpenRequestSchema,
    response: responseSchema(emptyValueSchema),
  },
  [ipcChannels.projectList]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({ projects: z.array(rendererProjectSummarySchema).max(500) }).strict(),
    ),
  },
  [ipcChannels.projectPickFolder]: {
    request: emptyRequestSchema,
    response: responseSchema(z.union([projectFolderSelectionSchema, emptyValueSchema])),
  },
  [ipcChannels.projectRelocate]: {
    request: projectRevisionRequestSchema,
    response: responseSchema(z.union([rendererProjectSummarySchema, emptyValueSchema])),
  },
  [ipcChannels.projectRemove]: {
    request: projectRevisionRequestSchema,
    response: responseSchema(z.object({ removed: z.boolean() }).strict()),
  },
  [ipcChannels.projectRename]: {
    request: projectRenameRequestSchema,
    response: responseSchema(rendererProjectSummarySchema),
  },
  [ipcChannels.providerActionTransferCatalog]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({
        capabilities: z.array(actionTransferCapabilityEntrySchema).max(256),
      }).strict(),
    ),
  },
  [ipcChannels.providerAgentDefaultSet]: {
    request: providerAgentDefaultSetRequestSchema,
    response: responseSchema(providerAgentDefaultSetValueSchema),
  },
  [ipcChannels.providerCapabilityCatalog]: {
    request: emptyRequestSchema,
    response: responseSchema(rendererCapabilityCatalogValueSchema),
  },
  [ipcChannels.providerCatalog]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({ providers: z.array(providerDescriptorSchema) }).strict(),
    ),
  },
  [ipcChannels.providerCreate]: {
    request: providerCreateRequestSchema,
    response: responseSchema(providerMutationResultSchema),
  },
  [ipcChannels.providerCredentialSet]: {
    request: providerCredentialSetRequestSchema,
    response: responseSchema(
      z.object({ credential_configured: z.literal(true) }).strict(),
    ),
  },
  [ipcChannels.providerGlobalModelSettingsSet]: {
    request: providerGlobalModelSettingsSchema,
    response: responseSchema(providerGlobalModelSettingsSchema),
  },
  [ipcChannels.providerI2vCatalog]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({
        capabilities: z.array(imageToVideoCapabilityEntrySchema).max(256),
      }).strict(),
    ),
  },
  [ipcChannels.providerList]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({
        global_model_settings: providerGlobalModelSettingsSchema,
        profiles: z.array(rendererProviderProfileSchema),
      }).strict(),
    ),
  },
  [ipcChannels.providerModelCapabilityProbe]: {
    request: providerModelCapabilityProbeRequestV1Schema,
    response: responseSchema(providerModelCapabilityProbeResultV1Schema),
  },
  [ipcChannels.providerModelRefresh]: {
    request: providerProfileIdRequestSchema,
    response: responseSchema(providerModelRefreshValueSchema),
  },
  [ipcChannels.providerVoiceList]: {
    request: providerVoiceCatalogRequestSchema,
    response: responseSchema(providerVoiceCatalogResultSchema),
  },
  [ipcChannels.providerVoiceRefresh]: {
    request: providerVoiceCatalogRequestSchema,
    response: responseSchema(providerVoiceCatalogResultSchema),
  },
  [ipcChannels.providerRemove]: {
    request: providerProfileIdRequestSchema,
    response: responseSchema(providerProfileIdRequestSchema),
  },
  [ipcChannels.providerSetDefault]: {
    request: providerSetDefaultRequestSchema,
    response: responseSchema(providerSetDefaultValueSchema),
  },
  [ipcChannels.providerTemplateList]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({ templates: z.array(rendererProviderTemplateSchema) }).strict(),
    ),
  },
  [ipcChannels.providerTest]: {
    request: providerProfileIdRequestSchema,
    response: responseSchema(providerConnectionTestValueSchema),
  },
  [ipcChannels.providerUpdate]: {
    request: providerUpdateRequestSchema,
    response: responseSchema(providerMutationResultSchema),
  },
  [ipcChannels.providerWorkflowCatalog]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({ workflows: z.array(workflowCatalogEntrySchema) }).strict(),
    ),
  },
  [ipcChannels.providerWorkflowRefresh]: {
    request: providerProfileIdRequestSchema,
    response: responseSchema(providerWorkflowRefreshValueSchema),
  },
  [ipcChannels.resourceSelect]: {
    request: resourceSelectRequestSchema,
    response: responseSchema(resourceSelectValueSchema),
  },
  [ipcChannels.resourceSelectAssets]: {
    request: taskRequestSchema.extend({ analysis_selection: capabilitySelectionSchema.optional() }),
    response: responseSchema(resourceSelectAssetsValueSchema),
  },
  [ipcChannels.resourceSelectImages]: {
    request: taskRequestSchema,
    response: responseSchema(resourceSelectImagesValueSchema),
  },
  [ipcChannels.searchConnectorGet]: {
    request: emptyRequestSchema,
    response: responseSchema(searchConnectorSettingsViewSchema),
  },
  [ipcChannels.searchConnectorRemoveCredential]: {
    request: searchConnectorIdRequestSchema,
    response: responseSchema(searchConnectorSettingsViewSchema),
  },
  [ipcChannels.searchConnectorSetCredential]: {
    request: searchConnectorCredentialRequestSchema,
    response: responseSchema(searchConnectorSettingsViewSchema),
  },
  [ipcChannels.searchConnectorSetEnabled]: {
    request: searchConnectorEnabledRequestSchema,
    response: responseSchema(searchConnectorSettingsViewSchema),
  },
  [ipcChannels.searchConnectorSetPrimary]: {
    request: searchConnectorIdRequestSchema,
    response: responseSchema(searchConnectorSettingsViewSchema),
  },
  [ipcChannels.searchConnectorTest]: {
    request: searchConnectorIdRequestSchema,
    response: responseSchema(searchConnectorTestResultSchema),
  },
  [ipcChannels.voiceInput]: {request:voiceRequestSchema,response:responseSchema(voiceResponseSchema)},
  [ipcChannels.settingsGet]: {
    request: emptyRequestSchema,
    response: responseSchema(settingsValueSchema),
  },
  [ipcChannels.settingsUpdate]: {
    request: settingsRequestSchema,
    response: responseSchema(settingsValueSchema),
  },
  [ipcChannels.storageCacheClear]: {
    request: emptyRequestSchema,
    response: responseSchema(cacheClearValueSchema),
  },
  [ipcChannels.storageCacheStatus]: {
    request: emptyRequestSchema,
    response: responseSchema(cacheStatusSchema),
  },
  [ipcChannels.taskCancel]: {
    request: taskRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.taskPrepare]: {
    request: emptyRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.taskResourceUsage]: {
    request: taskRequestSchema,
    response: responseSchema(taskResourceUsageSchema),
  },
  [ipcChannels.taskRename]: {
    request: taskRenameRequestSchema,
    response: responseSchema(taskWorkspaceRecordSchema),
  },
  [ipcChannels.taskResume]: {
    request: taskRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.taskStart]: {
    request: taskStartRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.productionManifest]: {
    request: productionManifestRequestSchema,
    response: responseSchema(productionManifestResultSchema),
  },
  [ipcChannels.taskSubscribe]: {
    event: taskEventSchema,
    request: taskRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.templateList]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({ templates: z.array(templateSummarySchema) }).strict(),
    ),
  },
  [ipcChannels.templatePreview]: {
    request: templatePreviewRequestSchema,
    response: responseSchema(z.object({ preview: previewRefSchema }).strict()),
  },
} as const;

const updateIpcContract = {
  [ipcChannels.updatesCheck]: {
    request: emptyRequestSchema,
    response: responseSchema(updateStatusV1Schema),
  },
  [ipcChannels.updatesDismissReminder]: {
    request: emptyRequestSchema,
    response: responseSchema(updateStatusV1Schema),
  },
  [ipcChannels.updatesDownload]: {
    request: emptyRequestSchema,
    response: responseSchema(updateStatusV1Schema),
  },
  [ipcChannels.updatesGet]: {
    request: emptyRequestSchema,
    response: responseSchema(updateStatusV1Schema),
  },
  [ipcChannels.updatesRestartAndInstall]: {
    request: emptyRequestSchema,
    response: responseSchema(updateStatusV1Schema),
  },
  [ipcChannels.updatesStatus]: {
    event: updateStatusV1Schema,
    request: emptyRequestSchema,
    response: responseSchema(updateStatusV1Schema),
  },
} as const;

export const ipcContract: typeof agentIpcContract & typeof coreIpcContract & typeof taskSessionContract & typeof updateIpcContract = {
  ...agentIpcContract, ...coreIpcContract, ...taskSessionContract, ...updateIpcContract,
};

export type IpcRequest<C extends IpcChannel> = z.infer<
  (typeof ipcContract)[C]["request"]
>;
export type IpcResponse<C extends IpcChannel> = z.infer<
  (typeof ipcContract)[C]["response"]
>;
export type TemplateParameterSummary = z.infer<
  typeof templateParameterSummarySchema
>;
export type TemplateSummary = z.infer<typeof templateSummarySchema>;
export type RenderStyleCatalogV2 = z.infer<typeof renderStyleCatalogSchema>;
export type RendererProviderProfile = z.infer<
  typeof rendererProviderProfileSchema
>;
export type RendererProviderTemplate = z.infer<
  typeof rendererProviderTemplateSchema
>;
export type RendererCapabilityCatalogEntry = z.infer<
  typeof rendererCapabilityCatalogEntrySchema
>;
export type RendererCapabilityCatalog = z.infer<
  typeof rendererCapabilityCatalogValueSchema
>;
export type ProviderCredentialInput = z.infer<
  typeof providerCredentialInputSchema
>;
export type ProviderGlobalModelSettings = z.infer<
  typeof providerGlobalModelSettingsSchema
>;
export type WorkflowAvailabilitySummary = z.infer<
  typeof workflowAvailabilitySummarySchema
>;
