import {z} from "zod";
import {nativeFileIdentitySchema} from "@onepix/domain";
export const materialDeletionPlanSchema=z.object({artifact_root_identity:nativeFileIdentitySchema,source_operations:z.array(z.string().regex(/^material_operation_[a-f0-9]{32}$/u)).max(2048),files:z.array(z.object({root:z.enum(["workspace","artifacts"]),path:z.string().min(1).max(4096),identity:nativeFileIdentitySchema,sha256:z.string().regex(/^[a-f0-9]{64}$/u),byte_count:z.number().int().safe().nonnegative().max(1073741824)}).strict()).max(2048)}).strict();
export type MaterialDeletionPlanV1=z.infer<typeof materialDeletionPlanSchema>;
