import { isStoppedCompositionRun } from "../composition/pipeline.js";
import { assertCreationAdmissionNotCancelled } from "./creation-cancellation.js";
import { creationAdmissionIdentity, creationAdmissionAuthorization } from "@onepix/agent-contracts";
import { createHash } from "node:crypto";
import { frameCutInputSchema,type FrameCutInput,seriesProductionInputSchema,shortDramaPipelineInputSchema,assetPreparationPipelineInputSchema,canonicalCreationValue,creationAssetAnalysisInputSchema,imageToVideoInputSchema,actionTransferInputSchema,standardInputSchema,assetBasedInputSchema,digitalHumanInputSchema,audioTranscriptionInputSchema,type TaskInitializationPort } from "@onepix/application";
import { creationAdmissionSchema } from "@onepix/agent-contracts";
import { pipelineRequestSchema,taskRunSchema,type PipelineCheckpointV1,type PipelineRequestV1,type TaskRunV1,type ResourceScope } from "@onepix/domain";
import { FileCreationJournalStore,FileCreationAdmissionStore,FileCreationSessionStore,FileTaskMetadataInitializer,FsTaskStore,FsTaskWorkspaceStore,FsCheckpointStore } from "@onepix/persistence";
import { frameCutOutputSchema,type FrameCutOutput,isCreationCompositionPipeline,creationCompositionInputSchema,creationCompositionOutputSchema,type CreationCompositionPipelinePort } from "@onepix/pipelines/creation-composition";
const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex"),same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const metadataInitializedPipelines = [
  "standard", "asset-based", "asset.analysis", "digital-human", "image-to-video", "action-transfer",
  "asset-preparation", "short-drama", "series-production", "audio-transcription",
];
/** Original direct/approved entry owner, not metadata as an authorization source. */
export class DesktopCreationTaskInitializer implements TaskInitializationPort{
 readonly #admissions:FileCreationAdmissionStore;readonly #sessions:FileCreationSessionStore;readonly #tasks:FsTaskStore;readonly #workspaces:FsTaskWorkspaceStore;readonly #checkpoints:FsCheckpointStore;
 readonly #journal:FileCreationJournalStore;
 readonly metadata:FileTaskMetadataInitializer;
 constructor(options:{root:string;tasksRoot:string}){this.#journal=new FileCreationJournalStore(options.root);this.#admissions=new FileCreationAdmissionStore(options.root);this.#sessions=new FileCreationSessionStore(options.root);this.#tasks=new FsTaskStore(options.tasksRoot);this.#workspaces=new FsTaskWorkspaceStore(options.tasksRoot);this.#checkpoints=new FsCheckpointStore(options.tasksRoot);this.metadata=new FileTaskMetadataInitializer(options.tasksRoot);}
 async original(rawRun:TaskRunV1,rawRequest?:PipelineRequestV1){return this.#original(rawRun,rawRequest,"running");}
 async completedOriginal(rawRun:TaskRunV1,rawRequest?:PipelineRequestV1){return this.#original(rawRun,rawRequest,"completed");}
 async stoppedFinalizedOriginal(rawRun:TaskRunV1){
  if(!isStoppedCompositionRun(rawRun))throw Error("Stopped original composition required");
  return this.#original(rawRun,undefined,rawRun.status);
 }
 async #original(rawRun:TaskRunV1,rawRequest:PipelineRequestV1|undefined,status:"running"|"completed"|"failed"|"interrupted",allowFull=false){
  const run=taskRunSchema.parse(rawRun);if(!(isCreationCompositionPipeline(run.pipeline_id,run.pipeline_version)||allowFull&&metadataInitializedPipelines.includes(run.pipeline_id)&&run.pipeline_version==="1.0.0")||run.status!==status)throw Error("Original local composition run is unavailable");
  if(run.origin?.kind!=="creation")throw Error("Original composition creation origin is missing");
  const admission=creationAdmissionSchema.parse(await this.#admissions.get(run.origin.operation_id));
  if(admission.operation_id!==run.origin.operation_id||admission.task_session_id!==run.origin.task_session_id)throw Error("Original composition origin differs");
  const {input_digest,identity_digest}=admission;
  if("kind" in admission.request||admission.task_id!==run.task_id||input_digest!==hash(admission.request)||identity_digest!==hash(creationAdmissionIdentity(admission)))throw Error("Original composition admission identity differs");
  const request=pipelineRequestSchema.parse(admission.request);if(isCreationCompositionPipeline(run.pipeline_id,run.pipeline_version)){
    if(admission.source.kind==="direct" && frameCutInputSchema.safeParse(request.input).success) {
      if(admission.provider_snapshot||admission.models.length||admission.estimated_cost.kind!=="known"||admission.estimated_cost.microunits!==0)throw Error("Invalid local cut admission");
    } else creationCompositionInputSchema.parse(request.input);
  }
  if(request.pipeline_id!==run.pipeline_id||request.pipeline_version!==run.pipeline_version||rawRequest&&!same(pipelineRequestSchema.parse(rawRequest),request))throw Error("Original composition request differs");
  const [state,snapshot,workspace,current]=await Promise.all([this.#sessions.get(admission.task_session_id),this.#sessions.getDocument(admission.task_session_id,admission.document.revision),this.#workspaces.load(run.task_id),this.#tasks.loadRun(run.task_id)]);
  const operation=state?.operations.find(v=>v.id===admission.operation_id),scope:ResourceScope=admission.scope==="project"?{kind:"project",project_id:admission.project_id!}:{kind:"global"};
  if(!current||!same(current,run)||!state||!snapshot||!same(snapshot,admission.document)||!workspace||workspace.task_id!==run.task_id||(workspace.project_id?"project":"global")!==admission.scope||workspace.project_id!==admission.project_id||state.session.scope!==admission.scope||state.session.project_id!==admission.project_id||!operation?.dispatched_at||operation.provider_id!=="desktop_pipeline"||(status!=="completed"?["cancelled","succeeded","failed"].includes(operation.status):!["dispatched","running","unknown","succeeded"].includes(operation.status))||status!=="completed"&&operation.cancel_requested_at||operation.input_digest!==admission.input_digest||admission.source.kind==="stage"&&operation.admission_digest!==admission.identity_digest||operation.document_revision!==admission.document.revision||operation.input_revision!==admission.input_revision||operation.capability!==request.pipeline_id||!same(operation.resource_versions,admission.document.resource_bindings)||!same(operation.authorization,creationAdmissionAuthorization(admission)))throw Error("Original composition operation or workspace authority differs");
  if(status!=="completed"){
   if(admission.source.kind==="stage")await assertCreationAdmissionNotCancelled(admission,this.#journal);
   const cancelled=`control_${hash(`cancel_${hash(run.task_id).slice(0,40)}`)}`;
   await this.#journal.visit(admission.task_session_id,event=>{if(event.payload.type==="control.notice"&&(event.event_id===cancelled))throw Error("Original composition cancellation notice exists");});
  }
  return{run,request,scope,admission};
 }
 async prepare({run,request}:{run:TaskRunV1;request?:PipelineRequestV1}){
  if(isCreationCompositionPipeline(run.pipeline_id,run.pipeline_version)){
   const original=await this.original(run,request);await this.metadata.initialize(original);return original.request;
  }
  if(!metadataInitializedPipelines.includes(run.pipeline_id)||run.pipeline_version!=="1.0.0")return request;
  const checkpoint=request?undefined:await this.#checkpoints.load(run.task_id);
  const saved=request??checkpoint?.original_request;
  if(!saved||!request&&(!checkpoint||checkpoint.task_id!==run.task_id||checkpoint.request_sha256!==hash(saved)))throw Error("Original full-pipeline request is unavailable");
  const originalRequest=pipelineRequestSchema.parse(saved);
  if(originalRequest.pipeline_id!==run.pipeline_id||originalRequest.pipeline_version!==run.pipeline_version)throw Error("Original full-pipeline request differs");
  if(run.pipeline_id==="series-production"){if(run.origin?.kind!=="creation")throw Error("Series requires original creation owner");seriesProductionInputSchema.parse(originalRequest.input);}else if(run.pipeline_id==="short-drama"||run.pipeline_id==="asset-preparation"){if(run.origin?.kind!=="creation")throw Error("Production requires original creation owner");(run.pipeline_id==="short-drama"?shortDramaPipelineInputSchema:assetPreparationPipelineInputSchema).parse(originalRequest.input);}else if(run.pipeline_id==="asset.analysis"){if(run.origin?.kind!=="creation")throw Error("Analysis requires original creation owner");creationAssetAnalysisInputSchema.parse(originalRequest.input);}else if(run.pipeline_id==="standard")standardInputSchema.parse(originalRequest.input);else if(run.pipeline_id==="digital-human")digitalHumanInputSchema.parse(originalRequest.input);else if(run.pipeline_id==="image-to-video")imageToVideoInputSchema.parse(originalRequest.input);else if(run.pipeline_id==="action-transfer")actionTransferInputSchema.parse(originalRequest.input);else if(run.pipeline_id==="audio-transcription")audioTranscriptionInputSchema.parse(originalRequest.input);else assetBasedInputSchema.parse(originalRequest.input);
  if(run.origin?.kind==="creation"){
   const original=await this.#original(run,originalRequest,"running",true);
   if(run.pipeline_id==="series-production"){const input=seriesProductionInputSchema.parse(original.request.input),document=original.admission.document;if(document.work_kind!=="series"||input.work.id!==document.id||input.work.revision!==document.revision||input.work.digest!==hash(document)||original.admission.scope!=="project")throw Error("Series original work differs");}
   if(run.pipeline_id==="short-drama"||run.pipeline_id==="asset-preparation"){
    const input=(run.pipeline_id==="short-drama"?shortDramaPipelineInputSchema:assetPreparationPipelineInputSchema).parse(original.request.input),document=original.admission.document;
    if(input.work.id!==document.id||input.work.revision!==document.revision||input.work.digest!==hash(document)||run.pipeline_id==="short-drama"&&document.work_kind!=="video"||run.pipeline_id==="asset-preparation"&&(document.work_kind!=="asset_preparation"||!("plan"in input)||!same(document.preparation,input.plan)))throw Error("Production original work differs");
   }
   await this.metadata.initialize(original);
  }else{
   if(run.origin?.kind!=="standalone")throw Error("Original full-pipeline origin is unavailable");
   const workspace=await this.#workspaces.load(run.task_id);if(!workspace)throw Error("Original full-pipeline workspace is unavailable");
   const scope:ResourceScope=workspace.project_id?{kind:"project",project_id:workspace.project_id}:{kind:"global"};
   await this.metadata.initialize({run,request:originalRequest,scope});
  }
  return originalRequest;
 }
 async recover(run:TaskRunV1,request:PipelineRequestV1|undefined,signal:AbortSignal,publication?:CreationCompositionPipelinePort,expectedFinal?:PipelineCheckpointV1,finalizeCut?:(task:string,input:FrameCutInput,output:FrameCutOutput,signal:AbortSignal)=>Promise<void>):Promise<{mode:"run"|"resume";input:unknown}>{
  signal.throwIfAborted();const original=await this.original(run,request),metadata=await this.metadata.initialize(original),checkpoint=await this.#checkpoints.load(run.task_id);signal.throwIfAborted();
  if(checkpoint&&(checkpoint.task_id!==run.task_id||checkpoint.pipeline_id!==run.pipeline_id||checkpoint.pipeline_version!==run.pipeline_version||checkpoint.request_sha256!==original.admission.input_digest))throw Error("Original composition checkpoint identity differs");
  if(finalizeCut){
   const input=frameCutInputSchema.parse(original.request.input);
   if(original.admission.source.kind!=="direct"||metadata.status==="cancelled"||checkpoint&&
      (!same(checkpoint.context.input,input)||!same(checkpoint.original_request??null,original.request)))throw Error("Invalid original cut");
   if(metadata.status==="completed"||checkpoint?.completed_stage==="finalize"){
    if(!checkpoint||!same(checkpoint.context.output,metadata.result??null))throw Error("Original cut publication changed");
    await finalizeCut(run.task_id,input,frameCutOutputSchema.parse(checkpoint.context.output),signal);
   }
   return {mode:checkpoint?"resume":"run",input};
  }
  if(expectedFinal){
   // The stopped publication was authenticated under the same leases. Once running, only replay its terminal projection.
   if(!checkpoint||checkpoint.next_stage!==null||checkpoint.completed_stage!=="finalize"||metadata.status!=="completed"||
      !same(checkpoint,expectedFinal)||!same(metadata.result,checkpoint.context.output)||!same(checkpoint.original_request??null,original.request))throw Error("Original finalized checkpoint changed");
   return {mode:"resume",input:original.request.input};
  }
  if(metadata.status==="completed"||checkpoint?.completed_stage==="finalize"){
   if(!publication)throw Error("Original completed composition verifier is unavailable");
   const output=creationCompositionOutputSchema.parse(metadata.status==="completed"?metadata.result:checkpoint?.context.output),input=creationCompositionInputSchema.parse(original.request.input);
   const verified=await publication.finalize({task_id:run.task_id,input,receipt_ref:output.receipt_ref},signal);
   if(!same(verified,output))throw Error("Original completed composition publication differs");
  }else if(metadata.status==="cancelled")throw Error("Original composition is cancelled");
  // Absence is classified by the original active operation. Re-entering its stable intent
  // can only reconcile the existing single-use common execution journal, never a new ID.
  return{mode:checkpoint?"resume":"run",input:original.request.input};
 }
}
