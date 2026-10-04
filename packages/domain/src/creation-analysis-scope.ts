import {z} from "zod";
import {taskSessionIdSchema} from "./task-session.js";
import {sha256Schema} from "./media-ref.js";
import {resourceScopeSchema} from "./resources.js";
import {creationAnalysisRequestAuthorizationSchema,creationAnalysisLimitsSchema} from "./creation-analysis.js";
const selection=z.object({profile_id:z.string().min(1).max(128),provider_id:z.string().min(1).max(128),model_id:z.string().min(1).max(256)}).strict();
/** Host-pinned JSON authority. Provider SDKs and secrets are not part of this contract. */
export const creationAnalysisScopeSchema=z.object({
 schema_version:z.literal(1),task_session_id:taskSessionIdSchema,work_id:z.string().min(1).max(128),scope:resourceScopeSchema,
 source_policy:z.literal("current-work-committed-snapshots"),
 modes:creationAnalysisRequestAuthorizationSchema.shape.modes,limits:creationAnalysisLimitsSchema,
 snapshot:z.object({id:z.string().min(1).max(128),digest:sha256Schema,value:z.record(z.string(),z.json())}).strict().optional(),
 selections:z.object({vision:selection.optional(),transcription:selection.optional()}).strict(),
}).strict();
export type CreationAnalysisScopeV1=z.infer<typeof creationAnalysisScopeSchema>;
