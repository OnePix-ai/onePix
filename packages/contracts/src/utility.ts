import type { TextExecutionConfigV1 } from "@onepix/model-ports";
import {
  providerModelCapabilityProbeRequestV1Schema,
  providerModelCapabilityProbeResultV1Schema,
  type ProviderModelCapabilityProbeResultV1,
} from "./provider-model-capabilities.js";
import { z } from "zod";
import { taskResourceUtilityCommandSchema,taskResourceUtilityEventSchema } from "./task-resources.js";
import {
  creationAuthorizationSchema,
  onePixErrorRecordSchema,
  pipelineRequestSchema,
  taskSessionIdSchema,
  taskEventRecordSchema,
} from "@onepix/domain";
import {
  providerConfigSnapshotSchema,
  credentialRefSchema,
  modelDescriptorSchema,
  modelIdSchema,
  providerProfileIdSchema,
  providerSnapshotIdSchema,
  voiceCatalogSchema,
  workflowCatalogEntrySchema,
  type ProviderConfigSnapshot,
  type ModelDescriptor,
  type CredentialRef,
  type ProviderProfileId,
  type ProviderSnapshotId,
  type WorkflowCatalogEntry,
} from "@onepix/model-ports";

import {
  ipcErrorSchema,
  taskIdSchema,
  workflowAvailabilitySummarySchema,
  type WorkflowAvailabilitySummary,
} from "./ipc.js";
import {
  actionTransferCapabilityEntrySchema,
  type ActionTransferCapabilityEntry,
} from "./action-transfer.js";
import {
  imageToVideoCapabilityEntrySchema,
  type ImageToVideoCapabilityEntry,
} from "./image-to-video.js";
import {
  previewCompletedPayloadSchema,
  previewCreateInputSchema,
  renderCorrelationIdSchema,
  renderRequestedPayloadSchema,
  renderRequestIdSchema,
} from "./render-bridge.js";
import {
  historyDeleteCommandSchema,
  historyDeletedEventSchema,
  historyExportCommandSchema,
  historyExportedEventSchema,
  historyFailedEventSchema,
  historyGetCommandSchema,
  historyGotEventSchema,
  historyListCommandSchema,
  historyListedEventSchema,
  historyRecoverDownloadCommandSchema,
  historyVideoSaveCommandSchema,
  historyDownloadRecoveredEventSchema,
  historyVideoSavedEventSchema,
} from "./history-utility.js";
import {
  batchActivitySchema,
  desktopBatchCreateInputSchema,
} from "./batch.js";
import {
  agentActivityForTaskRequestSchema,
  agentActivityRecordStatusEventSchema,
  agentActivitySnapshotViewSchema,
  agentActivityStatusEventSchema,
  agentApprovalDecisionIpcSchema,
  agentAvailabilitySchema,
  agentCurrentSessionValueSchema,
  agentCurrentHostRequestSchema,
  agentDesktopErrorSchema,
  agentDocumentRemoveRequestSchema,
  agentPlanRequestHostSchema,
  agentRejectRequestSchema,
  agentSessionRequestSchema,
  agentStatusEventSchema,
} from "./agent.js";
import type { ProviderVoiceCatalogResult } from "./provider-voice-catalog.js";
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
  taskSessionGenerateHostRequestSchema,
  taskSessionGetRequestSchema,
  taskSessionListRequestSchema,
  taskSessionPageViewSchema,
  taskSessionRejectRequestSchema,
  taskSessionSendRequestSchema,
  taskSessionSubscriptionEventSchema,
  taskSessionUpdateRequestSchema,
} from "./task-session.js";

export const utilityStartupRequestId = "utility_startup";
export const preparedProviderRegistryIdSchema = z.string().regex(
  /^provider_prepared_[a-z0-9]{26}$/u,
);
export const providerRemovalReservationIdSchema = z.string().regex(
  /^provider_removal_[a-z0-9]{26}$/u,
);
export const providerWorkflowRefreshWorkloadSchema = z.object({
  source_count: z.number().int().min(1).max(256),
  concurrency: z.number().int().min(1).max(4),
}).strict();
export type ProviderWorkflowRefreshWorkload = z.infer<typeof providerWorkflowRefreshWorkloadSchema>;

export const providerRemovalReservationLeaseTimeoutMs = 30_000;
export const providerRemovalReservationRenewIntervalMs = 10_000;
export type ProviderRemovalReservationId = z.infer<
  typeof providerRemovalReservationIdSchema
