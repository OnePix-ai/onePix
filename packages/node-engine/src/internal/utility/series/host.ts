import {usesNativeAudio} from "@onepix/application";
import {taskOwnershipScope} from "@onepix/domain";
import {assessNativeSeriesEpisode} from "./episode-assessment.js";
import {assertCreationAdmissionNotCancelled} from "../task-session/creation-cancellation.js";
import {NativeSeriesDependencies} from "./dependencies.js";
import {verifySeriesSourceTexts} from "./source-texts.js";
import {z} from "zod";
import {seriesCreationDocumentSchema,episodeInputSnapshotSchema,screenplaySchema,seriesRunJournalSchema,resourceRefSchema,type ResourceRef} from "@onepix/domain";
import {CreationOperationService,deriveSeriesDelivery,seriesProductionInputSchema,seriesDeliverySchema,seriesAssessmentSchema,assessSeriesDelivery,seriesEpisodeSelectionDigest,shortDramaPipelineInputSchema,type ArtifactStore,type SeriesAudioCue,type SeriesDeliveryV1,type SeriesProductionInputV1} from "@onepix/application";
import {creationAdmissionAuthorization,creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {BoundedSeriesScriptAdapter} from "@onepix/agent-runtime";
import {FileSeriesRunStore,FileWorkspaceOwnerStore,type TaskResourceStore,type ProjectOutputIntentStore,type ProjectRepository} from "@onepix/persistence";
import {assetPreparationPipelineOutputSchema,shortDramaPipelineOutputSchema,type SeriesProductionServices,seriesProductionOutputSchema} from "@onepix/pipelines";
import type {ProviderRegistryLease} from "@onepix/model-ports";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import {NativeSeriesChildAuthority} from "../task-session/creation-series-proof.js";
import {NativeProductionFiles,productionDigest,productionBytesDigest} from "../short-drama/files.js";
import {NativeProductionStageStore} from "../short-drama/records.js";
import {resolveNativeDramaCapabilities} from "../short-drama/capabilities.js";
import type {NativeRetainedScreenplayReader} from "../short-drama/retained-screenplay.js";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
import type {NativeAssetPackageReader} from "../assets/package-reader.js";
import type {NativeAssetPackageHydration} from "../assets/hydration-owner.js";
import type {ProjectOutputPublisher} from "../project-output-publisher.js";
import {NativeSeriesPlanStore} from "./plan-store.js";
import {NativeSeriesChildEntry} from "./child-entry.js";
import {NativeSeriesSourceAuthority} from "./source-authority.js";
import {NativeSeriesExecutionOwner} from "./execution-owner.js";
import {NativeSeriesScriptOwner,buildSeriesScriptRequest} from "./script-owner.js";
import {NativeSeriesPreparationOwner} from "./preparation-owner.js";
import {NativeSeriesSharedAssets} from "./shared-assets.js";
import {NativeSeriesDeliveryOwner} from "./delivery-owner.js";
import {inspectSeriesEpisodeAudio,readDramaEpisodeAudioGaps} from "./episode-audio-delivery.js";
import {createUtilitySeriesProductionTaskServiceFactory} from "./services.js";
import {retainSeriesNativePublication,verifySeriesNativePublication} from "./native-publication.js";
import type { NativeSeriesRecovery } from "./recovery-owner.js";
import { NativeSeriesEpisodeResume } from "./episode-resume.js";
import type { NativeSeriesEpisodeCheckpointRecovery } from "./episode-checkpoint-recovery.js";
import type { NativeSeriesPublicationRecovery } from "./publication-recovery.js";

import type { NativeSeriesEpisodeSupplementResult } from "./episode-supplement-result.js";
import { adoptedEpisodeAssessment, type NativeSeriesEpisodeAdoption, type RetainedEpisodeDelivery } from "./episode-adoption.js";
import {NativeSeriesIterationBaseline} from "./iteration-baseline.js";

interface Options {
 root:string;entry():DesktopCreationEntry;resources:TaskResourceStore;artifacts:ArtifactStore;manifest:StandardArtifactManifestRegistry;projects:Pick<ProjectRepository,"get">;packages:NativeAssetPackageReader;intents:Pick<ProjectOutputIntentStore,"load">;publisher:Pick<ProjectOutputPublisher,"complete">;
 retained:Pick<NativeRetainedScreenplayReader,"adopt">;
 audioComposition?: NonNullable<ConstructorParameters<typeof NativeSeriesSourceAuthority>[0]["composition"]>;
 inspectImage?:ConstructorParameters<typeof NativeAssetPackageHydration>[0]["inspectImage"];
 publish(taskId:string,signal:AbortSignal,verify:()=>Promise<void>):Promise<void>;
 /** Production assembly verifies an optional original current standalone user acceptance. Tests substitute this port explicitly. */
 acceptance:{assertCurrent(root:CreationAdmissionV2,signal:AbortSignal):Promise<void>};
 afterCheckpoint?:NonNullable<SeriesProductionServices["series"]["afterCheckpoint"]>;
 recovery?: () => NativeSeriesRecovery;
 episodeSupplementResult?: () => NativeSeriesEpisodeSupplementResult;
 episodeAdoption?: () => Pick<NativeSeriesEpisodeAdoption, "readProjection">;
 checkpointRecovery?: () => NativeSeriesEpisodeCheckpointRecovery;
 publicationRecovery?: () => NativeSeriesPublicationRecovery;
}
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b);
const environment=z.object({schema_version:z.literal(1),project_id:z.string(),root_identity:z.string(),revision:z.number().int().nonnegative(),manifest:resourceRefSchema,provider_snapshot_digest:z.string()}).strict();
/** Actual desktop assembly over the existing owners. No SDK, alternate queue or second budget ledger. */
export class NativeSeriesHost {
 readonly episodeResume: NativeSeriesEpisodeResume;
 readonly options:Options;readonly authority:NativeSeriesChildAuthority;readonly children:NativeSeriesChildEntry;readonly sources:NativeSeriesSourceAuthority;readonly factory:ReturnType<typeof createUtilitySeriesProductionTaskServiceFactory>;
 constructor(options:Options){this.options=options;this.episodeResume=new NativeSeriesEpisodeResume(this,new FileSeriesRunStore(options.root));this.authority=new NativeSeriesChildAuthority({originalAdmission:id=>options.entry().originalAdmission(id),readPlan:async(root,node,signal,reference)=>reference?this.plans(root).readOriginal(reference,signal):this.plans(root).forNode(node,signal),readJson:(reference,signal)=>this.json(reference,signal)});this.children=new NativeSeriesChildEntry({entry:options.entry,resources:options.resources,plans:root=>this.plans(root),authority:this.authority,checkpointRecovery:this.episodeResume,publication:{retain:(admission,signal)=>retainSeriesNativePublication({...options,task_id:admission.task_id,authorize:async()=>{await this.authority.resolve(admission,signal);}},signal),verify:(admission,reference,signal)=>verifySeriesNativePublication({...options,task_id:admission.task_id},reference,signal)},authorizeRoot:(root,signal,purpose)=>this.authorize(root,signal,purpose)});this.sources=new NativeSeriesSourceAuthority({root:options.root,authority:this.authority,iteration:new NativeSeriesIterationBaseline({host:this}),plans:{readJson:(ref,signal)=>this.json(ref,signal)},...(options.audioComposition?{composition:options.audioComposition}:{}),authorizeRoot:(root,signal)=>this.authorize(root,signal,"read")});this.factory=createUtilitySeriesProductionTaskServiceFactory({create:(task,lease)=>this.actors(task,lease),...(options.afterCheckpoint?{afterCheckpoint:options.afterCheckpoint}:{})});}
 private stages(root:CreationAdmissionV2){return new NativeProductionStageStore({admission:root,artifacts:this.options.artifacts,originalAdmission:id=>this.options.entry().originalAdmission(id)});}
 private files(root:CreationAdmissionV2){return new NativeProductionFiles({...this.options,task_id:root.task_id,admit:()=>this.authorize(root,new AbortController().signal,"retain")});}
 async json(reference:ResourceRef,signal:AbortSignal){const data=await this.options.resources.resolve(reference,signal);if(data.mediaType!=="application/json"||data.bytes.length>1_000_000||productionBytesDigest(data.bytes)!==reference.digest)throw Error("series_original_resource_changed");return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data.bytes)) as unknown;}
 plans(root:CreationAdmissionV2){return new NativeSeriesPlanStore({task_id:root.task_id,resources:this.options.resources,stages:this.stages(root),authorize:signal=>this.authorize(root,signal,"retain")});}
 async episodePresentation(child:CreationAdmissionV2,signal:AbortSignal){
  const proof=child.series_parent;
  if(!proof||"kind"in child.request||child.request.pipeline_id!=="short-drama")return undefined;
  signal.throwIfAborted();
  const entry=this.options.entry();
  try{
   const [original,root]=await Promise.all([entry.originalAdmission(child.task_id),entry.originalAdmission(proof.task_id)]);
   if(!original||!same(original,child)||!root||root.identity_digest!==proof.identity_digest||root.operation_id!==proof.operation_id||
      root.scope!==child.scope||root.project_id!==child.project_id||"kind"in root.request||root.request.pipeline_id!=="series-production")return undefined;
   const plan=await this.plans(root).readOriginal(proof.plan,signal),node=plan.value.nodes.find(row=>row.id===proof.node_id);
   if(!node?.episode_id||node.pipeline_id!=="short-drama"||!same(await this.json(node.request,signal),child.request))return undefined;
   const manifest=seriesProductionInputSchema.shape.manifest.parse((root.request.input as {manifest?:unknown}).manifest);
   const episode=manifest.episodes.find(row=>row.episode_id===node.episode_id);
   signal.throwIfAborted();
   return episode&&{series_title:manifest.title,episode_number:episode.display_number};
  }catch{signal.throwIfAborted();return undefined;}
 }
 async authorize(root:CreationAdmissionV2,signal:AbortSignal,purpose:"read"|"dispatch"|"retain"|"cancel",retainedDelivery?:ResourceRef){
  signal.throwIfAborted();const entry=this.options.entry(),original=await entry.originalAdmission(root.task_id),state=await entry.sessions.get(root.task_session_id),operation=state?.operations.find(row=>row.id===root.operation_id),run=await entry.dependencies.tasks.loadRun(root.task_id);if(!same(original??null,root)||root.series_parent||root.document.work_kind!=="series"||root.scope!=="project"||!root.project_id||"kind"in root.request||root.request.pipeline_id!=="series-production"||root.identity_digest!==productionDigest(creationAdmissionIdentity(root))||root.input_digest!==productionDigest(root.request)||!state||!operation||state.document.id!==root.document.id||state.session.scope!==root.scope||state.session.project_id!==root.project_id)throw Error("series_original_root_changed");
  if(purpose==="dispatch"&&(!same(state.document,root.document)||state.session.phase!=="working"||state.session.pending_review||operation.cancel_requested_at||!["running","dispatched"].includes(operation.status)||run?.status!=="running"))throw Error("series_original_root_not_live");
  if(purpose==="read"&&(retainedDelivery||!same(state.document,root.document))){
   const ref=retainedDelivery??(state.document.work_kind==="series"?state.document.series.delivery:undefined);
   if(!ref||ref.task_id!==root.task_id||run?.status!=="completed"||operation.status!=="succeeded")throw Error("series_original_root_changed");
   const event=(await entry.dependencies.events?.read(root.task_id))?.findLast(row=>row.kind==="pipeline"&&row.event.type==="pipeline.completed");
   if(event?.kind!=="pipeline"||event.event.type!=="pipeline.completed")throw Error("series_original_delivery_event_missing");
   const terminal=seriesProductionOutputSchema.parse(event.event.output),output=seriesDeliverySchema.parse(await this.json(ref,signal));
   if(!same(terminal.delivery_reference,ref)||!same(terminal.delivery,output))throw Error("series_original_root_changed");
   const adopted=await this.buildDocument(root,output,ref,signal),receiptId=`adopt_${productionDigest(root.operation_id)}`;
   const receipt=state.receipts.find(row=>row.operation_id===receiptId);
   if(!receipt||receipt.document_revision!==adopted.revision||state.document.revision<adopted.revision||
       receipt.revision>state.revision||!same(await entry.sessions.store.getDocument(root.task_session_id,adopted.revision),adopted))throw Error("series_original_root_changed");
   const command={task_session_id:root.task_session_id,operation_id:receiptId,document:adopted};
   const identity=root.source.kind==="stage"&&!root.document.series.delivery?{kind:"revise_document",...command}:
    {kind:"adopt_completed_document",...command,pipeline_operation_id:root.operation_id};
   if(receipt.command_identity!==productionDigest(identity))throw Error("series_original_root_changed");
  }
  if(purpose==="read"||purpose==="dispatch"){if(root.workspace_output_owner){const owner=await new FileWorkspaceOwnerStore(this.options.root).get(root.task_session_id);if(!owner||owner.revoked||owner.source_read_revoked||owner.original_sha256!==root.workspace_output_owner.original_sha256)throw Error("series_root_scope_revoked");}if(purpose==="dispatch"){const saved=await this.stages(root).readSnapshot("series_environment",signal);if(saved){const env=environment.parse(saved),project=await this.options.projects.get(root.project_id);if(!project||project.root_identity!==env.root_identity||project.revision!==env.revision)throw Error("series_root_scope_revoked");}}}
 }
 /** Reconcile the stopped original coordinator before any child or checkpoint can advance. */
 async resumeRoot(root:CreationAdmissionV2,signal:AbortSignal){
  const entry=this.options.entry(),verify=async()=>{await this.authorize(root,signal,"read");const state=await entry.sessions.get(root.task_session_id),operation=state?.operations.find(row=>row.id===root.operation_id),run=await entry.dependencies.tasks.loadRun(root.task_id),metadata=await entry.dependencies.tasks.loadMetadata(root.task_id),snapshot=await entry.dependencies.savedSnapshots?.loadForTask(root.task_id);
   if(!state||!operation||!same(state.document,root.document)||state.session.phase!=="working"||state.session.pending_review||operation.cancel_requested_at||!same(operation.authorization,creationAdmissionAuthorization(root))||!run||!["failed","interrupted"].includes(run.status)||run.origin?.kind!=="creation"||run.origin.operation_id!==root.operation_id||run.origin.task_session_id!==root.task_session_id||"kind"in root.request||run.pipeline_id!=="series-production"||run.pipeline_version!==root.request.pipeline_version||metadata?.created_at!==run.created_at||!same(metadata?.input,root.request.input)||!snapshot||!root.provider_snapshot||snapshot.snapshot_id!==root.provider_snapshot.id||productionDigest(snapshot)!==root.provider_snapshot.digest)throw Error("series_original_recovery_proof");
   await assertCreationAdmissionNotCancelled(root,entry.journal);const saved=await this.stages(root).readSnapshot("series_environment",signal);if(saved){const env=environment.parse(saved),project=await this.options.projects.get(root.project_id!);if(!project||project.root_identity!==env.root_identity||project.revision!==env.revision||env.provider_snapshot_digest!==root.provider_snapshot.digest)throw Error("series_root_scope_revoked");}
  };await verify();const service=new CreationOperationService({admission:entry.recoveryAdmission(),store:entry.sessions.store,clock:entry.dependencies.clock,authorization:{resolve:async()=>({scope:root.scope,project_id:root.project_id!,capabilities:["series-production"],...creationAdmissionAuthorization(root)})},port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>{throw Error("series_recovery_submit_forbidden");},lookup:async()=>({status:"unknown"})}});await service.beginNativePipelineRecovery({task_session_id:root.task_session_id,operation_id:root.operation_id,provider_task_id:root.task_id},verify);
 }
 private reusableScriptRequest(root:CreationAdmissionV2) {
  if(root.scope!=="project"||!root.project_id||root.series_parent||root.document.work_kind!=="series"||!root.provider_snapshot||
     "kind" in root.request||root.request.pipeline_id!=="series-production")return undefined;
  const input=seriesProductionInputSchema.parse(root.request.input);
  if(input.recovery||!input.script_model||input.scripts.some(row=>row.retained_screenplay)||
     input.manifest.project_id!==root.project_id||input.work.id!==root.document.id||
     input.work.revision!==root.document.revision||input.work.digest!==productionDigest(root.document))return undefined;
  return {request:buildSeriesScriptRequest(input,root.provider_snapshot.digest),selection:input.script_model};
 }
 private async priorScriptBundle(root:CreationAdmissionV2,key:string,signal:AbortSignal):Promise<unknown|undefined>{
  const current=this.reusableScriptRequest(root),delivery=root.document.work_kind==="series"?root.document.series.delivery:undefined;
  if(!current||productionDigest(current.request)!==key||!delivery||delivery.task_id===root.task_id)return undefined;
  const previous=await this.options.entry().originalAdmission(delivery.task_id);
  if(!previous||previous.task_id!==delivery.task_id||previous.task_session_id!==root.task_session_id||
     previous.project_id!==root.project_id||previous.document.id!==root.document.id||previous.document.revision>=root.document.revision||
     !same(previous.provider_snapshot,root.provider_snapshot))return undefined;
  const original=this.reusableScriptRequest(previous);
  if(!original||!same(original.selection,current.selection)||!same(original.request,current.request))return undefined;
  await this.authorize(previous,signal,"read");
  return this.stages(previous).readSnapshot(`series_script_bundle_${key}`,signal);
 }
 /** Verify the selected prior preparation through the same deterministic script replay. */
 async canReusePriorScripts(root:CreationAdmissionV2,signal:AbortSignal):Promise<boolean>{
  signal.throwIfAborted();
  try{
   const current=this.reusableScriptRequest(root);
   if(!current||root.document.work_kind!=="series"||!root.document.series.delivery)return false;
   await this.authorize(root,signal,"read");
   const key=productionDigest(current.request),bundle=await this.priorScriptBundle(root,key,signal);
   if(bundle===undefined)return false;
   const owner=new NativeSeriesScriptOwner({
    authorize:(_input,active)=>this.authorize(root,active,"read"),
    model:{prepare:async()=>{throw Error("series_script_reuse_model_forbidden");}},
    retained:{read:async digest=>digest===key?bundle:undefined,save:async()=>{throw Error("series_script_reuse_write_forbidden");}},
   });
   await owner.prepare(current.request,signal);
   return true;
  }catch{
   signal.throwIfAborted();
   return false;
  }
 }
 private async assertScriptCallsSettled(root: CreationAdmissionV2, signal: AbortSignal) {
  signal.throwIfAborted();
  const state = await this.options.entry().sessions.get(root.task_session_id);
  const operation = state?.operations.find(row => row.id === root.operation_id);
  if (!operation || operation.input_digest !== root.input_digest ||
      !same(operation.authorization, creationAdmissionAuthorization(root))) {
   throw Error("series_original_root_changed");
  }
  // A revised script body has a new call ID. Preserve the original unknown-call fence across revisions.
  if (operation.provider_calls?.some(call => call.capability === "text" && call.provider_task_id === root.task_id &&
      (call.status !== "succeeded" || call.result_ref?.task_id !== root.task_id ||
       call.provider_snapshot_digest !== root.provider_snapshot?.digest))) {
   throw Error("creation_provider_outcome_unknown");
  }
  signal.throwIfAborted();
 }
 private async sourcesCurrent(root:CreationAdmissionV2,signal:AbortSignal){const input=seriesProductionInputSchema.parse((root.request as {input:unknown}).input);await verifySeriesSourceTexts(input,{read:(ref,active)=>this.options.resources.resolve(ref,active),authorize:async(ref,active)=>{await this.authorize(root,active,"dispatch");if(ref.task_id===root.task_id)return;const proof=root.workspace_output_owner,owner=proof&&await new FileWorkspaceOwnerStore(this.options.root).get(root.task_session_id);if(!proof||!owner||owner.revoked||owner.source_read_revoked||proof.task_id!==ref.task_id||owner.task_id!==ref.task_id||owner.original_sha256!==proof.original_sha256||owner.scope.kind!==root.scope||owner.scope.kind==="project"&&owner.scope.project_id!==root.project_id)throw Error("series_original_source_scope_denied");}},signal);}
 private async preflight(root:CreationAdmissionV2,lease:ProviderRegistryLease,signal:AbortSignal){await this.authorize(root,signal,"dispatch");const input=seriesProductionInputSchema.parse((root.request as {input:unknown}).input);if(!root.provider_snapshot||root.provider_snapshot.id!==lease.snapshot_id||root.provider_snapshot.digest!==productionDigest(lease.snapshot))throw Error("series_original_snapshot_changed");if(input.repair_limits.paid_rounds>0&&root.source.kind!=="approved_plan")throw Error("series_paid_repair_original_grant_required");await this.options.acceptance.assertCurrent(root,signal);await this.sourcesCurrent(root,signal);const project=await this.options.projects.get(root.project_id!);if(!project?.root_identity)throw Error("series_root_unbound");if(root.workspace_output_owner){const owner=await new FileWorkspaceOwnerStore(this.options.root).get(root.task_session_id);if(!owner||owner.root_identity!==project.root_identity||owner.root_revision!==project.revision)throw Error("series_root_scope_revoked");}
  const recovered = input.recovery ? await this.options.recovery?.().approved(root,signal) : undefined;
  if (input.recovery && !recovered) throw Error("series_recovery_approval_required");
  let scriptCalls=input.scripts.filter(row=>!row.retained_screenplay).length;
  if(!recovered&&scriptCalls){
   if(await this.canReusePriorScripts(root,signal))scriptCalls=0;
   else{
    if(!input.script_model)throw Error("series_script_model_selection_required");
    lease.resolveText(input.script_model);
   }
  }
  // Before script generation only admitted ordered slots/cast constrain authorship. No synthetic screenplay grants media semantics.
  buildSeriesScriptRequest(input,root.provider_snapshot.digest);
  if (!recovered) for(const episode of input.episodes){const source=input.scripts.find(row=>row.context.outline.episode_id===episode.episode_id);if(source?.retained_screenplay){const actual=await this.options.retained.adopt(root,source.retained_screenplay,signal),script=screenplaySchema.parse(actual.adopted.value);resolveNativeDramaCapabilities(shortDramaPipelineInputSchema.parse({...episode.recipe,work:input.work,screenplay:{kind:"inline",value:script},asset_preparation:input.shared_assets}),lease,script);}}

  const state=(await this.options.entry().sessions.get(root.task_session_id))!,used=new Set([...(state.model_calls??[]).map(row=>row.call_id),...state.operations.flatMap(row=>(row.provider_calls??[]).map(call=>call.id))]).size,calls=recovered ? recovered.approval.episodes.reduce((count, row) => {
   if (row.kind === "retained_export") return count;
   const recipe = input.episodes.find(episode => episode.episode_id === row.episode_id)!.recipe;
   return count + recipe.shots.length * (recipe.video.dialogue_route === "postprocess" ? 3 : 2) + row.decisions.filter(cue => cue.kind === "synthesize").length;
  }, 0) : scriptCalls+input.shared_assets.plan.assets.reduce((n,row)=>n+row.nodes.filter(node=>node.kind==="generate").length,0)+input.episodes.reduce((n,row)=>n+row.recipe.shots.length*2+row.recipe.shots.reduce((m,shot)=>m+(usesNativeAudio(row.recipe,shot)?0:shot.dialogue_cues.length)*(row.recipe.video.dialogue_route==="postprocess"?2:1),0),0),maximum=root.budget.max_calls;if(maximum!==null&&used+calls>maximum)throw Error("series_original_allowance_insufficient");
  const manifest=await this.files(root).putJson(input.manifest,signal);await this.stages(root).retain("series_environment",environment.parse({schema_version:1,project_id:root.project_id,root_identity:project.root_identity,revision:project.revision,manifest,provider_snapshot_digest:root.provider_snapshot.digest}),signal);
 }
 async publicationOwner(admission:CreationAdmissionV2,workspace:import("@onepix/domain").TaskWorkspaceRecordV1):Promise<import("../task-session/workspace-publication-owner.js").WorkspacePublicationOwner|undefined>{
  if(!admission.series_parent&&("kind"in admission.request||admission.request.pipeline_id!=="series-production"))return undefined;
  const signal=new AbortController().signal,root=admission.series_parent?await this.authority.resolve(admission,signal):admission;
  await this.authorize(root,signal,"retain");
  const env=environment.parse(await this.stages(root).readSnapshot("series_environment",signal));
  const destination=await this.options.entry().dependencies.metadata.get(admission.task_session_id);
  if(!destination||destination.task_session_id!==admission.task_session_id||destination.output_policy!==workspace.output_policy||destination.project_id!==workspace.project_id||workspace.task_id!==admission.task_id||taskOwnershipScope(workspace).kind!==admission.scope||workspace.project_id!==admission.project_id||env.project_id!==root.project_id)throw Error("series_publication_scope_revoked");
  let output_owner_task_id=admission.task_id,ownerWorkspace=workspace;
  if(root.workspace_output_owner){
   const owner=await new FileWorkspaceOwnerStore(this.options.root).get(root.task_session_id);
   if(!owner||owner.revoked||owner.scope.kind!==root.scope||(owner.scope.kind==="project"?owner.scope.project_id:undefined)!==root.project_id||owner.original_sha256!==root.workspace_output_owner.original_sha256||owner.root_identity!==env.root_identity||owner.root_revision!==env.revision)throw Error("series_publication_scope_revoked");
   if(!admission.series_parent){
    output_owner_task_id=owner.task_id;
    const original=await this.options.entry().dependencies.workspaces.load(owner.task_id);
    if(!original||original.task_id!==owner.task_id||taskOwnershipScope(original).kind!==root.scope||original.project_id!==root.project_id||original.output_policy!==(owner.source==="initialization"?root.scope:destination.output_policy))throw Error("series_publication_scope_revoked");
    ownerWorkspace=workspace.output_policy===root.scope?original:{...workspace,task_id:owner.task_id};
   }
  }
  // Source project fences cannot fence a separately selected global destination.
  // The publisher captures and rechecks that destination's own root and lease.
  return {output_owner_task_id,workspace:ownerWorkspace,...(workspace.output_policy===root.scope?{expected_root_identity:env.root_identity,expected_root_revision:env.revision}:{})};
 }
 private async episodeOutput(root:CreationAdmissionV2,node:import("@onepix/domain").SeriesRunNodeV1,signal:AbortSignal,cues:readonly SeriesAudioCue[]=[]){
  if(!node.result)throw Error("series_child_original_result");
  const {admission,output:rawOutput,project_publication}=await this.children.readCompleted(node.result,signal);
  if(admission.series_parent?.task_id!==root.task_id||admission.series_parent.node_id!==node.id||admission.task_id!==node.task_id)throw Error("series_child_original_root");
  if(!project_publication)throw Error("series_child_original_publication_missing");
  const output=shortDramaPipelineOutputSchema.parse(rawOutput),audio_gaps=await readDramaEpisodeAudioGaps({
   cues,root,child:admission,output,read:(reference,active)=>this.json(reference,active),
  },signal);
  return{final_video:output.final_video,thumbnail:output.thumbnail,publication:output.publication,assessment:output.assessment,project_publication,...(audio_gaps.length?{audio_gaps}:{})};
 }
 private deliveryChildren(root:CreationAdmissionV2,input:SeriesProductionInputV1){
  const cues=(episodeId:string|undefined)=>input.episodes.find(episode=>episode.episode_id===episodeId)?.audio_cues??[];
  return{
   read:(node:import("@onepix/domain").SeriesRunNodeV1,signal:AbortSignal)=>this.episodeOutput(root,node,signal,cues(node.episode_id)),
   missingAudio:(episodeId:string)=>inspectSeriesEpisodeAudio(cues(episodeId),root.document.artifacts),
  };
 }
 async currentAssessment(id:string,signal:AbortSignal){const entry=this.options.entry(),state=await entry.sessions.get(id);if(!state||state.document.work_kind!=="series"||!state.document.series.delivery)return undefined;const ref=state.document.series.delivery,root=await entry.originalAdmission(ref.task_id);if(!root||root.task_session_id!==id||root.document.id!==state.document.id)throw Error("series_assessment_original_root");await this.authorize(root,signal,"read");const original=seriesDeliverySchema.parse(await this.json(ref,signal)),supplement=await this.options.episodeSupplementResult?.().readProjection(root,signal,ref);
  const {status:_status,digest:_digest,...body}=original;
  const adoption=await this.options.episodeAdoption?.().readProjection(root,signal);
  const delivery=adoption?.delivery??(supplement?await deriveSeriesDelivery({...body,episodes:supplement.episodes}):original);
  const assessment=await this.assessment(root,delivery,signal,adoption?.selected,adoption?.retained);return{current:assessment.episodes.every(row=>row.current),assessment};}
 private async assessment(root:CreationAdmissionV2,delivery:SeriesDeliveryV1,signal:AbortSignal,adopted?:ReadonlyMap<string,unknown>,retained?:ReadonlyMap<string,RetainedEpisodeDelivery>){const journal=seriesRunJournalSchema.parse(await this.json(delivery.journal,signal)),episodes=[];for(const episode of delivery.episodes){const previous=retained?.get(episode.episode_id),owner=previous?seriesRunJournalSchema.parse(await this.json(previous.journal,signal)):journal,node=owner.nodes.find(row=>row.episode_id===episode.episode_id);if(!node?.input_snapshot){const missing=delivery.episodes.map(row=>({episode_id:row.episode_id,selection_digest:productionDigest([row.episode_id,root.input_digest,null]),current:false,deterministic:"not-assessed" as const,perceptual:"not-assessed" as const})),value={schema_version:1 as const,series_id:delivery.series_id,target_digest:productionDigest(missing),media:delivery.status,story:"intent-only" as const,deterministic:"not-assessed" as const,perceptual:"not-assessed" as const,human:{status:"not-assessed" as const},episodes:missing};return seriesAssessmentSchema.parse({...value,digest:productionDigest(value)});}
  const input=episodeInputSnapshotSchema.parse(await this.json(node.input_snapshot,signal));
  let evidence;
  if(episode.status==="succeeded"&&episode.output){
   const assessment=adopted?.has(episode.episode_id)||previous?.adopted?await adoptedEpisodeAssessment(this,episode,signal):
    assessNativeSeriesEpisode(await this.options.entry().dependencies.quality?.current(node.task_session_id,signal),episode.output.final_video,node.task_session_id);
   if(assessment)evidence={assessment,selection_digest:await seriesEpisodeSelectionDigest(input,episode.output.final_video)};
  }
  episodes.push({episode_id:episode.episode_id,input,...(evidence?{evidence}:{})});
 }return assessSeriesDelivery({schema_version:1,task_session_id:root.task_session_id,delivery,episodes});}
 private async actors(taskId:string,lease:ProviderRegistryLease){const root=await this.options.entry().originalAdmission(taskId);if(!root)throw Error("series_original_root_missing");const files=this.files(root),stages=this.stages(root),plans=this.plans(root),input=seriesProductionInputSchema.parse((root.request as {input:unknown}).input),recovered=input.recovery?await this.options.recovery?.().approved(root,new AbortController().signal):undefined;
 let model:BoundedSeriesScriptAdapter|undefined;
 const scripts=new NativeSeriesScriptOwner({authorize:async(_input,signal)=>{await this.authorize(root,signal,"dispatch");await this.sourcesCurrent(root,signal);},model:{prepare:async(value,signal)=>{
  const selection=input.script_model;
  if(input.recovery||!selection)throw Error("series_script_model_selection_required");
  await this.assertScriptCallsSettled(root,signal);
  model??=new BoundedSeriesScriptAdapter({task_id:root.task_id,selection,max_output_tokens:8192,reasoning_mode:lease.snapshot.agent_defaults.reasoning_mode??"auto",text:lease.resolveText(selection)});
  return model.prepare(value,signal);
 }},retained:{read:async(key,signal)=>{
  if (!input.recovery) {
   const cached=await stages.read(`series_script_bundle_${key}`,signal);
   return cached===undefined?this.priorScriptBundle(root,key,signal):cached;
  }
  if (!recovered) throw Error("series_recovery_approval_required");
  const ref = await this.stages(recovered.original).read(`series_scripts_${key}`,signal);
  if (!same(ref, recovered.approval.scripts)) throw Error("series_recovery_original_scripts");
  return this.json(recovered.approval.scripts,signal);
 },save:(value,signal)=>stages.retain(`series_script_bundle_${value.input_digest}`,value,signal)},scripts:{read:async(reference,signal)=>(await this.options.retained.adopt(root,reference,signal)).adopted.value}}),execution=new NativeSeriesExecutionOwner({root:this.options.root,task_id:taskId,entry:this.options.entry,plans:{readOriginal:(_root,reference,signal)=>plans.readOriginal(reference,signal),readJson:(reference,signal)=>plans.readJson(reference,signal)},children:this.children,authorizeCheckpointRecovery:async(_plan,journal,node,signal)=>
  this.episodeResume.active(root)?this.options.checkpointRecovery?.().inspect(root,journal,node,signal):undefined,dependencies:new NativeSeriesDependencies({verifyOutput:async(node,signal)=>{await this.authorize(root,signal,"dispatch");if(!node.result)throw Error("series_dependency_original_output");const completed=await this.children.readCompleted(node.result,signal);if(completed.admission.series_parent?.task_id!==root.task_id||completed.admission.series_parent.node_id!==node.id)throw Error("series_dependency_original_child");return node.pipeline_id==="short-drama"?this.episodeOutput(root,node,signal):{};},readSnapshot:(reference,signal)=>this.json(reference,signal),quality:(node,signal)=>this.options.entry().dependencies.quality?.current(node.task_session_id,signal)??Promise.resolve(undefined)})}),shared=new NativeSeriesSharedAssets({...this.options,admission:root,...(recovered?{originalShared:{root_task_id:recovered.original.task_id,result:recovered.approval.shared_result}}:{}),authorize:signal=>this.authorize(root,signal,"dispatch"),readCompleted:async(reference,signal)=>{const completed=await this.children.readCompleted(reference,signal);return{admission:completed.admission,output:assetPreparationPipelineOutputSchema.parse(completed.output)};}}),preparation=new NativeSeriesPreparationOwner({admission:root,files,stages,plans,scripts,execution,shared,audio:{canMaterialize:(...args)=>this.sources.canMaterializeAudio(...args),inherited:(...args)=>this.sources.inheritedAudio(...args)},...(recovered?{recovery:{...recovered.approval,journal:recovered.source.context.journal!}}:{}),capabilities:{preflight:(value,screenplay)=>{resolveNativeDramaCapabilities(value,lease,screenplay);}},authorize:signal=>this.authorize(root,signal,"dispatch")}),delivery=new NativeSeriesDeliveryOwner({...this.options,task_id:taskId,files,authorize:signal=>this.authorize(root,signal,"retain"),scope:async()=>({series_id:input.series_id,requested_episode_ids:input.requested_episode_ids}),children:this.deliveryChildren(root,input),assessment:{assess:async(value,signal)=>files.putJson(await this.assessment(root,value,signal),signal),verify:async(value,reference,signal)=>{if(!same(await files.readJson(reference,signal),await this.assessment(root,value,signal)))throw Error("series_original_assessment_changed");}}});return{files,preparation,execution,delivery,preflight:(signal:AbortSignal)=>this.preflight(root,lease,signal),assess:async(reference:ResourceRef,signal:AbortSignal)=>{const journal=seriesRunJournalSchema.parse(await files.readJson(reference,signal));return files.putJson({schema_version:1,kind:"series-original-output-verification",series_id:input.series_id,journal:reference,requested_episode_ids:input.requested_episode_ids,statuses:journal.nodes.map(row=>({node_id:row.id,status:row.status})),product_acceptance:"unassessed"},signal);}};}
 private async buildDocument(root: CreationAdmissionV2, delivery: SeriesDeliveryV1, reference: ResourceRef, signal: AbortSignal) {
  // Completed runs release the provider configuration. Their retained execution records still bind its digest.
  const env = environment.safeParse(await this.stages(root).readSnapshot("series_environment", signal));
  const snapshotDigest = root.provider_snapshot?.digest;
  if (!snapshotDigest || !env.success || env.data.provider_snapshot_digest !== snapshotDigest ||
      env.data.project_id !== root.project_id || env.data.manifest.task_id !== root.task_id) {
   throw Error("series_original_environment_binding");
  }
  const journal = seriesRunJournalSchema.parse(await this.json(delivery.journal, signal));
  if (journal.root.task_id !== root.task_id || journal.root.provider_snapshot_digest !== snapshotDigest) {
   throw Error("series_original_environment_binding");
  }
  return seriesCreationDocumentSchema.parse({
   ...root.document,
   revision: root.document.revision + 1,
   series: { ...("series" in root.document ? root.document.series : {}), manifest: env.data.manifest,
    plan: journal.plan, run: delivery.journal, delivery: reference },
  });
 }
 async verify(root: CreationAdmissionV2, raw: unknown, signal: AbortSignal) {
  const pipeline = seriesProductionOutputSchema.parse(raw), output = pipeline.delivery;
  if (!same(await this.json(pipeline.delivery_reference, signal), output)) throw Error("series_original_delivery_resource");
  if (output.task_id !== root.task_id) throw Error("series_original_delivery_owner");
  // Verification uses native delivery/assessment readers only; it must not resolve a generation model.
  const input=seriesProductionInputSchema.parse((root.request as {input:unknown}).input),files=this.files(root),delivery=new NativeSeriesDeliveryOwner({...this.options,task_id:root.task_id,files,authorize:active=>this.authorize(root,active,"retain"),scope:async()=>({series_id:input.series_id,requested_episode_ids:input.requested_episode_ids}),children:this.deliveryChildren(root,input),assessment:{assess:async()=>{throw Error("Read-only series verification cannot publish assessment");},verify:async(value,reference,active)=>{const report=seriesAssessmentSchema.parse(await files.readJson(reference,active)),{digest,...body}=report;if(digest!==productionDigest(body)||(await this.assessment(root,value,active)).target_digest!==report.target_digest)throw Error("series_original_assessment_changed");}}});await delivery.verify(output,signal);return this.buildDocument(root,output,pipeline.delivery_reference,signal);}
}
