import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,sha256Schema,taskIdSchema} from "@onepix/domain";
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
/** A host-authenticated current checkpoint publication; it carries no new operation or spending allowance. */
export const creationPipelineStageReviewSchema=z.object({schema_version:z.literal(1),pipeline_id:z.enum(["asset-preparation","short-drama","series-production"]),operation_id:id,task_id:taskIdSchema,phase_id:id,stage:z.enum(["brief","research","script","storyboard","assets","rough_cut","final"]),request_digest:sha256Schema,checkpoint_digest:sha256Schema,work:z.object({id,revision:z.number().int().safe().nonnegative(),digest:sha256Schema}).strict(),resources:z.array(resourceRefSchema).max(64),artifacts:z.array(artifactRefSchema).max(256),summary:z.string().max(32768)}).strict().refine(value=>[...value.resources,...value.artifacts].every(ref=>ref.task_id===value.task_id),"production_stage_source_task");
export type CreationPipelineStageReview=z.infer<typeof creationPipelineStageReviewSchema>;
