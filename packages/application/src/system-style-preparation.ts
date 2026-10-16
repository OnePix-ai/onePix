import { z } from "zod";
import { isoDateTimeSchema, resourceOperationIdSchema, resourceScopeSchema, taskSessionIdSchema, sameResourceRevision, pipelineRequestSchema, resourceDefaultBindingSchema, resourceRevisionRefSchema, sha256Schema, taskIdSchema } from "@onepix/domain";
import { pipelineRunCompositionIdentitySchema } from "./creation/pipeline-run-composition.js";
import { systemResourceBindingSchema, systemResourceContextSchema } from "./resources/system-availability.js";
const preparationRef = resourceRevisionRefSchema.refine(ref=>["style","knowledge"].includes(ref.kind));
const settingsTrigger = z.object({kind:z.literal("settings"),request_id:z.string().min(1).max(128),context:z.object({actor:z.literal("user"),task_scope:resourceScopeSchema,allow_global:z.literal(true),operation_id:resourceOperationIdSchema,timestamp:isoDateTimeSchema}).strict(),action:z.object({kind:z.literal("prepare_system"),ref:preparationRef}).strict()}).strict();
const creatorTrigger = z.object({kind:z.literal("creator"),task_session_id:taskSessionIdSchema,owner:z.object({kind:z.enum(["initialization","admission","intent"]),operation_id:z.string().min(1).max(128),identity_digest:sha256Schema}).strict(),metadata_digest:sha256Schema,ref:preparationRef}).strict();
export const systemStylePreparationSchema = z.object({
  schema_version: z.literal(1),
  availability: z.object({ binding: systemResourceBindingSchema, context: systemResourceContextSchema, admission_digest: sha256Schema }).strict(),
  // Original pipeline records retain their exact bytes/digest. New human and creator triggers are discriminated.
  first_trigger: z.union([z.object({ run: pipelineRunCompositionIdentitySchema, request: pipelineRequestSchema, request_digest: sha256Schema }).strict(),z.discriminatedUnion("kind",[settingsTrigger,creatorTrigger])]),
  policy: z.enum(["system-style-representative-v1","system-style-source-v1","system-knowledge-index-v1"]), lifetime_ms: z.literal(240000),
}).strict().superRefine((value, context) => {
  const trigger=value.first_trigger;
  if (value.availability.binding.ref.kind !== (value.policy==="system-knowledge-index-v1"?"knowledge":"style") || "run" in trigger && (trigger.run.pipeline_id !== trigger.request.pipeline_id || trigger.run.pipeline_version !== trigger.request.pipeline_version) || "kind" in trigger && !sameResourceRevision(trigger.kind==="settings"?trigger.action.ref:trigger.ref,value.availability.binding.ref) && !(value.availability.binding.ref.kind==="knowledge" && (trigger.kind==="settings"?trigger.action.ref:trigger.ref).kind==="knowledge")) context.addIssue({ code: "custom", message: "System preparation must reference its exact original resource and trigger" });
});
export type SystemStylePreparation = z.infer<typeof systemStylePreparationSchema>;
export const systemStylePreparationTaskSchema = z.object({ schema_version: z.literal(1), operation_id: z.string().min(1), control_digest: sha256Schema, task_id: taskIdSchema, admission_digest: sha256Schema, directory_digest: sha256Schema }).strict();
export type SystemStylePreparationTask = z.infer<typeof systemStylePreparationTaskSchema>;
export const systemStylePreparationFenceSchema = z.object({ schema_version: z.literal(1), operation_id: z.string().min(1), control_digest: sha256Schema, reason: z.enum(["shutdown", "cancelled", "expired"]) }).strict();
export type SystemStylePreparationFence = z.infer<typeof systemStylePreparationFenceSchema>;

export const pipelineStyleChoiceSchema = z.object({
  schema_version: z.literal(1), id: z.string().min(1), run: pipelineRunCompositionIdentitySchema,
  request: pipelineRequestSchema, request_digest: sha256Schema,
  style: resourceRevisionRefSchema.refine(ref => ref.kind === "style"),
  policy: z.discriminatedUnion("kind", [z.object({ kind: z.literal("explicit") }).strict(), z.object({ kind: z.literal("catalog-default"), binding: resourceDefaultBindingSchema.refine(binding => binding.target !== null && binding.kind === "style" && binding.purpose === "creation") }).strict(), z.object({ kind: z.literal("system-default"), binding: systemResourceBindingSchema, preparation_policy: z.literal("system-style-representative-v1"), automatic_context_suppressed:z.boolean().optional() }).strict()]),
}).strict();
export type PipelineStyleChoice = z.infer<typeof pipelineStyleChoiceSchema>;
