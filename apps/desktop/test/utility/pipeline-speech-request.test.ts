import {afterEach,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {
 buildProductionPlan,canonicalCreationValue,capabilitySelectionSchema,createStandardInput,createAssetBasedInput,
 defaultProductionPhasePolicy,productionPhaseDraftSchema,productionPhaseTargets,productionPlanSchema,
 type ArtifactStore,type PipelineStepRuntime,type ProductionPlan,
} from "@onepix/application";
import {artifactRefSchema,videoCreationDocumentSchema,pipelineCheckpointSchema,pipelineRequestSchema,resourceRefSchema,storyboardSchema,templateBundleRefSchema} from "@onepix/domain";
import {normalizedProbeSchema} from "@onepix/media";
import {speechConfigurationSchema,workflowReferenceInputsSchema,workflowSubmissionSchema,workflowSubmitRequestSchema,type WorkflowSubmitRequest} from "@onepix/model-ports";
import {
 assetBasedContextSchema,buildAuthoredWork,pipelineProductionDraft,produceAssets,produceAssetBasedAssets,
 standardCapabilityDescriptorSchema,standardContextSchema,standardTemplateDescriptorSchema,
 type StandardServices,type StandardContextV1,type AssetBasedContextV1,
} from "@onepix/pipelines";
import {applyProductionPlan} from "../../../../packages/pipelines/src/production-plan.js";
import {createUtilityFixtureAssetBasedServices} from "../../src/utility/asset-based/services.js";
import {StandardArtifactManifestRegistry,StandardMediaService} from "../../src/utility/standard/media-service.js";
import {verifyPipelineSpeechRequest} from "../../src/utility/composition/pipeline-speech-request.js";

afterEach(()=>vi.restoreAllMocks());
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const baseSelection={provider_id:"voice",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"original_voice"};
const task_id="task_speech_semantics",clock={now:()=>new Date("2026-10-09T00:00:00.000Z")};
const forbidden=():never=>{throw Error("Semantic speech fixture cannot perform I/O or media work");};
const configuration=speechConfigurationSchema.parse({voice_ids:["voice_a"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false});
const workflow_reference_inputs=workflowReferenceInputsSchema.parse({workflow_digest:"a".repeat(64),inputs:[]});
const template=templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:digest("semantic template descriptor")});
const descriptor=standardTemplateDescriptorSchema.parse({bundle:template,canvas:{width:1080,height:1920},category:"static",compatible_resource_fields:[],default_parameters:{},frame_template:"fixture.frame",media_workflow:null,visual_prompt_prefix:""});
const output={schema_version:1 as const,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:150,duration_tolerance_frames:0};
const explicit=["Explicit first.","Explicit second."];
type Kind="standard"|"asset-based";
type CapturedRequest=Parameters<StandardServices["assets"]["synthesizeSpeech"]>[0]|WorkflowSubmitRequest;
type SemanticOptions=Parameters<typeof verifyPipelineSpeechRequest>[0];

/** Caller facts for pure projection only. These values are not an admitted native source,
 * saved creation session, checkpoint publication, production seal or feedback receipt.
 * Real original-pin authority and both live fences are covered by the separate real integration.
 */