>;
const providerUtilityRequestIdSchema = z.string().regex(
  /^provider_request_[a-z0-9]{26}$/u,
);

const utilityEnvelope = {
  request_id: z.string().min(1),
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
};

const taskStartFields = {
  creation_authorization: creationAuthorizationSchema.optional(),
  task_session_id: taskSessionIdSchema.optional(),
  input: pipelineRequestSchema,
  task_id: taskIdSchema,
};

const providerUtilityEnvelope = {
  request_id: providerUtilityRequestIdSchema,
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
};

export const providerConnectionCapabilitySummarySchema = z.object({
  mode: z.enum(["local-validation", "remote-safe"]),
  profile_id: providerProfileIdSchema,
}).strict();

export const utilityCommandSchema = z.discriminatedUnion("type", [
  z.object({
    ...utilityEnvelope,
    ...agentActivityForTaskRequestSchema.shape,
    type: z.literal("agent.activity-for-task"),
  }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("agent.availability") }).strict(),
  z.object({
    ...utilityEnvelope,
    decision: agentApprovalDecisionIpcSchema,
    type: z.literal("agent.approve-and-start"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    ...agentSessionRequestSchema.shape,
    type: z.literal("agent.cancel"),
  }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("agent.current"), request: agentCurrentHostRequestSchema.optional() }).strict(),
  z.object({
    ...utilityEnvelope,
    request: agentDocumentRemoveRequestSchema,
    type: z.literal("agent.document-remove"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: agentPlanRequestHostSchema,
    type: z.literal("agent.plan"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: agentRejectRequestSchema,
    type: z.literal("agent.reject"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    batch_id: taskIdSchema,
    child_task_ids: z.array(taskIdSchema).min(1).max(100),
    input: desktopBatchCreateInputSchema,
    type: z.literal("batch.start"),
    task_session_id: taskSessionIdSchema.optional(),
    creation_authorization: creationAuthorizationSchema.optional(),
  }).strict().superRefine((command, context) => {
    if(command.creation_authorization!==undefined&&command.task_session_id===undefined){context.addIssue({code:"custom",message:"Batch budget owner required",path:["task_session_id"]});}
    if (command.child_task_ids.length !== command.input.topics.length) {
      context.addIssue({
        code: "custom",
        message: "Batch child ID count must match topics",
        path: ["child_task_ids"],
      });
    }
    const ids = new Set([command.batch_id]);
    for (const [index, taskId] of command.child_task_ids.entries()) {
      if (ids.has(taskId)) {
        context.addIssue({
          code: "custom",
          message: "Batch and child IDs must be unique",
          path: ["child_task_ids", index],
        });
      }
      ids.add(taskId);
    }
  }),
  z.object({
    ...utilityEnvelope,
    batch_id: taskIdSchema,
    type: z.literal("batch.cancel"),
  }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("health.check") }).strict(),
  z
    .object({ ...utilityEnvelope, task_id: taskIdSchema, type: z.literal("task.cancel") })
    .strict(),
  z
    .object({ ...utilityEnvelope, task_id: taskIdSchema, type: z.literal("task.resume") })
    .strict(),
  z.object({ ...utilityEnvelope, ...taskStartFields, type: z.literal("task.start") }).strict(),
  z
    .object({
      ...utilityEnvelope,
      ...previewCreateInputSchema.shape,
      type: z.literal("preview.create"),
    })
    .strict(),
  z
    .object({
      ...utilityEnvelope,
      correlation_id: renderCorrelationIdSchema,
      request_id: renderRequestIdSchema,
      task_id: taskIdSchema,
      type: z.literal("render.bridge"),
    })
    .strict(),
  z.object({ ...utilityEnvelope, type: z.literal("credential.bridge") }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("browser.research.bridge") }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("workspace.bridge") }).strict(),
  z.object({ ...utilityEnvelope, type: z.literal("external.search.bridge") }).strict(),
  historyListCommandSchema,
  historyGetCommandSchema,
  historyExportCommandSchema,
  historyRecoverDownloadCommandSchema,
  historyVideoSaveCommandSchema,
  historyDeleteCommandSchema,
  ...taskResourceUtilityCommandSchema.options,
  z
    .object({
      ...providerUtilityEnvelope,
      snapshot: providerConfigSnapshotSchema,
      type: z.literal("provider.prepare"),
    })
    .strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      prepared_id: preparedProviderRegistryIdSchema,
      type: z.literal("provider.activate"),
    })
    .strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      prepared_id: preparedProviderRegistryIdSchema,
      reservation_id: providerRemovalReservationIdSchema,
      type: z.literal("provider.removal-activate"),
    })
    .strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      prepared_id: preparedProviderRegistryIdSchema,
      type: z.literal("provider.discard"),
    })
    .strict(),
  z.object({
    ...providerUtilityEnvelope,
    credential_ref: credentialRefSchema,
    type: z.literal("provider.credential-references"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    profile_id: providerProfileIdSchema,
    type: z.literal("provider.profile-references"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    credential_ref: credentialRefSchema,
    type: z.literal("provider.credential-removal-reserve"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    profile_id: providerProfileIdSchema,
    type: z.literal("provider.profile-removal-reserve"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    reservation_id: providerRemovalReservationIdSchema,
    type: z.literal("provider.removal-protect"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    reservation_id: providerRemovalReservationIdSchema,
    type: z.literal("provider.removal-release"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    reservation_id: providerRemovalReservationIdSchema,
    type: z.literal("provider.removal-renew"),
  }).strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      profile_id: providerProfileIdSchema,
      type: z.literal("provider.test"),
    })
    .strict(),
  z.object({
    ...providerUtilityEnvelope,
    ...providerModelCapabilityProbeRequestV1Schema.shape,
    type: z.literal("provider.model-capability-probe"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    type: z.literal("provider.model-capability-probe-cancel"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    profile_id: providerProfileIdSchema,
    type: z.literal("provider.model-refresh"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    model_id: modelIdSchema,
    profile_id: providerProfileIdSchema,
    type: z.literal("provider.voice-list"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    model_id: modelIdSchema,
    profile_id: providerProfileIdSchema,
    type: z.literal("provider.voice-refresh"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    type: z.literal("provider.connection-capabilities"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    type: z.literal("provider.action-transfer-catalog"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    type: z.literal("provider.i2v-catalog"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    type: z.literal("provider.workflow-catalog"),
  }).strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      profile_id: providerProfileIdSchema,
      snapshot: providerConfigSnapshotSchema,
      type: z.literal("provider.workflow-refresh"),
    })
    .strict(),
  z.object({ ...utilityEnvelope, type: z.literal("utility.shutdown") }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreationPolicyRequestSchema,
    type: z.literal("task-session.creation-policy"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreationContinueRequestSchema,
    type: z.literal("task-session.creation-continue"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreationEditRequestSchema,
    type: z.literal("task-session.creation-edit"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreationUndoRequestSchema,
    type: z.literal("task-session.creation-undo"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreationRedoRequestSchema,
    type: z.literal("task-session.creation-redo"),
  }).strict(),
  z.object({...utilityEnvelope,request:taskSessionCreationAssessmentRequestSchema,type:z.literal("task-session.creation-assessment")}).strict(),
  z.object({...utilityEnvelope,request:taskSessionCreationSeriesAdoptionRequestSchema,type:z.literal("task-session.creation-series-adoption")}).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreationConfirmReviewRequestSchema,
    type: z.literal("task-session.creation-confirm-review"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreationBudgetExpandRequestSchema,
    type: z.literal("task-session.creation-budget-expand"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreationNewIntentRequestSchema,
    type: z.literal("task-session.creation-new-intent"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionApproveRequestSchema,
    type: z.literal("task-session.approve"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCancelRequestSchema,
    type: z.literal("task-session.cancel"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreateAgentRequestSchema,
    type: z.literal("task-session.create-agent"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionCreateManualRequestSchema,
    type: z.literal("task-session.create-manual"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionDeleteRequestSchema,
    type: z.literal("task-session.delete"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionGenerateHostRequestSchema,
    type: z.literal("task-session.generate"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionGetRequestSchema,
    type: z.literal("task-session.get"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionListRequestSchema,
    type: z.literal("task-session.list"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionRejectRequestSchema,
    type: z.literal("task-session.reject"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionSendRequestSchema,
    type: z.literal("task-session.send"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    request: taskSessionUpdateRequestSchema,
    type: z.literal("task-session.update"),
  }).strict(),
]);

export const utilityEventSchema = z.discriminatedUnion("type", [
  z.object({ ...utilityEnvelope, type: z.literal("execution.activity"), active: z.boolean() }).strict(),
  z.object({
    ...utilityEnvelope,
    activity: agentActivitySnapshotViewSchema.nullable(),
    type: z.literal("agent.activity-for-task"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    ...agentActivityStatusEventSchema.shape,
    type: z.literal("agent.activity"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    ...agentActivityRecordStatusEventSchema.shape,
    type: z.literal("agent.activity-unavailable"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    availability: agentAvailabilitySchema,
    type: z.literal("agent.availability"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    current: agentCurrentSessionValueSchema,
    type: z.literal("agent.current"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    document_id: agentDocumentRemoveRequestSchema.shape.document_id,
    type: z.literal("agent.document-removed"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    error: agentDesktopErrorSchema,
    type: z.literal("agent.failed"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    event: agentStatusEventSchema,
    type: z.literal("agent.status"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    activity: batchActivitySchema,
    batch_id: taskIdSchema,
    type: z.literal("batch.event"),
  }).strict().superRefine(refineBatchUtilityEvent),
  z.object({
    ...utilityEnvelope,
    activity: batchActivitySchema,
    batch_id: taskIdSchema,
    type: z.literal("batch.failed"),
  }).strict().superRefine((event, context) => {
    refineBatchUtilityEvent(event, context);
    if (event.activity.phase !== "failed") {
      context.addIssue({
        code: "custom",
        message: "Batch failed event requires failed activity",
        path: ["activity", "phase"],
      });
    }
  }),
  z.object({
    ...utilityEnvelope,
    recovered_batch_ids: z.array(taskIdSchema).max(100).optional(),
    type: z.literal("health.ready"),
  }).strict().superRefine((event, context) => {
    if (
      event.recovered_batch_ids !== undefined &&
      new Set(event.recovered_batch_ids).size !== event.recovered_batch_ids.length
    ) {
      context.addIssue({
        code: "custom",
        message: "Recovered Batch IDs must be unique",
        path: ["recovered_batch_ids"],
      });
    }
  }),
  z.object({ ...utilityEnvelope, type: z.literal("health.pong") }).strict(),
  z.object({
    ...utilityEnvelope,
    detail: taskSessionDetailViewSchema,
    type: z.literal("task-session.detail"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    event: taskSessionSubscriptionEventSchema,
    type: z.literal("task-session.changed"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    page: taskSessionPageViewSchema,
    type: z.literal("task-session.listed"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    result: taskSessionDeleteResultSchema,
    type: z.literal("task-session.deleted"),
  }).strict(),
  z.object({
    ...utilityEnvelope,
    error: taskSessionDesktopErrorSchema,
    type: z.literal("task-session.failed"),
  }).strict(),
  z
    .object({
      ...utilityEnvelope,
      event: taskEventRecordSchema,
      task_id: taskIdSchema,
      type: z.literal("task.event"),
    })
    .strict()
    .superRefine((event, context) => {
      if (event.task_id !== event.event.task_id) {
        context.addIssue({
          code: "custom",
          message: "Task event ownership must match its record",
          path: ["event", "task_id"],
        });
      }
    }),
  z
    .object({
      ...utilityEnvelope,
      task_id: taskIdSchema,
      type: z.literal("task.interrupted"),
    })
    .strict(),
  historyListedEventSchema,
  historyGotEventSchema,
  historyExportedEventSchema,
  historyDownloadRecoveredEventSchema,
  historyVideoSavedEventSchema,
  historyDeletedEventSchema,
  historyFailedEventSchema,
  ...taskResourceUtilityEventSchema.options,
  z
    .object({
      ...utilityEnvelope,
      error: onePixErrorRecordSchema,
      task_id: taskIdSchema,
      type: z.literal("task.failed"),
    })
    .strict(),
  z
    .object({
      ...utilityEnvelope,
      ...renderRequestedPayloadSchema.shape,
      request_id: renderRequestIdSchema,
      task_id: taskIdSchema,
      type: z.literal("render.requested"),
    })
    .strict()
    .superRefine((event, context) => {
      const payload = renderRequestedPayloadSchema.safeParse({
        grant_scope: event.grant_scope,
        request: event.request,
      });
      if (!payload.success) {
        for (const issue of payload.error.issues) {
          context.addIssue({
            ...issue,
            path: issue.path,
          });
        }
      }
      if (
        event.request_id !== event.request.request_id ||
        event.task_id !== event.request.task_id
      ) {
        context.addIssue({
          code: "custom",
          message: "Render event ownership must match its request",
          path: ["request_id"],
        });
      }
    }),
  z
    .object({
      ...utilityEnvelope,
      ...previewCompletedPayloadSchema.shape,
      task_id: taskIdSchema,
      type: z.literal("preview.completed"),
    })
    .strict()
    .superRefine((event, context) => {
      if (event.preview.task_id !== event.task_id) {
        context.addIssue({
          code: "custom",
          message: "Preview event ownership must match its reference",
          path: ["preview", "task_id"],
        });
      }
    }),
  z
    .object({
      ...utilityEnvelope,
      error: ipcErrorSchema,
      task_id: taskIdSchema,
      type: z.literal("preview.failed"),
    })
    .strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      prepared_id: preparedProviderRegistryIdSchema,
      snapshot_id: providerSnapshotIdSchema,
      type: z.literal("provider.prepared"),
    })
    .strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      snapshot_id: providerSnapshotIdSchema,
      type: z.literal("provider.activated"),
    })
    .strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      prepared_id: preparedProviderRegistryIdSchema,
      type: z.literal("provider.discarded"),
    })
    .strict(),
  z.object({
    ...providerUtilityEnvelope,
    referenced: z.boolean(),
    type: z.literal("provider.credential-referenced"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    referenced: z.boolean(),
    type: z.literal("provider.profile-referenced"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    reservation_id: providerRemovalReservationIdSchema,
    type: z.literal("provider.removal-reserved"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    reservation_id: providerRemovalReservationIdSchema,
    type: z.literal("provider.removal-protected"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    reservation_id: providerRemovalReservationIdSchema,
    type: z.literal("provider.removal-released"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    reservation_id: providerRemovalReservationIdSchema,
    type: z.literal("provider.removal-renewed"),
  }).strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      mode: providerConnectionCapabilitySummarySchema.shape.mode,
      model_id: modelIdSchema.optional(),
      provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
      type: z.literal("provider.tested"),
    })
    .strict(),
  z.object({
    ...providerUtilityEnvelope,
    capabilities: z.array(providerConnectionCapabilitySummarySchema).max(32),
    type: z.literal("provider.connection-capabilities-listed"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    ...providerModelCapabilityProbeResultV1Schema.shape,
    type: z.literal("provider.model-capabilities-probed"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    models: z.array(modelDescriptorSchema).max(10_000),
    profile_id: providerProfileIdSchema,
    stale: z.literal(false),
    type: z.literal("provider.models-refreshed"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    catalog: voiceCatalogSchema.nullable(),
    custom_voice_id_allowed: z.boolean(),
    model_id: modelIdSchema,
    profile_id: providerProfileIdSchema,
    type: z.literal("provider.voices-listed"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    catalog: voiceCatalogSchema.nullable(),
    custom_voice_id_allowed: z.boolean(),
    model_id: modelIdSchema,
    profile_id: providerProfileIdSchema,
    type: z.literal("provider.voices-refreshed"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    capabilities: z.array(actionTransferCapabilityEntrySchema).max(256),
    type: z.literal("provider.action-transfer-cataloged"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    capabilities: z.array(imageToVideoCapabilityEntrySchema).max(256),
    type: z.literal("provider.i2v-cataloged"),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    type: z.literal("provider.workflow-cataloged"),
    workflows: z.array(workflowCatalogEntrySchema),
  }).strict(),
  z.object({
    ...providerUtilityEnvelope,
    type: z.literal("provider.workflow-refresh-started"),
    profile_id: providerProfileIdSchema,
    snapshot_id: providerSnapshotIdSchema,
    workload: providerWorkflowRefreshWorkloadSchema,
  }).strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      prepared_id: preparedProviderRegistryIdSchema,
      profile_id: providerProfileIdSchema,
      snapshot_id: providerSnapshotIdSchema,
      type: z.literal("provider.workflow-refreshed"),
      workflow_availability: workflowAvailabilitySummarySchema,
    })
    .strict(),
  z
    .object({
      ...providerUtilityEnvelope,
      error: ipcErrorSchema,
      type: z.literal("provider.failed"),
    })
    .strict(),
  z
    .object({ ...utilityEnvelope, error: ipcErrorSchema, type: z.literal("utility.error") })
    .strict(),
]);

export type UtilityCommand = z.infer<typeof utilityCommandSchema>;
export type UtilityEvent = z.infer<typeof utilityEventSchema>;

function refineBatchUtilityEvent(
  event: { readonly activity: { readonly batch_id: string }; readonly batch_id: string },
  context: z.RefinementCtx,
): void {
  if (event.batch_id !== event.activity.batch_id) {
    context.addIssue({
      code: "custom",
      message: "Batch event ownership must match its activity",
      path: ["activity", "batch_id"],
    });
  }
}

export interface PreparedProviderRegistry {
  readonly prepared_id: string;
  readonly snapshot_id: ProviderSnapshotId;
}

export interface ProviderActivationResult {
  readonly snapshot_id: ProviderSnapshotId;
}

export interface ProviderConnectionTestResult {
  readonly mode: ProviderConnectionCapabilitySummary["mode"];
  readonly model_id?: string | undefined;
  readonly provider_id: string;
}

export interface ProviderConnectionCapabilitySummary {
  readonly mode: "local-validation" | "remote-safe";
  readonly profile_id: ProviderProfileId;
}

export interface ProviderModelCatalogRefresh {
  readonly models: readonly ModelDescriptor[];
  readonly profile_id: ProviderProfileId;
  readonly stale: false;
}

export type ProviderVoiceCatalogRefresh = ProviderVoiceCatalogResult;

export interface PreparedProviderWorkflowRefresh
extends PreparedProviderRegistry {
  readonly profile_id: ProviderProfileId;
  readonly workflow_availability: WorkflowAvailabilitySummary;
}

export interface ProviderUtilityControl {
  listActionTransferCapabilities(): Promise<
    readonly ActionTransferCapabilityEntry[]
  >;
  listConnectionCapabilities(): Promise<
    readonly ProviderConnectionCapabilitySummary[]
  >;
  listImageToVideoCapabilities(): Promise<
    readonly ImageToVideoCapabilityEntry[]
  >;
  listWorkflowCatalog(): Promise<readonly WorkflowCatalogEntry[]>;
  prepareSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<PreparedProviderRegistry>;
  activatePrepared(
    prepared_id: string,
  ): Promise<ProviderActivationResult>;
  discardPrepared(prepared_id: string): Promise<void>;
  applyStartupSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult>;
  testConnection(
    profile_id: ProviderProfileId,
    signal: AbortSignal,
  ): Promise<ProviderConnectionTestResult>;
  probeModelCapabilities?(
    profile_id: ProviderProfileId,
    model_id: string,
    signal: AbortSignal,
    executionConfig?: TextExecutionConfigV1,
    verifyVision?: boolean,
    reuseVerified?: boolean,
  ): Promise<ProviderModelCapabilityProbeResultV1>;
  refreshModels(
    profile_id: ProviderProfileId,
    signal: AbortSignal,
  ): Promise<ProviderModelCatalogRefresh>;
  listVoices(
    profile_id: ProviderProfileId,
    model_id: string,
  ): Promise<ProviderVoiceCatalogResult>;
  refreshVoices(
    profile_id: ProviderProfileId,
    model_id: string,
    signal: AbortSignal,
  ): Promise<ProviderVoiceCatalogRefresh>;
  prepareWorkflowRefresh(
    profile_id: ProviderProfileId,
    snapshot: ProviderConfigSnapshot,
    signal: AbortSignal,
    onStarted?: (workload: ProviderWorkflowRefreshWorkload) => void,
  ): Promise<PreparedProviderWorkflowRefresh>;
}

export interface ProviderUtilityClient extends ProviderUtilityControl {
  activateRemovalPrepared(
    prepared_id: string,
    reservation_id: ProviderRemovalReservationId,
  ): Promise<ProviderActivationResult>;
  hasCredentialReferences(credential_ref: CredentialRef): Promise<boolean>;
  hasProfileReferences(profile_id: ProviderProfileId): Promise<boolean>;
  protectRemovalReservation(
    reservation_id: ProviderRemovalReservationId,
  ): Promise<void>;
  releaseRemovalReservation(
    reservation_id: ProviderRemovalReservationId,
  ): Promise<void>;
  renewRemovalReservation(
    reservation_id: ProviderRemovalReservationId,
  ): Promise<void>;
  reserveCredentialRemoval(
    credential_ref: CredentialRef,
  ): Promise<ProviderRemovalReservationId>;
  reserveProfileRemoval(
    profile_id: ProviderProfileId,
  ): Promise<ProviderRemovalReservationId>;
  restartAndApply(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult>;
}
