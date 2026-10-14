import { isoDateTimeSchema, resourceOperationIdSchema, resourceScopeSchema, sha256Schema, type ResourceScope } from "@onepix/domain";
import { z } from "zod";
import { createResourceOwnerSchemas, type ResourceAccessContext, type ResourceOwnerCommit, type ResourceResult } from "./contracts.js";

/** Supplied by the host, separately from the model's typed mutation intent. */
export interface ResourceMutationContext extends ResourceAccessContext {
  readonly operation_id: string;
  readonly timestamp: string;
}
export interface ResourceIntentAdmission<T> {
  readonly schema_version: 1;
  readonly operation_id: string;
  readonly actor: ResourceAccessContext["actor"];
  readonly task_scope: ResourceScope;
  readonly intent_digest: string;
  readonly reason: string;
  readonly command_digest: string;
  readonly command: ResourceOwnerCommit<T>;
  readonly admitted_at: string;
}
export interface ResourceIntentAdmissionInput<T> {
  readonly intent_digest: string;
  readonly reason: string;
  readonly command: ResourceOwnerCommit<T>;
}
export function createResourceIntentAdmissionSchema<T>(body: z.ZodType<T>) {
  return z.object({
    schema_version: z.literal(1),
    operation_id: resourceOperationIdSchema,
    actor: z.enum(["user", "agent", "system"]),
    task_scope: resourceScopeSchema,
    intent_digest: sha256Schema,
    reason: z.string().min(1).max(2_048).refine(value => new TextEncoder().encode(value).byteLength <= 2_048),
    command_digest: sha256Schema,
    command: createResourceOwnerSchemas(body).commit,
    admitted_at: isoDateTimeSchema
  }).strict();
}
/** Immutable resolved intent evidence; the repository commit remains resource authority. */
export interface ResourceIntentAdmissionStore<T> {
  get(context: ResourceAccessContext, operationId: string, intentDigest: string): Promise<ResourceResult<ResourceIntentAdmission<T> | undefined>>;
  admit(context: ResourceMutationContext, input: ResourceIntentAdmissionInput<T>): Promise<ResourceResult<ResourceIntentAdmission<T>>>;
}