function canonicalContext(kind:Kind,workflow:boolean){
 const selection=capabilitySelectionSchema.parse({...baseSelection,...(workflow?{workflow_id:"original-speech"}:{})});
 const speech={mode:workflow?"workflow":"direct",selection,voice_id:"input_fallback",speed:1.1};
 const authoring={schema_version:1,narration:true,visual_kind:kind==="standard"?"graphic":"image",output,shots:[{id:"shot_0",visual_kind:kind==="standard"?"graphic":"image",duration_frames:150}]};
 const source=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id,digest:digest("semantic selected source")});
 const input=kind==="standard"
  ?createStandardInput({schema_version:2,mode:"fixed",text:"Original narration",title:"Speech",split_mode:"line",text_selection:baseSelection,speech,visual:{mode:"none"},authoring},{defaultTemplate:template})
  :createAssetBasedInput({schema_version:2,title:"Speech",intent:"Original narration",analysis_selection:baseSelection,text_selection:baseSelection,assets:[{display_name:"source.png",kind:"image",resource:source}],animation:{mode:"none"},speech,authoring},{defaultTemplate:template});
 if(!input.speech)throw Error("Speech fixture requires original input speech");
 const parts=kind==="standard"?["Original narration"]:["Original first.","Original second."];
 const storyboard=storyboardSchema.parse({title:"Speech",frames:[{index:0,narration:parts.join(" "),image_prompt:null,media_type:kind==="standard"?null:"image",created_at:clock.now().toISOString()}],total_duration:0,config:{api_video_params:descriptor.default_parameters,frame_template:descriptor.frame_template,max_image_prompt_words:60,min_image_prompt_words:30,max_narration_words:0,min_narration_words:0,media_height:1920,media_width:1080,media_workflow:null,n_storyboard:1,ref_audio:null,task_id,template_params:input.template_params,tts_inference_mode:input.speech.mode,tts_speed:input.speech.speed,tts_workflow:selection.workflow_id??null,video_fps:30,voice_id:input.speech.voice_id}});
 if(kind==="standard")return {kind,selection,context:standardContextSchema.parse({schema_version:1,task_id,input,template:descriptor,template_category:"static",title:"Speech",narrations:parts,visual_prompts:[null],storyboard,provider_snapshot:null,workspace_path:`workspaces/${task_id}`,warnings:[],inventory:[],final_probe:null,final_video:null,progress:{completed_work:0,total_work:1}})};
 if(!("assets" in input))throw Error("Asset input required");
 const scene={asset:input.assets[0]!,scene_number:1,duration_seconds:5,narrations:parts};
 return {kind,selection,context:assetBasedContextSchema.parse({schema_version:1,task_id,input,analyzed_assets:[{...scene.asset,description:"Logical source identity"}],template:{bundle:template,canvas:descriptor.canvas,compatible_resource_fields:[],default_parameters:{},frame_template:descriptor.frame_template},title:"Speech",scenes:[scene],script:[{asset_reference:source.id,scene_number:1,duration_seconds:5,narrations:parts}],storyboard,tail_frame:null,provider_snapshot:null,workspace_path:`workspaces/${task_id}`,warnings:[],inventory:[],final_probe:null,final_video:null,progress:{completed_work:5,total_work:8}})};
}

function semanticWork(kind:Kind,context:StandardContextV1|AssetBasedContextV1,selection:ReturnType<typeof capabilitySelectionSchema.parse>){
 const canonical=productionPhaseDraftSchema.parse(pipelineProductionDraft(kind,context));
 const visual={artifact:artifactRefSchema.parse({schema_version:1,id:`art_${"v".repeat(26)}`,task_id,kind:"image",digest:digest("logical visual caller fact")})};
 const authored=buildAuthoredWork({taskId:task_id,title:canonical.title,objective:canonical.objective,plan:{output:canonical.output,narration:true,shots:[{id:"shot_0",visual_kind:"image",duration_frames:150}]},frames:[{index:0,narration:canonical.shots[0]!.text,visual,graphicCaption:true}],sources:[visual],bgm:{mode:"none",music:null,volume:0},inventory:[]});
 const original=videoCreationDocumentSchema.parse({...authored,continuity:{schema_version:1,visual_pins:[],voice_pins:[{id:"voice_pin",selection,voice_id:"voice_a",speed:0.85,locked:true}]},shots:authored.shots.map(shot=>({...shot,narration:canonical.shots[0]!.narration,continuity:{visuals:[],voice_pin_id:"voice_pin"}}))});
 const current=videoCreationDocumentSchema.parse({...original,revision:original.revision+1,shots:original.shots.map(shot=>({...shot,narration:{schema_version:1,parts:explicit}}))});
 const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:kind,pipeline_version:"1.0.0",input:context.input});
 const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id,pipeline_id:kind,pipeline_version:"1.0.0",original_request:request,request_sha256:digest(request),completed_stage:"prepare_production",next_stage:"produce_assets",context:canonical.context,external_task_refs:{},updated_at:clock.now().toISOString()});
 const policy=defaultProductionPhasePolicy(),target_seal={schema_version:1 as const,selector:policy.automatic_repair.target_selector,request_digest:digest(request),policy_digest:digest(policy),draft_digest:digest(original),targets:productionPhaseTargets(original)};
 const projection={phase_id:"phase_speech_semantics",request_digest:digest(request),checkpoint_digest:digest(checkpoint),canonical,prepared:original,current,policy,target_seal,parent_allowance_digest:digest("caller authenticated allowance precondition"),feedback_event_ids:["caller_authenticated_feedback_precondition"]};
 // A pure builder checks the projection's preconditions; it cannot authenticate feedback IDs.
 expect(()=>buildProductionPlan({...projection,feedback_event_ids:[]},digest)).toThrow("production_plan_feedback_authority_required");
 const plan=buildProductionPlan(projection,digest);
 expect(plan.work).toStrictEqual({id:current.id,revision:current.revision,digest:digest(current)});
 expect(plan.effective.shots[0]!.narration?.parts).toStrictEqual(explicit);
 expect(plan.effective.shots[0]!.text).toBe(explicit.join(" "));
 expect(original.shots[0]!.narration?.parts).not.toStrictEqual(explicit);
 return {original,plan,checkpoint};
}

