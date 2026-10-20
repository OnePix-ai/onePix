import {z} from "zod";
import {creationQualityReportSchema,sha256Schema,taskSessionIdSchema,type ArtifactRef,type VideoCreationDocumentV2,type CreationQualityReportV1} from "@onepix/domain";
export const creationQualityPublicationSchema=z.object({report_id:creationQualityReportSchema.shape.id,report_digest:sha256Schema,document_revision:z.number().int().safe().nonnegative(),output:creationQualityReportSchema.shape.artifacts.element}).strict();
export const publishCreationQualitySchema=z.object({task_session_id:taskSessionIdSchema,expected_revision:z.number().int().safe().nonnegative(),report:creationQualityReportSchema}).strict();
export interface CreationQualityReportStore {
 get(id:string):Promise<CreationQualityReportV1|undefined>;
 save(report:CreationQualityReportV1):Promise<CreationQualityReportV1>;
}
/** Host verifies exact original composition/phase receipt, actual bytes and current work access. */
export interface CreationQualityAuthority {
 verify(report:CreationQualityReportV1,rendered:VideoCreationDocumentV2,current:VideoCreationDocumentV2,signal:AbortSignal):Promise<{derived_outputs:readonly ArtifactRef[];selected_output:ArtifactRef}>;
}
