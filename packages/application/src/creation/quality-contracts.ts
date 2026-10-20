import {z} from "zod";
import {creationQualityReportSchema,creationQualityReportCommonSchema,sha256Schema,taskSessionIdSchema,type ArtifactRef,type ResourceRef,type CreationDocumentV2,type CreationQualityReportV2} from "@onepix/domain";
export const creationQualityPublicationSchema=z.object({report_id:creationQualityReportCommonSchema.shape.id,report_digest:sha256Schema,document_revision:z.number().int().safe().nonnegative(),output:creationQualityReportCommonSchema.shape.artifacts.element}).strict();
export const publishCreationQualitySchema=z.object({task_session_id:taskSessionIdSchema,expected_revision:z.number().int().safe().nonnegative(),report:creationQualityReportSchema}).strict();
export interface CreationQualityReportStore {
 get(id:string):Promise<CreationQualityReportV2|undefined>;
 save(report:CreationQualityReportV2):Promise<CreationQualityReportV2>;
}
/** Host verifies exact original composition/phase receipt, actual bytes and current work access. */
export interface CreationQualityAuthority {
 verify(report:CreationQualityReportV2,rendered:CreationDocumentV2,current:CreationDocumentV2,signal:AbortSignal):Promise<{derived_outputs:readonly ArtifactRef[];selected_output:ArtifactRef;selected_package?:ResourceRef}>;
}