async function captureProducer(kind:Kind,workflow:boolean,context:StandardContextV1|AssetBasedContextV1,plan:ProductionPlan,selection:ReturnType<typeof capabilitySelectionSchema.parse>){
 const seen:CapturedRequest[]=[],external=new Map<string,string>(),progress:number[]=[];
 const runtime:PipelineStepRuntime={taskId:task_id,emitProgress:async value=>{progress.push(value);},externalTaskRef:key=>external.get(key),registerExternalTaskRef:async(key,value)=>{if(external.has(key))throw Error("Duplicate workflow registration");external.set(key,value);}};
 const target=kind==="standard"?0:1;
 const collectRequest=(request:CapturedRequest)=>{
  seen.push(structuredClone(request));
  const token=/^correlation_([a-z0-9]{24})sp$/u.exec(request.correlation_id)?.[1];
  if(!token)throw Error("Unexpected producer correlation");
  const part=kind==="standard"?0:Number.parseInt(token.slice(12),36);
  if(part===target)throw Error("semantic_request_captured");
  if(kind!=="asset-based"||part!==0)throw Error("Unexpected preceding producer part");
 };
 // A controlled logical transport return only to advance asset part 0 to original part 1.
 // It has no bytes, native receipt, publication or provider-accounting authority claim.
 const measured={artifact:artifactRefSchema.parse({schema_version:1,id:`art_${"b".repeat(26)}`,task_id,kind:"audio",digest:digest("logical preceding speech part")}),path:"semantic/part0.wav" as const,size:96044,probe:normalizedProbeSchema.parse({format:{duration:1,format_name:"wav"},streams:[{channels:1,codec_name:"pcm_s16le",codec_type:"audio",sample_rate:48000}]})};
 const services:StandardServices={clock,workspace:{prepare:forbidden},persistence:{saveMetadata:forbidden,saveStoryboard:forbidden},templates:{describe:async()=>descriptor},content:{narrations:forbidden,title:forbidden,visualPrompts:forbidden},media:{segment:forbidden,concat:forbidden,mixBgm:forbidden,probe:forbidden},capabilities:{resolve:async request=>{expect(request.selection).toStrictEqual(selection);return standardCapabilityDescriptorSchema.parse({adapter:{id:"fixture",version:"1.0.0"},media_kind:"audio",selection,speech_configuration:configuration,supports_cancel:false,runninghub_eligible:false,...(workflow?{execution:"workflow",registry_identity:selection.workflow_id,reference_inputs:workflow_reference_inputs}:{execution:"direct",registry_identity:null})});}},assets:{generateImage:forbidden,generateVideo:forbidden,publishGraphic:forbidden,publishStatic:forbidden,render:forbidden,cancelWorkflow:forbidden,synthesizeSpeech:async request=>{collectRequest(request);return measured;},submitWorkflow:async request=>{collectRequest(request);return workflowSubmissionSchema.parse({schema_version:1,adapter:{id:"fixture",version:"1.0.0"},external_task_ref:"semantic-part0",submitted_at:clock.now().toISOString()});},collectWorkflow:async request=>{expect(request.request).toStrictEqual(seen[0]);return measured;}}};
 if(kind==="standard"){
  const projected=applyProductionPlan("standard",standardContextSchema.parse(context),plan);
  await expect(produceAssets(projected,services,new AbortController().signal,runtime)).rejects.toBeDefined();
 }else{
  // Existing production adapter owns workflow_key removal and actual workflow parameter projection.
  // No second positive request builder is handwritten here.
  const artifactStore:ArtifactStore={put:forbidden,get:forbidden,list:forbidden},artifactManifest=new StandardArtifactManifestRegistry();
  const media=new StandardMediaService({artifactStore,artifactManifest,utilityRoot:"semantic-only-no-media-effects",runtimeResolver:forbidden});
  const adapted=createUtilityFixtureAssetBasedServices({standard:services,artifactStore,artifactManifest,media,generationMedia:{resolve:forbidden},ids:{nextCorrelationId:forbidden},standardTaskServices:{create:forbidden}});
  await expect(produceAssetBasedAssets(applyProductionPlan("asset-based",assetBasedContextSchema.parse(context),plan),adapted,new AbortController().signal,runtime)).rejects.toBeDefined();
 }
 expect(seen).toHaveLength(kind==="standard"?1:2);
 if(kind==="asset-based")expect(workflow?workflowSubmitRequestSchema.parse(seen[0]).parameters.text:seen[0]&&"text" in seen[0]?seen[0].text:undefined).toBe(explicit[0]);
 if(workflow&&kind==="asset-based")expect([...external.entries()]).toStrictEqual([["frame.0.speech.0","semantic-part0"]]);
 else expect(external.size).toBe(0);
 const request=seen.at(-1);if(!request)throw Error("Actual producer did not reach original speech target");
 return request;
}

