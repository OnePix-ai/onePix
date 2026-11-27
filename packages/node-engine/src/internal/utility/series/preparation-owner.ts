import {assertDramaAuthoringCapacity} from "../short-drama/authoring-capacity.js";
import {buildSeriesScriptRequest} from "./script-owner.js";
import {NativeSeriesReviewPending} from "./review-pending.js";
import {z} from "zod";
import {assetPreparationDocumentSchema,videoCreationDocumentSchema,assetPackageSchema,assetDefinitionSchema,assetAdoptionReceiptSchema,resourceRefSchema,episodeInputSnapshotSchema,creationContinuitySchema,hasStyleComponentSelection,styleComponentSelection,fitInheritedOverlayCopy,shotOverlayCopyLimits,type ResourceRef,type ScreenplayV1,type SeriesExecutionPlanV1,type AssetPackageV1,type AssetDefinitionV1,type AssetAdoptionReceiptV1,type CreationContinuityRequirement} from "@onepix/domain";
import {seriesProductionInputSchema,seriesPreparedScriptsSchema,shortDramaPipelineInputSchema,validateShortDramaScreenplay,assertContinuityNativeProduction,sealEpisodeInput,seriesChildIdentity,sealSeriesExecutionPlan,type SeriesProductionInputV1,type ShortDramaPipelineInputV2,type SeriesScriptPort} from "@onepix/application";
import {creationAdmissionAuthorization,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {NativeProductionFiles,productionArtifactRef,productionDigest} from "../short-drama/files.js";
import type {NativeProductionStageStore} from "../short-drama/records.js";
import type {NativeSeriesPlanStore} from "./plan-store.js";
import type {NativeSeriesExecutionOwner} from "./execution-owner.js";
import type { SeriesRecoveryApproval } from "./recovery-plan.js";
import {seriesAudioCueTrack} from "./audio-cue-track.js";
import type {NativeSeriesSourceAuthority} from "./source-authority.js";
const sharedSchema=z.object({journal:resourceRefSchema,status:z.enum(["ready","blocked"]),packages:z.array(z.object({package:resourceRefSchema,adoption:resourceRefSchema}).strict()).max(32)}).strict();
interface Options {
 admission:CreationAdmissionV2;files:NativeProductionFiles;stages:NativeProductionStageStore;plans:NativeSeriesPlanStore;scripts:SeriesScriptPort;execution:Pick<NativeSeriesExecutionOwner,"run">;
 authorize(signal:AbortSignal):Promise<void>;
 recovery?: SeriesRecoveryApproval & { journal: ResourceRef };
 capabilities?:{preflight(input:ShortDramaPipelineInputV2,screenplay:ScreenplayV1):void};
 audio?:{canMaterialize:NativeSeriesSourceAuthority["canMaterializeAudio"];inherited?:NativeSeriesSourceAuthority["inheritedAudio"]};
 /** Uses the original completed shared child, independent asset publications, native adoption and hydration owners. */
 shared:{adopt(result:ResourceRef,signal:AbortSignal):Promise<z.infer<typeof sharedSchema>["packages"]>;verify(packages:z.infer<typeof sharedSchema>["packages"],signal:AbortSignal):Promise<void>};
}
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b);
const artifactKey=(ref:{id:string;revision:number})=>`${ref.id}:${ref.revision}`;
function sharedAssetForChild(definition:AssetDefinitionV1,pkg:AssetPackageV1){
 const recipe=pkg.view_set.recipe;
 const views=recipe.required_views.map(angle=>{
  const view=pkg.view_set.views.find(row=>row.angle===angle);
  const binding=view?.origin.kind==="source"?view.origin.binding_id:undefined;
  const source=binding&&pkg.sources.find(row=>row.id===binding);
  if(!view||!source||source.known_view!==angle||!same(source.known_custom_angle??null,view.custom_angle??null)||!same(source.source,view.media))throw Error("series_shared_view_missing");
  return {view,source};
 });
 return {
  definition,recipe,
  sources:views.map(({source})=>({...source,subject:{kind:"single" as const,authority:"verified-source" as const}})),
  nodes:views.map(({view,source},index)=>({
   id:`adopt_${productionDigest([pkg.asset_id,index]).slice(0,40)}`,angle:view.angle,
   ...(view.custom_angle?{custom_angle:view.custom_angle}:{}),kind:"adopt" as const,source_binding_id:source.id,depends_on:[],
  })),
 };
}
/** Native preparation retains new facts; it never rewrites the approved root or child request bytes. */
export class NativeSeriesPreparationOwner {
 private readonly options:Options;readonly input:SeriesProductionInputV1;
 constructor(options:Options){this.options=options;if("kind"in options.admission.request||options.admission.request.pipeline_id!=="series-production"||options.admission.document.work_kind!=="series"||options.admission.scope!=="project")throw Error("series_preparation_original_root");this.input=seriesProductionInputSchema.parse(options.admission.request.input);if(this.input.work.id!==options.admission.document.id||this.input.work.revision!==options.admission.document.revision||this.input.work.digest!==productionDigest(options.admission.document)||this.input.manifest.project_id!==options.admission.project_id)throw Error("series_preparation_original_root");}
 private taskStyle(){
  const selection=this.options.admission.document.style_selection;
  if(!selection)return undefined;
  const {shots:_shots,...taskStyle}=selection;
  return taskStyle;
 }
 private header(phase:SeriesExecutionPlanV1["phase"]){const original=this.options.admission;if(!original.provider_snapshot)throw Error("series_provider_snapshot_required");return{schema_version:1 as const,id:`series_plan_${phase}`,series_id:this.input.series_id,project_id:original.project_id!,phase,root:{task_id:original.task_id,operation_id:original.operation_id,identity_digest:original.identity_digest,admission_digest:productionDigest(original),provider_snapshot_digest:original.provider_snapshot.digest,allowance_owner_id:creationAdmissionAuthorization(original).parent_allowance.owner_id},requested_episode_ids:this.input.requested_episode_ids,max_input_bytes:this.input.max_input_bytes,repair_limits:this.input.repair_limits};}
 /** Derive only the original selected subjects and their exact authored shot scopes before sealing child identity. */
 private episodeContinuity(episode:SeriesProductionInputV1["episodes"][number],packages:readonly {definition:AssetDefinitionV1;receipt:AssetAdoptionReceiptV1}[]){
  const recipe=episode.recipe,requirements:CreationContinuityRequirement[]=[];
  for(const binding of episode.entity_bindings){
   const entity=this.input.bible.entities.find(row=>row.entity_id===binding.entity_id),instance=recipe.instances.find(row=>row.instance_id===binding.instance_id),asset=instance&&packages.find(row=>row.definition.asset_id===instance.asset_id),character=binding.role_id?recipe.characters.find(row=>row.role_id===binding.role_id):undefined;
   if(!entity||!instance||!asset||entity.category!==asset.definition.category||binding.role_id&&character?.instance_id!==binding.instance_id)throw Error("series_episode_continuity_entity_binding");
   if(entity.asset&&!same(entity.asset,asset.receipt.version))throw Error("series_episode_continuity_asset_version");
  }
  const append=(kind:"character"|"scene",subject:string,definition:AssetDefinitionV1,shot_ids:string[])=>{
   if(!shot_ids.length)return;
   const locked=definition.invariants.filter(row=>row.locked),guidance=locked.length?locked.map(row=>row.value):[definition.description.trim()?definition.description:definition.name];
   for(const invariants of new Set(guidance))requirements.push({id:`series_${productionDigest([kind,subject,invariants]).slice(0,40)}`,kind,shot_ids,invariants,visual_inputs:[],preparation:{pipeline:"short-drama",subject_ids:[subject]}});
  };
  for(const character of recipe.characters){
   if(!episode.entity_bindings.some(binding=>binding.role_id===character.role_id&&binding.instance_id===character.instance_id))throw Error("series_episode_continuity_role_binding");
   const instance=recipe.instances.find(row=>row.instance_id===character.instance_id),asset=instance&&packages.find(row=>row.definition.asset_id===instance.asset_id);
   if(!asset)throw Error("series_episode_continuity_character_asset");
   append("character",character.role_id,asset.definition,recipe.shots.filter(shot=>shot.visible_instance_ids.includes(character.instance_id)&&shot.views.some(view=>view.instance_id===character.instance_id)).map(shot=>shot.shot_id));
  }
  for(const subject of new Set(recipe.layouts.map(layout=>layout.scene.asset_id))){
   const asset=packages.find(row=>row.definition.asset_id===subject&&row.definition.category==="scene");if(!asset)throw Error("series_episode_continuity_scene_asset");
   append("scene",subject,asset.definition,recipe.shots.filter(shot=>recipe.layouts.find(layout=>layout.id===shot.layout_id)?.scene.asset_id===subject).map(shot=>shot.shot_id));
  }
  return creationContinuitySchema.parse({schema_version:1,requirements,visual_pins:[],voice_pins:[]});
 }
 private async episodeAudio(episode:SeriesProductionInputV1["episodes"][number],signal:AbortSignal){
  const original=this.options.admission.document.artifacts;
  const byRef=new Map(original.map(artifact=>[artifactKey(artifact),artifact]));
  const approved=new Set<string>();
  const tracks=[];
  const minimumEpisodeFrames=episode.recipe.shots.reduce((frames,shot)=>frames+(shot.duration_frames??1),0);
  const keepArtifact=(ref:{id:string;revision:number})=>{
   const key=artifactKey(ref);
   if(approved.has(key))return;
   const artifact=byRef.get(key);
   if(!artifact)throw Error("series_audio_source_dependency_missing");
   approved.add(key);
   for(const dependency of artifact.dependencies)keepArtifact(dependency);
  };
  for(const cue of episode.audio_cues??[]){
   if(!cue.source||cue.start_frame+cue.duration_frames>minimumEpisodeFrames)continue;
   if(cue.source.episode_version){
    const pinned=await this.options.audio?.inherited?.(this.options.admission,episode.episode_id,cue,signal);
    if(!pinned)continue;
    const byInheritedRef=new Map(pinned.edition.document.artifacts.map(artifact=>[artifactKey(artifact),artifact]));
    const retain=(ref:{id:string;revision:number})=>{
     const key=artifactKey(ref),next=byInheritedRef.get(key),previous=byRef.get(key);
     if(!next||previous&&!same(previous,next))throw Error("series_audio_source_identity_conflict");
     if(previous)return;
     byRef.set(key,next);
     next.dependencies.forEach(retain);
    };
    retain(pinned.artifact);
   }
   if(byRef.get(artifactKey(cue.source))?.kind!=="audio")continue;
   if(!await this.options.audio?.canMaterialize(this.options.admission,episode.episode_id,cue,signal))continue;
   keepArtifact(cue.source);
   tracks.push(seriesAudioCueTrack({...cue,source:cue.source}));
  }
  return {artifacts:[...byRef.values()].filter(artifact=>approved.has(artifactKey(artifact))),audio_tracks:tracks};
 }
 async resolve(signal:AbortSignal){await this.options.authorize(signal);const retained=await this.options.plans.retained("preparation",signal);if(retained)return retained.reference;const id="shared_assets",identity=await seriesChildIdentity(this.options.admission.identity_digest,id),plan=this.input.shared_assets.plan,style=styleComponentSelection(this.taskStyle()),document=assetPreparationDocumentSchema.parse({schema_version:2,work_kind:"asset_preparation",id:identity.work_id,revision:0,brief:{title:this.input.manifest.title,objective:"Prepare the exact shared asset versions for the selected episodes",language:this.options.admission.document.brief.language},artifacts:[],resource_bindings:this.options.admission.document.resource_bindings,...(hasStyleComponentSelection(style)?{style_selection:style}:{}),preparation:plan,packages:[]}),request={schema_version:1,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",input:{...this.input.shared_assets,work:{id:document.id,revision:document.revision,digest:productionDigest(document)}}},files=this.options.files,node={id,pipeline_id:"asset-preparation" as const,request:await files.putJson(request,signal),document:await files.putJson(document,signal)};return(await this.options.plans.retain({...this.header("preparation"),nodes:[node],edges:[]},signal)).reference;}
 async prepareScripts(signal:AbortSignal){await this.options.authorize(signal);const input=buildSeriesScriptRequest(this.input,this.header("preparation").root.provider_snapshot_digest),result=seriesPreparedScriptsSchema.parse(await this.options.scripts.prepare(input,signal));
 for(const episode of this.input.episodes){const script=result.episodes.find(row=>row.episode_id===episode.episode_id);if(!script)throw Error("series_scripts_original_scope");const actual=shortDramaPipelineInputSchema.parse({...episode.recipe,work:this.input.work,screenplay:{kind:"inline",value:script.screenplay},asset_preparation:this.input.shared_assets});validateShortDramaScreenplay(actual,script.screenplay);this.options.capabilities?.preflight(actual,script.screenplay);}
 const reference=await this.options.files.putJson(result,signal);await this.options.stages.retain(`series_scripts_${productionDigest(input)}`,reference,signal);return reference;}

 async prepareSharedAssets(plan:ResourceRef,signal:AbortSignal){await this.options.authorize(signal);const original=await this.options.plans.readOriginal(plan,signal);if(original.value.phase!=="preparation")throw Error("series_shared_original_plan");
 if (this.options.recovery) {
  const packages = await this.options.shared.adopt(this.options.recovery.shared_result, signal);
  await this.options.shared.verify(packages, signal);
  const reference = await this.options.files.putJson(sharedSchema.parse({ status: "ready", journal: this.options.recovery.journal, packages }), signal);
  await this.options.stages.retain("series_shared", reference, signal);
  return reference;
 }
 const run=await this.options.execution.run(plan,signal);if(run.kind!=="settled"){if(run.journal.nodes.some(node=>node.review))throw new NativeSeriesReviewPending(await this.options.files.putJson(run.journal,signal));throw Object.assign(Error("Original shared media operation is pending; resume its identity"),{code:"TASK_INTERRUPTED"});}const node=run.journal.nodes.find(row=>row.id==="shared_assets");if(node?.status!=="succeeded"||!node.result)return this.options.files.putJson(sharedSchema.parse({status:"blocked",journal:await this.options.files.putJson(run.journal,signal),packages:[]}),signal);const packages=await this.options.shared.adopt(node.result,signal);await this.options.shared.verify(packages,signal);const value=sharedSchema.parse({status:"ready",journal:await this.options.files.putJson(run.journal,signal),packages}),reference=await this.options.files.putJson(value,signal);await this.options.stages.retain("series_shared",reference,signal);return reference;}
 async materializeEpisodes(scripts:ResourceRef,shared:ResourceRef,signal:AbortSignal){await this.options.authorize(signal);const files=this.options.files,prepared=seriesPreparedScriptsSchema.parse(await files.readJson(scripts,signal)),assets=sharedSchema.parse(await files.readJson(shared,signal));if(prepared.series_id!==this.input.series_id||prepared.episodes.length!==this.input.scripts.length)throw Error("series_scripts_original_scope");if(assets.status==="blocked")return shared;
 const retained=await this.options.plans.retained("production",signal);if(retained)return retained.reference;
 await this.options.shared.verify(assets.packages,signal);const packages:Array<{pkg:AssetPackageV1;definition:AssetDefinitionV1;receipt:AssetAdoptionReceiptV1;ref:z.infer<typeof sharedSchema>["packages"][number]}>=[];
 for(const ref of assets.packages){const pkg=assetPackageSchema.parse(await files.readJson(ref.package,signal)),definition=assetDefinitionSchema.parse(await files.readJson(pkg.definition,signal)),receipt=assetAdoptionReceiptSchema.parse(await files.readJson(ref.adoption,signal));if(pkg.task_id!==this.options.admission.task_id||receipt.target_task_id!==pkg.task_id||!same(pkg.derived_from,receipt.version)||!this.input.shared_assets.plan.assets.some(asset=>same(asset.definition,definition)))throw Error("series_shared_asset_changed");packages.push({pkg,definition,receipt,ref});}
 const nodes:SeriesExecutionPlanV1["nodes"]=[];
 for(const episode_id of this.input.requested_episode_ids){const script=prepared.episodes.find(row=>row.episode_id===episode_id),episode=this.input.episodes.find(row=>row.episode_id===episode_id);if(!script||!episode)throw Error("series_episode_prepared_missing");const id=`episode_${productionDigest(episode_id).slice(0,40)}`,identity=await seriesChildIdentity(this.options.admission.identity_digest,id),sourceIndex=this.input.scripts.findIndex(row=>row.context.outline.episode_id===episode_id),source=this.input.scripts[sourceIndex]!,inputState=source.state_source==="predecessor"?prepared.episodes.find(row=>row.episode_id===source.context.outline.predecessor_episode_id)?.commit.output_state:source.context.input_state;if(!inputState)throw Error("series_episode_predecessor_missing");
 const recovery = this.options.recovery?.episodes.find(row => row.episode_id === episode_id);
 if (this.options.recovery && !recovery) throw Error("series_recovery_child_directive");
 const recoveredInput = recovery?.kind === "dialogue"
  ? { dialogue_recovery: { schema_version: 1 as const, original_task_id: recovery.original_task_id, decisions: recovery.decisions, padding: recovery.padding } }
  : recovery?.kind === "retained_export" ? { retained_export: { schema_version: 1 as const, original_task_id: recovery.original_task_id } } : {};
 const characters=episode.recipe.characters.map(character=>{
  const voice=character.voice,source=voice?.reference_audio;
  if(!source)return character;
  if(!this.options.admission.document.artifacts.some(artifact=>artifact.kind==="audio"&&same(artifact.content,source)))throw Error("series_voice_reference_not_admitted");
  return {...character,voice:{...voice,reference_audio:productionArtifactRef(identity.task_id,"audio",source.digest)}};
 });
 const continuity=this.episodeContinuity(episode,packages),screenplay_reference=await files.putJson(script.screenplay,signal),context_reference=await files.putJson(script.context,signal),commit_reference=await files.putJson(script.commit,signal),snapshot=await sealEpisodeInput({schema_version:1,context:script.context,context_reference,screenplay:script.screenplay,screenplay_reference,commit:script.commit,commit_reference,input_state:inputState,entity_bindings:episode.entity_bindings,assets:episode.entity_bindings.flatMap(binding=>{const instance=episode.recipe.instances.find(row=>row.instance_id===binding.instance_id),asset=instance&&packages.find(row=>row.pkg.asset_id===instance.asset_id);return asset?[{entity_id:binding.entity_id,version:asset.receipt.version,adoption:asset.ref.adoption}]:[];}),voices:characters.filter(row=>row.voice).map(row=>({role_id:row.role_id,voice:row.voice!})),styles:this.options.admission.document.resource_bindings.filter(binding=>binding.ref.kind==="style").map(binding=>binding.ref),provider_snapshot_digest:this.header("production").root.provider_snapshot_digest});
 const manifestEpisode = this.input.manifest.episodes.find(row => row.episode_id === episode_id)!;
 const { presentation, ...recipe } = episode.recipe;
 const childPresentation = presentation && (presentation.opening || presentation.ending)
  ? { ...presentation, series_title: fitInheritedOverlayCopy(this.input.manifest.title, shotOverlayCopyLimits.seriesTitle), episode_number: manifestEpisode.display_number }
  : presentation;
 const taskStyle=this.taskStyle();
 const audio=await this.episodeAudio(episode,signal);
 const document=videoCreationDocumentSchema.parse({schema_version:2,work_kind:"video",id:identity.work_id,revision:0,brief:{title:manifestEpisode.title,objective:source.context.outline.objective,language:script.screenplay.language,output:episode.recipe.output},continuity,resource_bindings:this.options.admission.document.resource_bindings,...(taskStyle?{style_selection:taskStyle}:{}),...(episode.delivery_fps?{delivery_fps:episode.delivery_fps}:{}),...audio,shots:episode.recipe.shots.map(shot=>({
  id:shot.shot_id,intent:shot.action,duration_frames:shot.duration_frames??1,candidates:[],
  locked:{visual:false,duration:shot.duration_policy==="locked",caption:false},
 })),timeline:{clips:[]}}),work={id:document.id,revision:document.revision,digest:productionDigest(document)},plan={schema_version:1,id:`shared_${productionDigest(episode_id).slice(0,40)}`,revision:0,publish:false,assets:packages.map(row=>sharedAssetForChild(row.definition,row.pkg))},input=shortDramaPipelineInputSchema.parse({...recipe,characters,...(childPresentation?{presentation:childPresentation}:{}),...recoveredInput,work,screenplay:{kind:"retained",reference:screenplay_reference},asset_preparation:{...this.input.shared_assets,plan}});validateShortDramaScreenplay(input,script.screenplay);
 assertContinuityNativeProduction(document,input,script.screenplay);
 assertDramaAuthoringCapacity(document,input,script.screenplay);
 nodes.push({id,episode_id,pipeline_id:"short-drama",request:await files.putJson({schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input},signal),document:await files.putJson(document,signal),input_snapshot:await files.putJson(snapshot,signal)});
 }
 if (this.options.recovery) {
  const isExport = (id: string | undefined) => this.options.recovery!.episodes.some(row => row.episode_id === id && row.kind === "retained_export");
  nodes.sort((a,b) => Number(isExport(b.episode_id)) - Number(isExport(a.episode_id)));
 }
 const preparation=await this.options.plans.forNode("shared_assets",signal),value=await sealSeriesExecutionPlan({...this.header("production"),nodes:this.options.recovery?nodes:[preparation.value.nodes[0]!,...nodes],edges:[...(this.options.recovery?[]:nodes.map(node=>({from:"shared_assets",to:node.id,kind:"asset" as const}))),...(this.input.dependencies??[]).map(edge=>({from:nodes.find(row=>row.episode_id===edge.from)!.id,to:nodes.find(row=>row.episode_id===edge.to)!.id,kind:edge.kind}))]});return(await this.options.plans.retain(value,signal)).reference;}
 async seal(reference:ResourceRef,signal:AbortSignal){await this.options.authorize(signal);const blocked=sharedSchema.safeParse(await this.options.files.readJson(reference,signal));if(blocked.success&&blocked.data.status==="blocked")return reference;const original=await this.options.plans.readOriginal(reference,signal);if(original.value.phase!=="production")throw Error("series_episode_original_plan");for(const node of original.value.nodes.filter(node=>node.pipeline_id==="short-drama")){if(!node.input_snapshot)throw Error("series_episode_input_missing");episodeInputSnapshotSchema.parse(await this.options.files.readJson(node.input_snapshot,signal));}return reference;}
}
