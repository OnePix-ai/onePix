import { z } from "zod";
import { creationContinuationSchema } from "@onepix/agent-contracts";
import type { ResourceMutationContext, ResourceResult } from "@onepix/application";
import { isoDateTimeSchema, resourceOperationIdSchema, resourceRevisionRefSchema, resourceScopeSchema, sameResourceScope, sha256Schema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";

/** Host authority is resolved by the evaluator, not inferred from these journal fields. */
export const skillEvaluationBindingSchema = z.object({
  schema_version: z.literal(1), operation_id: resourceOperationIdSchema,
  resource_ref: resourceRevisionRefSchema.refine(ref => ref.kind === "skill"),
  bundle_digest: sha256Schema, examples_digest: sha256Schema, policy_digest: sha256Schema,
  task_id: taskIdSchema, scope: resourceScopeSchema, authorization_digest: sha256Schema,
}).strict();
export type SkillEvaluationJournalBinding = z.infer<typeof skillEvaluationBindingSchema>;

const journalId = creationContinuationSchema.shape.continuation_id;
const creatorSkillEvaluationTaskParentSchema = z.object({
  task_session_id: taskSessionIdSchema, continuation_id: journalId, conversation_id: journalId.optional(),
  action_event_id: journalId, action_operation_id: journalId,
}).strict();
const settingsSkillEvaluationTaskParentSchema = z.object({
  kind: z.literal("settings"),
  effect_operation_id: resourceOperationIdSchema,
  intent_digest: sha256Schema,
  admission_digest: sha256Schema,
  policy_digest: sha256Schema,
}).strict();
export const skillEvaluationTaskParentSchema = z.union([creatorSkillEvaluationTaskParentSchema, settingsSkillEvaluationTaskParentSchema]);
export const skillEvaluationTaskRequestSchema = skillEvaluationBindingSchema.omit({ task_id: true }).extend({
  parent: skillEvaluationTaskParentSchema,
}).strict().refine(value => (value.resource_ref.scope.kind === "global" || sameResourceScope(value.scope, value.resource_ref.scope)) && (!("kind" in value.parent) || value.parent.effect_operation_id === value.operation_id && value.parent.policy_digest === value.policy_digest), "Evaluation Skill must match its original task and parent");
// This allocator convention excludes Agent/session IDs; only an actual filesystem claim establishes ownership.
const auxiliaryTaskIdSchema = taskIdSchema.and(z.string().regex(/^task_[a-z0-9]{26}$/u));
export const skillEvaluationTaskAdmissionSchema = z.object({
  schema_version: z.literal(1), actor: z.enum(["user", "agent", "system"]),
  created_at: isoDateTimeSchema, request: skillEvaluationTaskRequestSchema, task_id: auxiliaryTaskIdSchema,
}).strict();
export type SkillEvaluationTaskRequest = z.infer<typeof skillEvaluationTaskRequestSchema>;
export type SkillEvaluationTaskAdmission = z.infer<typeof skillEvaluationTaskAdmissionSchema>;
export interface SkillEvaluationTaskOwner {
  /** Read original complete ownership without allocation or repair; missing/incomplete evidence fails. */
  verify(context: ResourceMutationContext, request: SkillEvaluationTaskRequest, expectedTaskId: string, signal: AbortSignal): Promise<ResourceResult<SkillEvaluationTaskAdmission>>;
  ensure(context: ResourceMutationContext, request: SkillEvaluationTaskRequest, signal: AbortSignal): Promise<ResourceResult<SkillEvaluationTaskAdmission>>;
}
/** Mandatory original host storage/authority recheck; this port never supplies model-call allowance. */
export interface SkillEvaluationTaskParentVerifier {
  verify(context: ResourceMutationContext, request: SkillEvaluationTaskRequest, signal: AbortSignal): Promise<void>;
}