it.each(["standard","asset-based","standard-workflow","asset-workflow"])("binds exact %s original voice and explicit narration to the actual request",async variant=>{
 const workflow=variant.endsWith("workflow"),kind:Kind=variant.startsWith("standard")?"standard":"asset-based";
 const fixture=canonicalContext(kind,workflow),{original,plan,checkpoint}=semanticWork(kind,fixture.context,fixture.selection);
 const request=await captureProducer(kind,workflow,fixture.context,plan,fixture.selection);
 const verifySource=vi.fn(async()=>{throw Error("No-reference speech must never resolve a source");});
 const options:SemanticOptions={task_id,pipeline_id:kind,original,plan,checkpoint,request,configuration,verifySource,...(workflow?{workflow_reference_inputs}:{})};
 const signal=new AbortController().signal;
 expect(await verifyPipelineSpeechRequest(options,signal)).toStrictEqual({frame_index:0,part_index:kind==="standard"?0:1,shot_id:"shot_0"});
 if(workflow){const actual=workflowSubmitRequestSchema.parse(request);expect(actual.parameters.text).toBe(kind==="standard"?explicit.join(" "):explicit[1]);expect(actual.parameters.voice_id).toBe("voice_a");expect(actual.parameters.speed).toBe(0.85);}else{if(!("text" in request))throw Error("Direct request required");expect(request.text).toBe(kind==="standard"?explicit.join(" "):explicit[1]);expect(request.voice).toBe("voice_a");expect(request.speed).toBe(0.85);}
 if(workflow){
  const actual=workflowSubmitRequestSchema.parse(request);
  if(kind==="standard")expect(actual.parameters.frame_index).toBe(0);else expect(Object.hasOwn(actual.parameters,"frame_index")).toBe(false);
  for(const parameters of [{...actual.parameters,text:"Injected narration"},{...actual.parameters,voice_id:"new_voice"},{...actual.parameters,speed:1.1}])await expect(verifyPipelineSpeechRequest({...options,request:{...actual,parameters}},signal)).rejects.toThrow("pipeline_speech_exact_request_mismatch");
  const {frame_index:_index,...withoutIndex}=actual.parameters;
  for(const parameters of kind==="standard"?[withoutIndex,{...actual.parameters,frame_index:1}]:[{...actual.parameters,frame_index:0}])await expect(verifyPipelineSpeechRequest({...options,request:{...actual,parameters}},signal)).rejects.toThrow("pipeline_speech_exact_request_mismatch");
  await expect(verifyPipelineSpeechRequest({...options,workflow_reference_inputs:undefined},signal)).rejects.toThrow("pipeline_speech_workflow_binding_missing");
 }
 // Retain original top-level mutations separately: workflow extras are strict-envelope checks.
 for(const changed of [{...request,text:"Injected narration"},{...request,voice:"new_voice"},{...request,speed:1.1},{...request,unexpected:true},{...request,selection:{...fixture.selection,model_id:"other"}},{...request,task_id:"task_other"},{...request,correlation_id:`correlation_${"0".repeat(23)}2sp`}])await expect(verifyPipelineSpeechRequest({...options,request:changed},signal)).rejects.toThrow();
 const altered=videoCreationDocumentSchema.parse({...original,shots:original.shots.map(({continuity:_continuity,...shot})=>shot)});
 await expect(verifyPipelineSpeechRequest({...options,original:altered},signal)).rejects.toThrow("pipeline_speech_original_pin_mismatch");
 await expect(verifyPipelineSpeechRequest({...options,configuration:{...configuration,voice_ids:["other"]}},signal)).rejects.toThrow("pipeline_speech_retained_configuration_mismatch");
 await expect(verifyPipelineSpeechRequest({...options,configuration:undefined},signal)).rejects.toThrow();
 const withoutPin=videoCreationDocumentSchema.parse({...plan.document,continuity:{schema_version:1,visual_pins:[],voice_pins:[]},shots:plan.document.shots.map(({continuity:_continuity,...shot})=>shot)});
 await expect(verifyPipelineSpeechRequest({...options,plan:productionPlanSchema.parse({...plan,document:withoutPin,work:{id:withoutPin.id,revision:withoutPin.revision,digest:digest(withoutPin)}})},signal)).rejects.toThrow("pipeline_speech_original_pin_missing");
 const mismatched=productionPlanSchema.parse({...plan,effective:{...plan.effective,shots:plan.effective.shots.map(shot=>({...shot,narration:{schema_version:1,parts:["Different."]}}))}});
 await expect(verifyPipelineSpeechRequest({...options,plan:mismatched},signal)).rejects.toThrow("pipeline_speech_sealed_narration_mismatch");
 const emptyDocument=videoCreationDocumentSchema.parse({...plan.document,shots:plan.document.shots.map(shot=>({...shot,narration:{schema_version:1,parts:[]}}))});
 const silent=productionPlanSchema.parse({...plan,document:emptyDocument,work:{id:emptyDocument.id,revision:emptyDocument.revision,digest:digest(emptyDocument)},effective:{...plan.effective,shots:plan.effective.shots.map(shot=>({...shot,text:"",narration:{schema_version:1,parts:[]}}))}});
 await expect(verifyPipelineSpeechRequest({...options,plan:silent},signal)).rejects.toThrow("pipeline_speech_part_mismatch");
 const missingParts=pipelineCheckpointSchema.parse({...checkpoint,context:{...checkpoint.context,...(kind==="standard"?{storyboard:{frames:[]}}:{scenes:[]})}});
 await expect(verifyPipelineSpeechRequest({...options,checkpoint:missingParts},signal)).rejects.toThrow("pipeline_speech_original_parts_missing");
 const audio={id:"retained_narration",revision:0,kind:"audio" as const,digest:digest("logical locked narration"),dependencies:[],content:artifactRefSchema.parse({schema_version:1,id:`art_${"l".repeat(26)}`,task_id,kind:"audio",digest:digest("logical locked narration")})};
 const locked=videoCreationDocumentSchema.parse({...plan.document,artifacts:[...plan.document.artifacts,audio],audio_tracks:[{id:"locked_narration",role:"narration",locked:true,clips:[{id:"locked_clip",artifact:{id:audio.id,revision:0},start_frame:0,duration_frames:150,source_in_frame:0,gain:1,narration_binding:{schema_version:1,shot_id:"shot_0",parts:explicit}}]}]});
 await expect(verifyPipelineSpeechRequest({...options,plan:productionPlanSchema.parse({...plan,document:locked,work:{id:locked.id,revision:locked.revision,digest:digest(locked)}})},signal)).rejects.toThrow("pipeline_speech_original_target_mismatch");
 expect(verifySource).not.toHaveBeenCalled();
});
