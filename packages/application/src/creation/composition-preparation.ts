import { z } from "zod";
import { videoCreationDocumentSchema, resourceRefSchema, resourceScopeSchema, sha256Schema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { compositionRequestSchema } from "./composition-contracts.js";
import { compositionExecutionIntentSchema } from "./composition-execution-contracts.js";

const id = compositionRequestSchema.shape.id;
const choices = compositionRequestSchema.pick({ variant: true, styles: true, origins: true });
/** Private host choices, established before the original request; this is not authorization. */
export const compositionPreparationRequestSchema = choices.extend({
  schema_version: z.literal(1), id, task_id: taskIdSchema, task_session_id: taskSessionIdSchema,
  operation_id: id, scope: resourceScopeSchema, document: videoCreationDocumentSchema,
}).strict();
export const compositionOriginSchema = z.object({
  schema_version: z.literal(1), kind: z.literal("creation.compose.origin"),
  task_id: taskIdSchema, task_session_id: taskSessionIdSchema, operation_id: id, scope: resourceScopeSchema,
  work: z.object({ id: videoCreationDocumentSchema.shape.id, revision: z.number().int().safe().nonnegative(), digest: sha256Schema }).strict(),
  pipeline: z.object({ id: z.literal("creation.compose"), version: z.literal("1.0.0") }).strict(),
  intent: compositionExecutionIntentSchema.refine(value => value.owner.kind === "creation"),
}).strict();
export const compositionPreparationSchema = choices.extend({ schema_version: z.literal(1), id, origin: compositionOriginSchema }).strict()
  .refine(value => value.id === value.origin.intent.owner.admission_id, "Preparation child identity differs");
/** Derived scene refs are immutable once ready; verification must never dispatch missing text. */
export const compositionPreparedScenesSchema = z.object({
  schema_version: z.literal(1), id, preparation_digest: sha256Schema, admission_digest: sha256Schema,
  manifests: z.array(z.object({ shot_id: id, ref: resourceRefSchema }).strict()).max(64),
}).strict().refine(value => new Set(value.manifests.map(scene => scene.shot_id)).size === value.manifests.length, "Duplicate prepared scenes");
export type CompositionPreparationRequest = z.infer<typeof compositionPreparationRequestSchema>;
export type CompositionPreparation = z.infer<typeof compositionPreparationSchema>;
export type CompositionOrigin = z.infer<typeof compositionOriginSchema>;
export type CompositionPreparedScenes = z.infer<typeof compositionPreparedScenesSchema>;
export interface CompositionPreparationStore {
  get(id: string): Promise<CompositionPreparation | undefined>;
  save(value: CompositionPreparation): Promise<CompositionPreparation>;
  getScenes(id: string): Promise<CompositionPreparedScenes | undefined>;
  saveScenes(value: CompositionPreparedScenes): Promise<CompositionPreparedScenes>;
}
