import {NativeProductionAnalysisSources} from "./analysis-sources.js";
import {z} from "zod";
import {assetPackageSchema,assetDefinitionSchema,resourceRefSchema,screenplaySchema,type ArtifactRef} from "@onepix/domain";
import {shortDramaPipelineInputSchema,type CreationStateV2} from "@onepix/application";
import {productionWorkViewSchema,type ProductionWorkViewV1} from "@onepix/contracts";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import {NativeProductionStageStore} from "./records.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import {dramaFinalRecordSchema} from "./delivery.js";
import type {FileAssetAdoptionStore} from "@onepix/persistence";
// A historical preview reads original bindings, not permission to execute that recipe again.
const retainedRoleBindingsSchema=z.object({characters:shortDramaPipelineInputSchema.shape.characters,instances:shortDramaPipelineInputSchema.shape.instances}).superRefine((value,ctx)=>{
 if(new Set(value.characters.map(row=>row.role_id)).size!==value.characters.length||new Set(value.instances.map(row=>row.instance_id)).size!==value.instances.length||value.characters.some(row=>!value.instances.some(instance=>instance.instance_id===row.instance_id)))ctx.addIssue({code:"custom",message:"production_view_role_identity"});
});
export type ProductionViewOptions=Pick<NativeDramaScreenplayOptions,"artifacts"|"resources"|"manifest"|"originalAdmission">&{adoptions?:Pick<FileAssetAdoptionStore,"load">;admission(sessionId:string):Promise<CreationAdmissionV2|undefined>;state(sessionId:string):Promise<CreationStateV2|undefined>;readDocument?(sessionId:string,revision:number,signal:AbortSignal):Promise<import("@onepix/domain").CreationDocumentV2|undefined>;episodePresentation?(admission:CreationAdmissionV2,signal:AbortSignal):Promise<ProductionWorkViewV1["episode_presentation"]>};
/** Original stage projections have no generation/model port. Missing records are never recreated by preview reads. */
export class NativeProductionWorkView {
 private readonly options:ProductionViewOptions;
 constructor(options:ProductionViewOptions){this.options=options;}
 private async original(id:string,signal:AbortSignal){
  signal.throwIfAborted();const state=await this.options.state(id),admission=await this.options.admission(id);if(!admission)return undefined;
  if(!state||admission.task_session_id!==id||state.session.scope!==admission.scope||state.session.project_id!==admission.project_id||state.document.id!==admission.document.id||"kind"in admission.request||!["short-drama","asset-preparation"].includes(admission.request.pipeline_id))throw Error("production_view_original_scope");
  const files=new NativeProductionFiles({...this.options,task_id:admission.task_id,admit:async()=>{throw Error("production_view_readonly");}}),stages=new NativeProductionStageStore({...this.options,admission});return{state,admission,files,stages};
 }
 async read(id:string,signal:AbortSignal):Promise<ProductionWorkViewV1|undefined>{
  const original=await this.original(id,signal);if(!original)return undefined;const {admission,files,stages}=original,output:ProductionWorkViewV1={schema_version:1,assets:[],roles:[],dialogue:[],boards:[],assessment:"not-assessed"};
  const assets=await stages.read("assets",signal);if(assets){const value=resourceRefSchema.safeParse(assets),manifest=z.object({packages:z.array(resourceRefSchema).max(64)}).passthrough().parse(value.success?await files.readJson(value.data,signal):assets);
   for(const ref of manifest.packages){const pkg=assetPackageSchema.parse(await files.readJson(ref,signal)),definition=assetDefinitionSchema.parse(await files.readJson(pkg.definition,signal));if(pkg.task_id!==admission.task_id||definition.asset_id!==pkg.asset_id)throw Error("production_view_package_identity");output.assets.push({id:pkg.asset_id,name:definition.name,views:pkg.view_set.views.map(row=>({id:row.id,angle:row.angle,artifact:row.media}))});}
  }
  if(!("kind"in admission.request)&&admission.request.pipeline_id==="short-drama"){
   const episodePresentation=admission.series_parent&&await this.options.episodePresentation?.(admission,signal);if(episodePresentation)output.episode_presentation=episodePresentation;
   const retained=await stages.read("screenplay",signal);if(retained){const result=z.object({reference:resourceRefSchema,value:screenplaySchema}).passthrough().parse(retained),script=screenplaySchema.parse(await files.readJson(result.reference,signal));if(productionDigest(script)!==productionDigest(result.value))throw Error("production_view_screenplay_identity");const input=retainedRoleBindingsSchema.parse(admission.request.input);if(input.characters.some(binding=>!script.roles.some(role=>role.role_id===binding.role_id)))throw Error("production_view_role_identity");output.roles=script.roles.map(role=>{const binding=input.characters.find(row=>row.role_id===role.role_id);if(!binding)throw Error("production_view_role_identity");return{id:role.role_id,name:role.name,instance_id:binding.instance_id,...(binding.voice?{voice_id:binding.voice.voice_id}:{})};});output.dialogue=script.scenes.flatMap(scene=>scene.utterances.map(line=>({id:line.utterance_id,role_id:line.role_id,text:line.text})));}
   const boards=await stages.read("storyboards",signal);if(boards){const value=z.object({storyboards:z.array(z.object({shot_id:z.string(),media:productionWorkViewSchema.shape.boards.element.shape.artifact}).passthrough()).max(128)}).passthrough().parse(await files.readJson(resourceRefSchema.parse(boards),signal));output.boards=value.storyboards.map(row=>({shot_id:row.shot_id,artifact:row.media}));}
   const final=await stages.read("final",signal);if(final)output.final_video=dramaFinalRecordSchema.parse(final).output.final_video;
  }
  signal.throwIfAborted();return productionWorkViewSchema.parse(output);
 }
 /** Select a historical producer explicitly; native stage records still authenticate every byte. */
 readAdmission(admission:CreationAdmissionV2,signal:AbortSignal){return new NativeProductionWorkView({...this.options,admission:async id=>id===admission.task_session_id?admission:undefined}).read(admission.task_session_id,signal);}
 verifyAdmissionPreview(admission:CreationAdmissionV2,revision:number,artifact:ArtifactRef,signal:AbortSignal){return new NativeProductionWorkView({...this.options,admission:async id=>id===admission.task_session_id?admission:undefined}).verifyPreview(admission.task_session_id,revision,artifact,signal);}
 analysisSource(id:string,artifact:ArtifactRef,signal:AbortSignal){return new NativeProductionAnalysisSources(this.options).source(id,artifact,signal);}
 verifyAnalysisSource(...args:Parameters<NativeProductionAnalysisSources["verify"]>){return new NativeProductionAnalysisSources(this.options).verify(...args);}
 async verifyPreview(id:string,revision:number,artifact:ArtifactRef,signal:AbortSignal){const original=await this.original(id,signal);if(!original||original.state.document.revision!==revision)return false;const view=await this.read(id,signal);if(!view||![...view.assets.flatMap(asset=>asset.views.map(row=>row.artifact)),...view.boards.map(row=>row.artifact),...(view.final_video?[view.final_video]:[])].some(ref=>productionDigest(ref)===productionDigest(artifact)))return false;await original.files.readArtifact(artifact,signal);return true;}
}
