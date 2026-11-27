import {assetAdoptionReceiptSchema,episodeInputSnapshotSchema,type ArtifactRef,type ResourceRef,type AssetAdoptionReceiptV1} from "@onepix/domain";
import {seriesProductionInputSchema,shortDramaPipelineInputSchema,seriesChildIdentity,seriesAudioCueTrackId,type CreationArtifactSourceSelection,type SeriesAudioCue} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import {FileAssetAdoptionStore,FileAssetPublicationStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import {CompositionError,compositionLimits,compositionSampleBoundary} from "@onepix/media";
import {FfmpegMediaExecutor,MediaExecutionError,isMediaProbeExecutionError} from "@onepix/media/node";
import type {DesktopCompositionHost} from "../composition/host.js";
import type {NativeSeriesChildAuthority} from "../task-session/creation-series-proof.js";
import {authoredAudioExtension,productionArtifactRef,productionDigest} from "../short-drama/files.js";
import {seriesAudioCueTrack} from "./audio-cue-track.js";
import type {NativeSeriesIterationBaseline} from "./iteration-baseline.js";
interface AudioComposition {
 sourceAuthority:Pick<DesktopCompositionHost["sourceAuthority"],"originalSourceSelection"|"readOriginalSource">;
 fullPipeline:{options:Pick<DesktopCompositionHost["fullPipeline"]["options"],"artifacts"|"runtime"|"utilityRoot">};
}
interface Options {root:string;authority:Pick<NativeSeriesChildAuthority,"resolve">;authorizeRoot(root:CreationAdmissionV2,signal:AbortSignal):Promise<void>;plans:{readJson(reference:ResourceRef,signal:AbortSignal):Promise<unknown>};composition?:()=>AudioComposition;iteration?:Pick<NativeSeriesIterationBaseline,"readPinnedAudio">;}
type AudioTarget=Extract<CreationArtifactSourceSelection["target"],{role:"audio"}>;
type Original=CreationArtifactSourceSelection["original"];
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b);
const matches=(left:Original,right:Original)=>left.id===right.id&&left.revision===right.revision;
const absentInput=new Set(["composition_original_producer_missing","composition_original_producer_incomplete","composition_source_byte_limit"]);
function inputOf(root:CreationAdmissionV2){
 if(root.document.work_kind!=="series"||"kind"in root.request||root.request.pipeline_id!=="series-production")throw Error("series_source_original_audio");
 return seriesProductionInputSchema.parse(root.request.input);
}
/** Explicit original-root custody for derived children. Project membership alone grants no cross-task read. */
export class NativeSeriesSourceAuthority {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private async root(child:CreationAdmissionV2,signal:AbortSignal){if(!child.series_parent)throw Error("series_source_original_child_required");const root=await this.options.authority.resolve(child,signal);await this.options.authorizeRoot(root,signal);return root;}
 private async cueOwner(root:CreationAdmissionV2,episodeId:string,cue:SeriesAudioCue,signal:AbortSignal):Promise<CreationAdmissionV2|undefined>{
  const source=cue.source;
  if(!source)return undefined;
  if(!source.episode_version)return root;
  const pinned=await this.inheritedAudio(root,episodeId,cue,signal);
  if(!pinned)return undefined;
  const {edition,artifact}=pinned;
  const original=edition.original.document;
  if(original.work_kind==="video"&&original.artifacts.some(row=>same(row,artifact))){
   for(const track of original.audio_tracks){
    if(track.role!==cue.role)continue;
    const clip=track.clips.find(row=>matches(row.artifact,source));
    if(clip)return this.audioOwner(edition.original,source,{role:"audio",track_id:track.id,clip_id:clip.id,audio_role:cue.role},signal);
   }
  }
  if(edition.producer.document.artifacts.some(row=>same(row,artifact)))return edition.producer;
  return undefined;
 }
 async inheritedAudio(root:CreationAdmissionV2,episodeId:string,cue:SeriesAudioCue,signal:AbortSignal){
  try{return await this.options.iteration?.readPinnedAudio(root,episodeId,cue,signal);}
  catch(error){
   signal.throwIfAborted();
   if(error instanceof Error&&(error.message==="Storage operation failed"||(error as NodeJS.ErrnoException).code==="ENOENT"))return undefined;
   throw error;
  }
 }
 /** Only a present, decoded source that supplies the requested sample range becomes part of the child. */
 async canMaterializeAudio(root:CreationAdmissionV2,episodeId:string,cue:SeriesAudioCue,signal:AbortSignal){
  signal.throwIfAborted();
  if(!cue.source)return false;
  const source=cue.source,episode=inputOf(root).episodes.find(row=>row.episode_id===episodeId);
  if(!episode?.audio_cues?.some(row=>same(row,cue)))throw Error("series_source_original_audio");
  const owner=await this.cueOwner(root,episodeId,cue,signal);
  const artifact=owner?.document.artifacts.find(row=>matches(row,source));
  const composition=this.options.composition?.();
  if(!owner||artifact?.kind!=="audio"||!composition)return false;
  const id=seriesAudioCueTrackId(cue.id),target:AudioTarget={role:"audio",track_id:id,clip_id:id,audio_role:cue.role};
  try {
   const logical={id:source.id,revision:source.revision};
   const mode=source.episode_version?[true] as const:[] as const;
   const selection=await composition.sourceAuthority.originalSourceSelection(owner.operation_id,logical,target,signal,...mode);
   if(selection.parent_operation_id!==owner.operation_id||selection.admission_digest!==productionDigest(owner)||
    !matches(selection.original,source)||!same(selection.target,target)||!same(selection.artifact,artifact.content))throw Error("series_source_original_audio");
   const {record,bytes}=await composition.sourceAuthority.readOriginalSource(selection,signal,...mode);
   if(!authoredAudioExtension(record.path)||bytes.length>compositionLimits.maxSourceBytes)return false;
   const native=composition.fullPipeline.options;
   const probeRef={...artifact.content,task_id:root.task_id};
   const executor=new FfmpegMediaExecutor({artifactStore:native.artifacts,runtime:native.runtime,utilityRoot:native.utilityRoot,
    inputBytes:{resolve:async ref=>same(ref,probeRef)?bytes:undefined}});
   const probe=await executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:probeRef},
    {taskId:root.task_id,correlationId:`correlation_${productionDigest([root.operation_id,episodeId,cue.id,"series-audio-probe"]).slice(0,26)}`,signal});
   signal.throwIfAborted();
   return probe.kind==="composition-source"&&probe.evidence.kind==="audio"&&
    compositionSampleBoundary((cue.source_in_frame??0)+cue.duration_frames,episode.recipe.output.fps)<=probe.evidence.audio.samples;
  }catch(error){
   signal.throwIfAborted();
   if(error instanceof Error&&absentInput.has(error.message))return false;
   if(source.episode_version&&error instanceof Error&&
      (error.message==="Storage operation failed"||error.message==="composition_artifact_record_mismatch"||
       (error as NodeJS.ErrnoException).code==="ENOENT"))return false;
   if(error instanceof CompositionError&&error.code==="LIMIT")return false;
   if(isMediaProbeExecutionError(error)&&error.diagnostic.code==="MEDIA_INPUT_INVALID")return false;
   if(error instanceof MediaExecutionError&&["LIMIT","SOURCE_TIMING","MISSING_CONTENT"].includes(error.diagnostic.composition_code??""))return false;
   throw error;
  }
 }
 /** The original episode, exact authored track and identical logical artifact authorize the root source. */
 async audioOwner(child:CreationAdmissionV2,ref:Original,target:AudioTarget,signal:AbortSignal){
  const proof=child.series_parent;
  if(!proof||child.document.work_kind!=="video"||"kind"in child.request||child.request.pipeline_id!=="short-drama")throw Error("series_source_original_audio");
  const root=await this.options.authority.resolve(child,signal);
  const episode=inputOf(root).episodes.find(row=>`episode_${productionDigest(row.episode_id).slice(0,40)}`===proof.node_id);
  const cue=episode?.audio_cues?.find(row=>seriesAudioCueTrackId(row.id)===target.track_id);
  if(!cue?.source||!matches(cue.source,ref)||target.track_id!==target.clip_id||cue.role!==target.audio_role)throw Error("series_source_original_audio");
  const expected=seriesAudioCueTrack({...cue,source:cue.source});
  if(!child.document.audio_tracks.some(track=>same(track,expected)))throw Error("series_source_original_audio");
  const owner=await this.cueOwner(root,episode!.episode_id,cue,signal);
  const original=owner?.document.artifacts.find(row=>matches(row,ref));
  if(!owner||original?.kind!=="audio"||!child.document.artifacts.some(row=>same(row,original)))throw Error("series_source_original_audio");
  signal.throwIfAborted();
  return owner;
 }
 /** Voice samples may cross the parent boundary only through the original selected role and exact byte identity. */
 async readVoiceReference(child:CreationAdmissionV2,roleId:string,reference:ArtifactRef,signal:AbortSignal){
  if(!child.series_parent||"kind"in child.request||child.request.pipeline_id!=="short-drama"||!this.options.composition)throw Error("series_voice_reference_not_admitted");
  const root=await this.root(child,signal),nodeId=child.series_parent.node_id;
  const episode=inputOf(root).episodes.find(row=>`episode_${productionDigest(row.episode_id).slice(0,40)}`===nodeId);
  const originalVoice=episode?.recipe.characters.find(row=>row.role_id===roleId)?.voice;
  const childVoice=shortDramaPipelineInputSchema.parse(child.request.input).characters.find(row=>row.role_id===roleId)?.voice;
  const source=originalVoice?.reference_audio;
  if(!source||!childVoice||!same(reference,productionArtifactRef(child.task_id,"audio",source.digest))||
   !same(childVoice,{...originalVoice,reference_audio:reference}))throw Error("series_voice_reference_not_admitted");
  const artifact=root.document.artifacts.find(row=>row.kind==="audio"&&same(row.content,source));
  if(!artifact)throw Error("series_voice_reference_not_admitted");
  const logical={id:artifact.id,revision:artifact.revision},target:AudioTarget={role:"audio",track_id:roleId,clip_id:roleId,audio_role:"dialogue"};
  const authority=this.options.composition().sourceAuthority;
  const selection=await authority.originalSourceSelection(root.operation_id,logical,target,signal);
  if(selection.parent_operation_id!==root.operation_id||selection.admission_digest!==productionDigest(root)||!matches(selection.original,logical)||
   !same(selection.target,target)||!same(selection.artifact,source))throw Error("series_voice_reference_not_admitted");
  return authority.readOriginalSource(selection,signal);
 }
 private async workspace(root:CreationAdmissionV2,task:string){const proof=root.workspace_output_owner,owner=proof&&await new FileWorkspaceOwnerStore(this.options.root).get(root.task_session_id);if(!proof||!owner||owner.revoked||owner.source_read_revoked||proof.task_session_id!==root.task_session_id||proof.task_id!==task||owner.task_id!==task||proof.original_sha256!==owner.original_sha256||owner.scope.kind!==root.scope||owner.scope.kind==="project"&&owner.scope.project_id!==root.project_id)throw Error("series_source_workspace_scope");return owner;}
 async authorizeTask(child:CreationAdmissionV2,task:string,signal:AbortSignal){const root=await this.root(child,signal);if(task===root.task_id)return;if(child.series_parent?.node_id==="shared_assets"&&root.workspace_output_owner?.task_id===task){await this.workspace(root,task);return;}throw Error("series_source_not_original_root");}
 async authorizeReceipt(child:CreationAdmissionV2,raw:AssetAdoptionReceiptV1,signal:AbortSignal){const root=await this.root(child,signal),receipt=assetAdoptionReceiptSchema.parse(raw),input="kind"in root.request?undefined:seriesProductionInputSchema.parse(root.request.input),saved=await new FileAssetAdoptionStore(this.options.root).load(receipt.id);
  if(input&&child.series_parent?.node_id==="shared_assets"&&root.workspace_output_owner?.task_id===receipt.target_task_id){await this.workspace(root,receipt.target_task_id);if(!saved?.receipt||!saved.hydration||productionDigest(saved.receipt)!==productionDigest(receipt)||receipt.target_work.id!==root.document.id||receipt.target_work.revision>root.document.revision||productionDigest(receipt.target_scope)!==productionDigest({kind:root.scope,project_id:root.project_id})||receipt.version.scope.kind==="global"&&!root.local_tool_policy?.asset_access?.read_global||receipt.version.scope.kind==="project"&&(root.scope!=="project"||receipt.version.scope.project_id!==root.project_id))throw Error("series_source_original_adoption");
   const selected=input.shared_assets.plan.assets.flatMap(row=>row.sources).filter(source=>source.origin.kind==="asset-version"&&productionDigest(source.origin.version)===productionDigest(receipt.version)&&source.origin.adoption.task_id===receipt.target_task_id);if(!selected.length)throw Error("series_source_original_adoption");for(const source of selected){if(source.origin.kind!=="asset-version"||productionDigest(await this.options.plans.readJson(source.origin.adoption,signal))!==productionDigest(receipt))throw Error("series_source_original_adoption");}return;
  }
  if(!input||receipt.target_task_id!==root.task_id||receipt.target_work.id!==root.document.id||receipt.target_work.revision!==root.document.revision||receipt.target_work.digest!==productionDigest(root.document)||receipt.target_admission_digest!==productionDigest(root)||productionDigest(receipt.target_scope)!==productionDigest({kind:root.scope,project_id:root.project_id})||!saved?.receipt||productionDigest(saved.receipt)!==productionDigest(receipt)||!input.shared_assets.plan.assets.some(row=>row.definition.asset_id===receipt.version.asset_id&&productionDigest(row.definition.scope)===productionDigest(receipt.version.scope)))throw Error("series_source_original_adoption");
  const shared=await seriesChildIdentity(root.identity_digest,"shared_assets"),publication=await new FileAssetPublicationStore(this.options.root).findPublication(receipt.version);if(publication.source_task_id!==shared.task_id){const asset=input.shared_assets.plan.assets.find(row=>row.definition.asset_id===receipt.version.asset_id);if((receipt.version.scope.kind==="global"?!root.local_tool_policy?.asset_access?.read_global:receipt.version.scope.project_id!==root.project_id)||!asset||productionDigest(asset.definition.scope)!==productionDigest(receipt.version.scope)||asset.nodes.some(node=>node.kind!=="adopt")||!asset.sources.length||asset.sources.some(source=>source.origin.kind!=="asset-version"||productionDigest(source.origin.version)!==productionDigest(receipt.version)))throw Error("series_source_original_publication");}
 }
 async authorizeExtraction(child:CreationAdmissionV2,original:CreationAdmissionV2,signal:AbortSignal){const root=await this.root(child,signal);if(original.task_session_id!==root.task_session_id||original.scope!==root.scope||original.project_id!==root.project_id||"kind"in original.request||original.request.pipeline_id!=="asset.analysis")throw Error("screenplay_extraction_scope_denied");}
 async authorizeScreenplay(child:CreationAdmissionV2,reference:ResourceRef,signal:AbortSignal){const root=await this.root(child,signal);if("kind"in child.request||child.request.pipeline_id!=="short-drama"||reference.task_id!==root.task_id)throw Error("series_source_original_screenplay");const input=shortDramaPipelineInputSchema.parse(child.request.input),plan=await this.options.plans.readJson(child.series_parent!.plan,signal) as {nodes?:Array<{id:string;input_snapshot?:ResourceRef}>},node=plan.nodes?.find(row=>row.id===child.series_parent!.node_id);if(!node?.input_snapshot)throw Error("series_source_original_screenplay");const snapshot=episodeInputSnapshotSchema.parse(await this.options.plans.readJson(node.input_snapshot,signal));if(input.screenplay.kind!=="retained"||productionDigest(input.screenplay.reference)!==productionDigest(reference)||productionDigest(snapshot.screenplay_reference)!==productionDigest(reference))throw Error("series_source_original_screenplay");}
}
