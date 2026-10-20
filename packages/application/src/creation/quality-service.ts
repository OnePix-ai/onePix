import {creationQualityReportSchema,type CreationQualityReportV2} from "@onepix/domain";
import {canonicalCreationValue,creationStateSchema,CreationSessionError,type CreationSessionStore} from "./contracts.js";
import {publishCreationQualitySchema,type CreationQualityAuthority,type CreationQualityReportStore} from "./quality-contracts.js";
import {qualityWorkInputs,qualityWorkCorresponds} from "./quality-inputs.js";
import type {z} from "zod";

type CreationQualityServiceOptions={sessions:CreationSessionStore;reports:CreationQualityReportStore;authority:CreationQualityAuthority;digest:(value:unknown)=>string};
export class CreationQualityService {
 readonly options:CreationQualityServiceOptions;
 constructor(options:CreationQualityServiceOptions){this.options=options;}
 private async correspondence(report:CreationQualityReportV2,signal:AbortSignal){
  const {sessions,digest,authority}=this.options,state=await sessions.get(report.task_session_id),saved=await sessions.getDocument(report.task_session_id,report.work.revision),rendered=saved;
  if(!state||!rendered||rendered.id!==report.work.id||digest(rendered)!==report.work.digest||(report.subject==="video"?rendered.work_kind!=="video":rendered.work_kind!=="asset_preparation")||digest(qualityWorkInputs(rendered))!==(report.subject==="video"?report.work.render_input_digest:report.work.asset_input_digest))throw Error("quality_work_identity_mismatch");
  signal.throwIfAborted();const proof=await authority.verify(report,rendered,state.document,signal);
  if(!report.artifacts.some(artifact=>canonicalCreationValue(artifact)===canonicalCreationValue(proof.selected_output)))throw Error("quality_output_selector_mismatch");
  if(report.subject==="asset-package"&&canonicalCreationValue(proof.selected_package)!==canonicalCreationValue(report.asset_package))throw Error("quality_asset_package_selector_mismatch");
  return {state,proof,current:qualityWorkCorresponds(rendered,state.document,proof.derived_outputs)};
 }
 async publish(raw:z.infer<typeof publishCreationQualitySchema>,signal:AbortSignal=new AbortController().signal){
  const input=publishCreationQualitySchema.parse(raw),report=input.report;
  if(report.task_session_id!==input.task_session_id)throw Error("quality_report_owner_mismatch");
  const {state,proof,current}=await this.correspondence(report,signal);
  if(state.revision!==input.expected_revision)throw new CreationSessionError("REVISION_CONFLICT");
  if(!current)throw Error("quality_report_stale");
  await this.options.reports.save(report);
  // Immutable report survives a losing publication CAS as historical evidence.
  const publication={report_id:report.id,report_digest:this.options.digest(report),document_revision:state.document.revision,output:proof.selected_output};
  const existing=state.quality_reports?.find(value=>value.report_id===report.id);
  if(existing&&canonicalCreationValue(existing)!==canonicalCreationValue(publication))throw Error("quality_publication_identity_conflict");
  if(existing&&canonicalCreationValue(state.current_quality)===canonicalCreationValue(publication))return publication;
  state.quality_reports=existing?state.quality_reports:[...(state.quality_reports??[]),publication];state.current_quality=publication;state.revision++;
  signal.throwIfAborted();await this.correspondence(report,signal);
  if(!await this.options.sessions.save(creationStateSchema.parse(state),input.expected_revision))throw new CreationSessionError("REVISION_CONFLICT");
  return publication;
 }
 async current(taskSessionId:string,signal:AbortSignal=new AbortController().signal){
  const state=await this.options.sessions.get(taskSessionId),publication=state?.current_quality;if(!state||!publication)return undefined;
  const report=creationQualityReportSchema.parse(await this.options.reports.get(publication.report_id));
  if(report.task_session_id!==taskSessionId||this.options.digest(report)!==publication.report_digest)throw Error("quality_publication_identity_conflict");
  const proof=await this.correspondence(report,signal);
  return {status:proof.current?"current" as const:"stale" as const,report,publication};
 }
}
