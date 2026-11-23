import {verifiedCompositionTitlePolicy} from "../media/composition-execution-service.js";
import { requireVideoCreationQualityReport, requireVideoCreationDocument, type CreationDocumentV2, type AssetCreationQualityReportV2, type AssetPreparationDocumentV2, type VideoCreationQualityReportV2 } from "@onepix/domain";
import {creationAssetAnalysisInputSchema,creationAssetAnalysisEvidenceSchema,creationAssetAnalysisOutputSchema,createSampledVideoContinuity,type CreationAssetAnalysisEvidence,type CreationAssetAnalysisOutput} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import {createHash} from "node:crypto";
import {creationCompositionAnalysisSourceSchema,type CreationCompositionAnalysisSource,type ArtifactStore} from "@onepix/application";
import {CreationQualityService,pipelineRunCompositionIdentitySchema,canonicalCreationValue,qualityRenderInputs,qualityWorkCorresponds,type CreationSessionStore,type CreationQualityReportStore} from "@onepix/application";
import {creationQualityReportSchema,type CreationQualityReportV2,type CreationQualityFindingV2,type VideoCreationDocumentV2,type TaskSessionId} from "@onepix/domain";
import {assessCompositionQuality,compositionSceneSchema} from "@onepix/media";
import {creationCompositionInputSchema} from "@onepix/pipelines/creation-composition";
import {compositionDigest} from "../media/creation-composition-authority.js";
import type {DesktopPipelineRunCompositionPort} from "./full-pipeline-port.js";
import type {DesktopCompletedCompositionPublication} from "./completed-publication.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
function analysisWorkIdentity(work:VideoCreationDocumentV2){
 return {id:work.id,revision:work.revision,digest:compositionDigest(work),render_input_digest:compositionDigest(qualityRenderInputs(work))};
}
export interface DesktopCreationQualityOptions {
 assets?:{verify(report:AssetCreationQualityReportV2,rendered:AssetPreparationDocumentV2,current:AssetPreparationDocumentV2,signal:AbortSignal):Promise<Awaited<ReturnType<import("@onepix/application").CreationQualityAuthority["verify"]>>>};
 readAnalysis?(operationId:string,signal:AbortSignal):Promise<{admission:CreationAdmissionV2;evidence:CreationAssetAnalysisEvidence;output:CreationAssetAnalysisOutput}>;
 artifacts?:Pick<ArtifactStore,"list"|"get">;
 sessions:CreationSessionStore;reports:CreationQualityReportStore;clock:{now():Date};
 readPublication:DesktopPipelineRunCompositionPort["readQualityPublication"];
 readComposition?:(ownerId:string,signal:AbortSignal)=>ReturnType<DesktopCompletedCompositionPublication["readQualityPublication"]>;
 tasks?:Pick<import("@onepix/application").TaskStore,"loadRun">;
}
/** Local report publication shares original composition evidence and the existing session CAS. */
export class DesktopCreationQuality {
 readonly service:CreationQualityService;
 constructor(readonly options:DesktopCreationQualityOptions){
  this.service=new CreationQualityService({sessions:options.sessions,reports:options.reports,digest:compositionDigest,authority:{verify:(report,rendered,current,signal)=>this.verify(report,rendered,current,signal)}});
 }
 private async facts(kind:"pipeline-run"|"creation",ownerId:string,signal:AbortSignal){
  if(kind==="creation"){
   if(!this.options.readComposition)throw Error("quality_composition_reader_missing");
   const {owner,publication}=await this.options.readComposition(ownerId,signal);
   if(owner.id!==ownerId)throw Error("quality_original_publication_mismatch");
   return {publication,document:requireVideoCreationDocument(owner.document),stage:"final" as const,task_session_id:owner.task_session_id,operation_id:owner.parent.operation_id,admission_digest:owner.parent.admission_digest,pointer:{kind,owner_id:owner.id,owner_digest:compositionDigest(owner)}};
  }
  const {owner,publication}=await this.options.readPublication(ownerId,signal),origin=owner.run.origin,creation=owner.snapshots.creation;
  if(origin.kind!=="creation"||!creation||creation.task_session_id!==origin.task_session_id||creation.operation_id!==origin.operation_id||owner.id!==ownerId)throw Error("quality_original_publication_mismatch");
  return {publication,document:requireVideoCreationDocument(owner.document),stage:owner.phase.kind==="storyboard"?"rough_cut" as const:"final" as const,task_session_id:origin.task_session_id,operation_id:origin.operation_id,admission_digest:creation.admission_digest,pointer:{kind,owner_id:owner.id,owner_digest:compositionDigest(owner)}};
 }
 private findings(facts:Awaited<ReturnType<DesktopCreationQuality["facts"]>>,reservedFindingSlots=0){
  const {publication}=facts;
  return assessCompositionQuality({
   document:facts.document,
   artifact:publication.video.artifact,
   evidence:publication.video.evidence,
   scenes:publication.binding.scenes.map(scene=>compositionSceneSchema.parse(scene)),
  },{...verifiedCompositionTitlePolicy(publication),reservedFindingSlots});
 }
 private combinedFindings(facts:Awaited<ReturnType<DesktopCreationQuality["facts"]>>,analysis:readonly CreationQualityFindingV2[]){
  const sampled=analysis.some(finding=>finding.coverage.kind==="sampled"&&finding.coverage.examined_frames>0);
  return [...this.findings(facts,analysis.length).filter(finding=>(!sampled||finding.id!=="visual_content_unavailable")&&!(finding.category==="continuity"&&analysis.some(row=>row.category==="continuity"&&row.id.startsWith(finding.id.replace(/_unavailable$/u,"_analysis_"))))),...analysis];
 }
 private async verify(raw:CreationQualityReportV2,work:CreationDocumentV2,current:CreationDocumentV2,signal:AbortSignal){
  if(raw.subject==="asset-package"){
   if(work.work_kind!=="asset_preparation"||current.work_kind!=="asset_preparation"||!this.options.assets)throw Error("quality_asset_authority_missing");
   return this.options.assets.verify(raw,work,current,signal);
  }
  const report=requireVideoCreationQualityReport(raw),rendered=requireVideoCreationDocument(work);
  const pointer=report.origin.publication;if(!pointer)throw Error("quality_original_publication_missing");
  const facts=await this.facts(pointer.kind,pointer.owner_id,signal),{publication}=facts,derived=[publication.video.artifact,publication.thumbnail.artifact];
  if(facts.task_session_id!==report.task_session_id||facts.operation_id!==report.origin.operation_id||facts.admission_digest!==report.origin.admission_digest||!same(facts.pointer,pointer)||!same(publication.receipt_ref,report.origin.receipt)||!same(report.artifacts,[publication.video.artifact])||!qualityWorkCorresponds(facts.document,rendered,derived))throw Error("quality_original_publication_mismatch");
  const analyses=await Promise.all((report.analysis??[]).map(ref=>this.analysis(ref.operation_id,report,rendered,signal)));
  if(report.stage!==facts.stage||!same(report.findings,this.combinedFindings(facts,analyses.flatMap(row=>row.findings)))||!same(report.analysis??[],analyses.map(row=>row.reference)))throw Error("quality_original_findings_mismatch");
  return {derived_outputs:derived,selected_output:publication.video.artifact};
 }
 private async analysis(operationId:string,report:VideoCreationQualityReportV2,rendered:VideoCreationDocumentV2,signal:AbortSignal){
  if(!this.options.readAnalysis)throw Error("quality_analysis_reader_missing");
  const original=await this.options.readAnalysis(operationId,signal),admission=original.admission;
  if(admission.operation_id!==operationId||admission.task_session_id!==report.task_session_id||"kind" in admission.request||admission.request.pipeline_id!=="asset.analysis"||!admission.provider_snapshot||!same(admission.document,rendered))throw Error("quality_analysis_original_mismatch");
  const input=creationAssetAnalysisInputSchema.parse(admission.request.input),evidence=creationAssetAnalysisEvidenceSchema.parse(original.evidence),output=creationAssetAnalysisOutputSchema.parse(original.output),source=input.source;
  if(input.mode!=="video"||input.video_frame_range||input.transition_frames||source.kind!=="composition-publication"||!same(source,evidence.source.source)||!same(source.artifact,report.artifacts[0])||!same(source.proof.publication,{...report.origin.publication,parent_operation_id:report.origin.operation_id,admission_digest:report.origin.admission_digest,receipt:report.origin.receipt})||evidence.task_id!==admission.task_id||output.task_id!==admission.task_id||output.input_digest!==compositionDigest(input)||evidence.input_digest!==output.input_digest||evidence.mode!==input.mode||evidence.coverage.kind!=="sampled-video"||!evidence.video?.cuts||evidence.video.source_digest!==source.artifact.digest)throw Error("quality_analysis_evidence_mismatch");
  await this.verifyAnalysisSource(source,requireVideoCreationDocument(admission.document),signal);
  const video=evidence.video,cuts=video.cuts!,reference={operation_id:operationId,artifact_digest:source.artifact.digest,configuration_digest:compositionDigest(input),provider_snapshot_digest:admission.provider_snapshot.digest,adapter:evidence.adapter,evidence:output.result_ref};
  const findings:CreationQualityFindingV2[]=video.scenes.map((scene,index)=>{
   const samples=scene.sample_indices.map(n=>video.frames[n]);
   if(samples.some(frame=>!frame)||BigInt(scene.start_pts)<BigInt(video.start_pts)||BigInt(scene.end_pts)>BigInt(video.end_pts)||BigInt(scene.end_pts)<=BigInt(scene.start_pts)||samples.some(frame=>BigInt(frame!.pts)<BigInt(scene.start_pts)||BigInt(frame!.pts)>=BigInt(scene.end_pts)))throw Error("quality_analysis_scene_mismatch");
   const observed=scene.basis==="sampled-visual-evidence"&&samples.length>0;
   return {id:`analysis_${compositionDigest([operationId,index])}`,category:"visual-content",source:"model-judgment",status:observed?"concern":"not-covered",targets:[{kind:"work",id:rendered.id}],interval:{time_base:video.time_base,start_pts:scene.start_pts,end_pts:scene.end_pts},evidence:[output.result_ref,video.native_ref,...samples.map(frame=>frame!.resource)],coverage:{kind:"sampled",examined_frames:samples.length,total_frames:video.decoded_frames,samples:samples.map(frame=>({pts:frame!.pts,duration_ticks:frame!.duration_ticks,frame_index:frame!.frame_index})),unobserved:true,truncated:cuts.capped},uncertainty:"unknown",explanation:observed?`Sampled model observation; unsampled frames are not assessed. ${scene.description}`:"This interval has no observed visual sample. No visual judgment is available.",remedies:[]};
  });
  if(video.continuity){
   const continuity=createSampledVideoContinuity(rendered,video.frames,video.continuity.observations);
   if(!same(continuity,video.continuity))throw Error("quality_analysis_continuity_scope_mismatch");
   for(const [index,requirement] of continuity.requirements.entries()){
    for(const observation of continuity.observations.filter(row=>row.requirement_id===requirement.id)){
     const samples=observation.sample_indices.map(index=>video.frames[index]!),observed=observation.status!=="unavailable";
     findings.push({id:`continuity_scope_${index}_analysis_${compositionDigest([operationId,observation.dimension]).slice(0,40)}`,category:"continuity",source:"model-judgment",status:observed?observation.status==="concern"?"concern":"pass":"not-covered",targets:requirement.shot_ids.map(id=>({kind:"shot",id})),evidence:[output.result_ref,video.native_ref,...samples.map(frame=>frame.resource)],coverage:observed?{kind:"sampled",examined_frames:samples.length,total_frames:video.decoded_frames,samples:samples.map(frame=>({pts:frame.pts,duration_ticks:frame.duration_ticks,frame_index:frame.frame_index})),unobserved:true,truncated:cuts.capped||requirement.uncovered_shot_ids.length>0}:{kind:"unavailable",reason:`Insufficient visible evidence for ${observation.dimension}`},uncertainty:observed?"limited":"unknown",explanation:`Sampled ${observation.dimension} observation for ${requirement.id}; unseen frames remain unassessed. ${observation.explanation}`,remedies:[]});
    }
    if(requirement.uncovered_shot_ids.length)findings.push({id:`continuity_scope_${index}_uncovered_${compositionDigest(operationId).slice(0,40)}`,category:"continuity",source:"hard-check",status:"not-covered",targets:requirement.uncovered_shot_ids.map(id=>({kind:"shot",id})),evidence:[output.result_ref,video.native_ref],coverage:{kind:"unavailable",reason:"These required shots were not sampled within the original analysis frame limit"},uncertainty:"unknown",explanation:`No semantic continuity verdict is available for the unsampled shots in ${requirement.id}.`,remedies:[]});
   }
  }
  if(!findings.length)throw Error("quality_analysis_coverage_missing");
  return {reference,findings};
 }
 async publishAnalysis(taskSessionId:TaskSessionId,operationId:string,signal:AbortSignal){
  const current=await this.current(taskSessionId,signal),state=await this.options.sessions.get(taskSessionId);
  if(!current||current.status!=="current"||!state)throw Error("quality_analysis_current_report_required");
  const base=requireVideoCreationQualityReport(current.report),rendered=await this.options.sessions.getDocument(taskSessionId,base.work.revision);if(!rendered)throw Error("quality_analysis_original_work_missing");
  const ids=[...new Set([...(base.analysis??[]).map(row=>row.operation_id),operationId])].sort();if(ids.length>32)throw Error("quality_analysis_report_limit");
  const analyses=await Promise.all(ids.map(id=>this.analysis(id,base,requireVideoCreationDocument(rendered),signal))),facts=await this.facts(base.origin.publication!.kind,base.origin.publication!.owner_id,signal);
  const references=analyses.map(row=>row.reference),id=`quality_${compositionDigest([base.origin.publication,base.work.digest,references,"quality-v2"])}`;
  const report=await this.options.reports.get(id)??creationQualityReportSchema.parse({...base,id,created_at:this.options.clock.now().toISOString(),analysis:references,findings:this.combinedFindings(facts,analyses.flatMap(row=>row.findings))});
  await this.service.publish({task_session_id:taskSessionId,expected_revision:state.revision,report},signal);return report;
 }
 private async publishFacts(taskSessionId:TaskSessionId,facts:Awaited<ReturnType<DesktopCreationQuality["facts"]>>,signal:AbortSignal){
  const {publication}=facts;if(facts.task_session_id!==taskSessionId)throw Error("quality_original_session_mismatch");
  const state=await this.options.sessions.get(taskSessionId),derived=[publication.video.artifact,publication.thumbnail.artifact];
  const rendered=state&&qualityWorkCorresponds(facts.document,requireVideoCreationDocument(state.document),derived)?state.document:await this.options.sessions.getDocument(taskSessionId,facts.document.revision);
  if(!state||!rendered||!qualityWorkCorresponds(facts.document,requireVideoCreationDocument(rendered),derived))throw Error("quality_original_work_missing");
  const previous=state.current_quality&&await this.options.reports.get(state.current_quality.report_id);
  if(previous?.analysis?.length&&same(previous.origin.publication,facts.pointer)&&previous.work.digest===compositionDigest(rendered)){
   const verified=await this.current(taskSessionId,signal);if(verified?.status==="current")return verified.report;
  }
  const id=`quality_${compositionDigest([facts.pointer,compositionDigest(rendered),"quality-v2"])}`,existing=await this.options.reports.get(id);
  const report=existing??creationQualityReportSchema.parse({subject:"video",schema_version:2,id,task_session_id:taskSessionId,work:{id:rendered.id,revision:rendered.revision,digest:compositionDigest(rendered),render_input_digest:compositionDigest(qualityRenderInputs(requireVideoCreationDocument(rendered)))},stage:facts.stage,policy_version:"quality-v2",created_at:this.options.clock.now().toISOString(),origin:{operation_id:facts.operation_id,admission_digest:facts.admission_digest,receipt:publication.receipt_ref,publication:facts.pointer},artifacts:[publication.video.artifact],findings:this.findings(facts)});
  await this.service.publish({task_session_id:taskSessionId,expected_revision:state.revision,report},signal);return report;
 }
 async publish(taskSessionId:TaskSessionId,ownerId:string,signal:AbortSignal){return this.publishFacts(taskSessionId,await this.facts("pipeline-run",ownerId,signal),signal);}
 async publishComposition(taskSessionId:TaskSessionId,ownerId:string,signal:AbortSignal){return this.publishFacts(taskSessionId,await this.facts("creation",ownerId,signal),signal);}
 async completed(admission:import("@onepix/agent-contracts").CreationAdmissionV2,signal:AbortSignal){
  if("kind" in admission.request||!["standard","asset-based","short-drama","creation.compose"].includes(admission.request.pipeline_id))return;
  const run=await this.options.tasks?.loadRun(admission.task_id);
  if(!run||run.status!=="completed"||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id)throw Error("quality_completed_original_missing");
  let facts:Awaited<ReturnType<DesktopCreationQuality["facts"]>>;
  if(admission.request.pipeline_id==="creation.compose"){
   const input=creationCompositionInputSchema.parse(admission.request.input);facts=await this.facts("creation",input.intent.owner.admission_id,signal);
  }else{
   const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin});facts=await this.facts("pipeline-run",`pipeline_${compositionDigest(identity)}`,signal);
  }
  const state=await this.options.sessions.get(admission.task_session_id);if(!state)throw Error("quality_original_session_missing");
  if(!qualityWorkCorresponds(facts.document,requireVideoCreationDocument(state.document),[facts.publication.video.artifact,facts.publication.thumbnail.artifact]))return;
  await this.publishFacts(admission.task_session_id,facts,signal);
 }
 /** Pin a fresh review source only from the exact currently selected authenticated output. */
 async analysisSource(taskSessionId:TaskSessionId,artifact:import("@onepix/domain").ArtifactRef,signal:AbortSignal){
  return (await this.readCurrentAnalysisSource(taskSessionId,artifact,signal)).source;
 }
 async readCurrentAnalysisSource(taskSessionId:TaskSessionId,artifact:import("@onepix/domain").ArtifactRef,signal:AbortSignal,maxSourceBytes?:number){
  const current=await this.current(taskSessionId,signal),state=await this.options.sessions.get(taskSessionId);
  if(!current||current.status!=="current"||!state||!same(current.publication,state.current_quality))throw Error("quality_analysis_current_report_required");
  if(!same(current.publication.output,artifact)||!current.report.artifacts.some(ref=>same(ref,artifact)))throw Error("quality_analysis_output_mismatch");
  const work=requireVideoCreationDocument(state.document);
  const report=requireVideoCreationQualityReport(current.report),pointer=report.origin.publication!;
  const facts=await this.facts(pointer.kind,pointer.owner_id,signal);
  const source=creationCompositionAnalysisSourceSchema.parse({kind:"composition-publication",artifact,proof:{schema_version:1,task_session_id:taskSessionId,scope:state.session.scope==="global"?{kind:"global"}:{kind:"project",project_id:state.session.project_id},work:analysisWorkIdentity(work),publication:{...pointer,parent_operation_id:facts.operation_id,admission_digest:facts.admission_digest,receipt:facts.publication.receipt_ref},record:facts.publication.video.record}});
  const verified=await this.verifyAnalysisSource(source,work,signal,maxSourceBytes);
  if(!same(state,await this.options.sessions.get(taskSessionId)))throw Error("quality_analysis_current_work_changed");
  signal.throwIfAborted();
  return verified;
 }
 /** A report may still correspond across revisions. Returning evidence requires the exact observed work. */
 async assertCurrentAnalysisSource(source:CreationCompositionAnalysisSource,signal:AbortSignal){
  const {task_session_id,work,publication}=source.proof;
  const current=await this.current(task_session_id,signal),state=await this.options.sessions.get(task_session_id);
  if(current?.status!=="current"||!state||state.document.work_kind!=="video"||
     !same(current.publication,state.current_quality)||!same(current.publication.output,source.artifact)||
     !same(work,analysisWorkIdentity(state.document)))throw Error("creation_media_inspection_publication_changed");
  const report=requireVideoCreationQualityReport(current.report);
  const {receipt,parent_operation_id,admission_digest,...pointer}=publication;
  if(!same(report.origin.publication,pointer)||!same(report.origin.receipt,receipt)||
     report.origin.operation_id!==parent_operation_id||report.origin.admission_digest!==admission_digest)throw Error("creation_media_inspection_publication_changed");
  signal.throwIfAborted();
 }
 /** Original admitted work/output and guarded bytes. This read never grants a new analysis effect. */
 async verifyAnalysisSource(raw:CreationCompositionAnalysisSource,admitted:VideoCreationDocumentV2,signal:AbortSignal,maxSourceBytes?:number){
  const source=creationCompositionAnalysisSourceSchema.parse(raw),proof=source.proof;
  if(maxSourceBytes!==undefined&&proof.record.size>maxSourceBytes)throw Error("quality_analysis_source_byte_limit");
  const state=await this.options.sessions.get(proof.task_session_id),stored=await this.options.sessions.getDocument(proof.task_session_id,proof.work.revision);
  if(!state||!stored||!same(stored,admitted)||!same(proof.work,analysisWorkIdentity(admitted))||state.document.id!==admitted.id||!same(proof.scope,state.session.scope==="global"?{kind:"global"}:{kind:"project",project_id:state.session.project_id}))throw Error("quality_analysis_work_mismatch");
  const facts=await this.facts(proof.publication.kind,proof.publication.owner_id,signal),publication=facts.publication;
  if(facts.task_session_id!==proof.task_session_id||!same(proof.publication,{...facts.pointer,parent_operation_id:facts.operation_id,admission_digest:facts.admission_digest,receipt:publication.receipt_ref})||!same(source.artifact,publication.video.artifact)||!same(proof.record,publication.video.record)||!qualityWorkCorresponds(facts.document,admitted,[publication.video.artifact,publication.thumbnail.artifact]))throw Error("quality_analysis_publication_mismatch");
  const artifacts=this.options.artifacts;if(!artifacts)throw Error("quality_analysis_artifact_reader_missing");
  signal.throwIfAborted();
  const record=(await artifacts.list(source.artifact.task_id)).find(row=>row.path===proof.record.path),bytes=await artifacts.get(source.artifact.task_id,proof.record.path);
  if(!record||!same(record,proof.record)||!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==source.artifact.digest)throw Error("quality_analysis_output_bytes_mismatch");
  signal.throwIfAborted();return {source,bytes,mediaType:"video/mp4" as const};
 }
 current(taskSessionId:TaskSessionId,signal:AbortSignal){return this.service.current(taskSessionId,signal);}
}
