import { z } from "zod";
import { isoDateTimeSchema, resourceOperationIdSchema, resourceRevisionRefSchema, sameResourceRevision, sha256Schema, type ResourceRevisionRef } from "@onepix/domain";
import { resourceProjectionOutcomeSchema, resourceVersionValidationSchema, type ResourceProjectionOutcome, type ResourceVersionValidation, type ResourceVersionEffectGuard } from "./owner-service.js";
import type { ResourceMutationContext } from "./admissions.js";
import type { ResourceResult } from "./contracts.js";

/** Separate host evidence for an immutable package source under one concrete implementation policy. */
export const systemResourceBindingSchema = z.object({ ref: resourceRevisionRefSchema.refine(ref => ref.scope.kind === "global"), policy_key: sha256Schema }).strict();
export const systemResourceContextSchema = z.object({ actor: z.literal("system"), task_scope: z.object({ kind: z.literal("global") }).strict(), allow_global: z.literal(true), operation_id: resourceOperationIdSchema, timestamp: isoDateTimeSchema }).strict();
export const systemSkillTrialProofSchema = z.object({
  schema_version: z.literal(1), trial_id: z.string().regex(/^trial_[a-f0-9]{32}$/u),
  task_session_id: z.string().regex(/^task_session_[a-z0-9]{26}$/u), creator_operation_id: resourceOperationIdSchema,
  candidate_ref: resourceRevisionRefSchema.refine(ref=>ref.kind==="skill"), bundle_digest: sha256Schema,
  examples_digest: sha256Schema, dependency_digest: sha256Schema, requirements_digest: sha256Schema,
  trial_evidence_digest: sha256Schema,
}).strict();
export const systemResourceAvailabilitySchema = z.object({
  schema_version: z.literal(1), binding: systemResourceBindingSchema, context: systemResourceContextSchema,
  revision: z.number().int().safe().nonnegative(), requested_enabled: z.literal(true),
  validation: resourceVersionValidationSchema.optional(), projection: resourceProjectionOutcomeSchema.optional(), skill_proof: systemSkillTrialProofSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.projection && (!value.validation?.projection_required || value.validation.validation.state !== "passed" || !sameResourceRevision(value.projection.ref, value.binding.ref))) context.addIssue({ code: "custom", message: "Projection requires the exact passed source validation" });
  if (value.revision === 0 && (value.validation || value.projection) || value.revision > 0 && !value.validation) context.addIssue({ code: "custom", message: "Availability revision must reflect its admitted evidence" });
  if(value.skill_proof && (value.binding.ref.kind!=="skill"||!sameResourceRevision(value.skill_proof.candidate_ref,value.binding.ref)||value.validation?.validation.state!=="passed"||value.validation.projection_required))context.addIssue({code:"custom",message:"Protected Skill proof requires exact passed nonprojecting source"});
});
export type SystemResourceBinding = z.infer<typeof systemResourceBindingSchema>;
export type SystemResourceAvailability = z.infer<typeof systemResourceAvailabilitySchema>;
export type SystemSkillTrialProof = z.infer<typeof systemSkillTrialProofSchema>;
export interface SystemResourceAvailabilityStore {
  get(binding: SystemResourceBinding): Promise<ResourceResult<SystemResourceAvailability | undefined>>;
  admit(binding: SystemResourceBinding, context: ResourceMutationContext): Promise<ResourceResult<SystemResourceAvailability>>;
  validation(binding: SystemResourceBinding, expectedRevision: number, outcome: ResourceVersionValidation,guard?:ResourceVersionEffectGuard): Promise<ResourceResult<SystemResourceAvailability>>;
  projection(binding: SystemResourceBinding, expectedRevision: number, outcome: ResourceProjectionOutcome,guard?:ResourceVersionEffectGuard): Promise<ResourceResult<SystemResourceAvailability>>;
  skillProof(binding: SystemResourceBinding, expectedRevision: number, proof: SystemSkillTrialProof): Promise<ResourceResult<SystemResourceAvailability>>;
}
export interface SystemResourceVersionEffects {
  validateVersion(context: ResourceMutationContext, ref: ResourceRevisionRef,guard?:ResourceVersionEffectGuard): Promise<ResourceResult<ResourceVersionValidation>>;
  projectVersion(context: ResourceMutationContext, ref: ResourceRevisionRef,guard?:ResourceVersionEffectGuard): Promise<ResourceResult<ResourceProjectionOutcome>>;
}
