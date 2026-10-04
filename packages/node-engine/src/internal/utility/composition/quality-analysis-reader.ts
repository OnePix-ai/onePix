import {creationAssetAnalysisOutputSchema,canonicalCreationValue} from "@onepix/application";
import {creationAdmissionIdentity,creationAdmissionAuthorization} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import type {DesktopCreationQualityOptions} from "./creation-quality.js";
import {compositionDigest as digest} from "../media/creation-composition-authority.js";
/** Read the genuine completed analysis owner; never dispatch or reconstruct provider output. */
export function createQualityAnalysisReader(entry:DesktopCreationEntry):NonNullable<DesktopCreationQualityOptions["readAnalysis"]>{
 return async(operationId,signal)=>{
  signal.throwIfAborted();const admission=await entry.admissions.get(operationId);
  if(!admission||admission.operation_id!==operationId||"kind" in admission.request||admission.request.pipeline_id!=="asset.analysis"||admission.identity_digest!==digest(creationAdmissionIdentity(admission))||admission.input_digest!==digest(admission.request))throw Error("quality_analysis_original_missing");
  const state=await entry.sessions.get(admission.task_session_id),operation=state?.operations.find(row=>row.id===operationId);
  if(!operation||operation.status!=="succeeded"||operation.input_digest!==admission.input_digest||canonicalCreationValue(operation.authorization)!==canonicalCreationValue(creationAdmissionAuthorization(admission))||admission.source.kind==="stage"&&operation.admission_digest!==admission.identity_digest)throw Error("quality_analysis_original_not_succeeded");
  const evidence=await entry.completedAnalysis(admission);
  const terminal=(await entry.dependencies.events?.read(admission.task_id))?.findLast(row=>row.kind==="pipeline"&&row.event.type==="pipeline.completed");
  if(!evidence||terminal?.kind!=="pipeline"||terminal.event.type!=="pipeline.completed")throw Error("quality_analysis_completed_evidence_missing");
  const output=creationAssetAnalysisOutputSchema.parse(terminal.event.output);
  if(output.task_id!==admission.task_id||output.input_digest!==digest(admission.request.input))throw Error("quality_analysis_original_output_mismatch");
  signal.throwIfAborted();return {admission,evidence,output};
 };
}
