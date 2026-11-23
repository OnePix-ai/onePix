import{expect,it,vi}from"vitest";
import{createHash}from"node:crypto";
import{canonicalCreationValue,buildProductionPlan,defaultProductionPhasePolicy,productionPhaseTargets,createStandardInput}from"@onepix/application";
import{videoCreationDocumentSchema,templateBundleRefSchema}from"@onepix/domain";
import{creationFixture}from"../../../../packages/application/test/creation-fixture.js";
import{inheritFailedContinueMotion}from"../../../../packages/node-engine/src/internal/utility/task-session/creation-failed-continue-motion.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
function fixture(){
 const original=creationFixture(),shot=original.shots[0]!;original.revision=2;original.brief.output.duration_frames=150;
 original.shots=[{...shot,id:"windmill",duration_frames:150,candidates:[],visual_requirement:{motion:"required",description:"Blue windmill blades move"}}];delete original.shots[0]!.selected_visual;original.timeline.clips=[];original.resource_bindings=[];
 const preview=structuredClone(original);preview.revision=4;preview.shots[0]!.intent="Blue windmill with two yellow flowers";delete preview.shots[0]!.visual_requirement;preview.shots[0]!.visual_motion={kind:"still"};preview.shots[0]!.candidates=[{id:"image_a",revision:0}];preview.shots[0]!.selected_visual={id:"image_a",revision:0};
 const image=preview.artifacts[0]!;if(image.kind!=="image")throw Error("fixture");image.placeholder={schema_version:1,kind:"storyboard",phase_id:"original_phase"};preview.timeline.clips=[{id:"clip",shot_id:"windmill",artifact:{id:"image_a",revision:0},start_frame:0,duration_frames:150,source_in_frame:0}];
 const current=videoCreationDocumentSchema.parse(preview),policy=defaultProductionPhasePolicy(),request_digest=hash("original_request"),canonical={schema_version:1 as const,task_id:"task_original",pipeline_id:"standard" as const,context:{},title:original.brief.title,objective:original.brief.objective,output:original.brief.output,narration_requested:true,shots:[{id:"windmill",text:"The windmill turns.",duration_frames:150,visual_requirement:original.shots[0]!.visual_requirement!,visual_motion:{kind:"native_video" as const}}]};
 const production=buildProductionPlan({phase_id:"original_phase",request_digest,checkpoint_digest:hash("checkpoint"),canonical,prepared:current,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:hash(policy),draft_digest:hash(current),targets:productionPhaseTargets(current)},parent_allowance_digest:hash("allowance"),feedback_event_ids:[]},hash);
 const execution={kind:"standard" as const,input:{schema_version:2,mode:"fixed",text:"The windmill turns.",visual:{provider_id:"saved",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"pinned-video"},authoring:{schema_version:1 as const,narration:true,visual_kind:"video" as const,output:current.brief.output,shots:[{id:"windmill",visual_kind:"video" as const,visual_intent:current.shots[0]!.intent,duration_frames:150}]}}};
 return{original,current,production,execution};
}
it("inherits original required native motion by stable identity while preserving current flowers, speech and clock",()=>{
 const f=fixture(),before=structuredClone(f.execution),result=inheritFailedContinueMotion(f.execution as never,{document:f.original,production:f.production},f.current);
 expect(result).toMatchObject({input:{text:before.input.text,authoring:{output:before.input.authoring.output,shots:[{id:"windmill",visual_kind:"video",visual_intent:f.current.shots[0]!.intent,visual_requirement:{motion:"required"},visual_motion:{kind:"native_video"}}]}}});expect(f.execution).toEqual(before);
});
it.each(["graphic","optional","still","panzoom","proxy-source","visual-none","renamed"] as const)("rejects original hard-motion downgrade before a fresh admission: %s",kind=>{
 const f=fixture(),raw=JSON.parse(JSON.stringify(f.execution)),shot=raw.input.authoring.shots[0];
 if(kind==="graphic")shot.visual_kind="graphic";
 if(kind==="optional")shot.visual_requirement={motion:"optional"};
 if(kind==="still"){shot.visual_kind="image";shot.visual_motion={kind:"still"};}
 if(kind==="panzoom"){shot.visual_kind="image";shot.visual_motion={kind:"image_pan_zoom",from:{center_x:0.5,center_y:0.5,zoom:1},to:{center_x:0.5,center_y:0.5,zoom:1.2},interpolation:"linear"};}
 if(kind==="proxy-source")shot.source_work=f.current.shots[0]!.selected_visual;
 if(kind==="visual-none")raw.input.visual={mode:"none"};
 if(kind==="renamed")shot.id="another_shot";
 expect(()=>inheritFailedContinueMotion(raw,{document:f.original,production:f.production},f.current)).toThrow("creation_execution_input_invalid");
});
it("retains a compatible owned moving video source and an already explicit required native request",()=>{
 const f=fixture(),raw=JSON.parse(JSON.stringify(f.execution));
 raw.input.authoring.shots[0].source_work={id:"local_video",revision:0};raw.input.visual={mode:"none"};
 const source=inheritFailedContinueMotion(raw,{document:f.original,production:f.production},f.current);
 expect(source).toMatchObject({input:{authoring:{shots:[{source_work:{id:"local_video",revision:0},visual_motion:{kind:"native_video"},visual_requirement:{motion:"required"}}]}}});
 const explicit=JSON.parse(JSON.stringify(f.execution));Object.assign(explicit.input.authoring.shots[0],{visual_motion:{kind:"native_video"},visual_requirement:{motion:"required",description:"Current flowers and moving blades"}});
 expect(inheritFailedContinueMotion(explicit,{document:f.original,production:f.production},f.current)).toEqual(explicit);
});
it("stops the graphic candidate at the live-stage boundary before admission lookup or snapshot activation",async()=>{
 const {DesktopCreationLiveStage}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-live-stage.js"),recovery=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-failed-continue.js");
 const f=fixture(),get=vi.fn(async()=>{throw Error("ADMISSION_SHOULD_NOT_BE_REACHED");}),entry={admissions:{get}} as unknown as import("../../src/utility/task-session/creation-entry.js").DesktopCreationEntry;
 const stage=new DesktopCreationLiveStage(entry,{} as never,"successor"),scope=vi.spyOn(recovery,"failedContinueExecutionRoot").mockResolvedValue({previous_operation_id:"old",original:{document:f.original,request:{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{}}},production:f.production} as never);
 vi.spyOn(stage,"authorization").mockResolvedValue({original:{request:{pipeline_id:"standard"}},grant:{},source:{}} as never);
 const raw=JSON.parse(JSON.stringify(f.execution));raw.input.visual={mode:"none"};raw.input.authoring.shots[0].visual_kind="graphic";raw.input=createStandardInput({...raw.input,speech:{mode:"direct",selection:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"saved",model_id:"saved-speech"},voice_id:"saved-voice"},text_selection:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"saved",model_id:"saved-text"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.720x1280.fixture",version:"1.0.0",digest:"f".repeat(64)})});
 const state={document:f.current,operations:[{id:"old",authorization:{}}],production_phase:{proof:{pipeline_operation_id:"old"}},session:{task_session_id:`task_session_${"a".repeat(26)}`}} as never;
 try{await expect(stage.prepare({schema_version:2,type:"command",assistant_message:"Continue",tool:{id:"pipeline.execute",version:"1.0.0"},input:raw},state,{continuation_id:"successor",operation_id:"new"} as never)).rejects.toThrow("creation_execution_input_invalid");expect(get).not.toHaveBeenCalled();}finally{scope.mockRestore();}
});

it("preserves current flowers when omitted shot defaults inherit stable original moving targets",()=>{
 const f=fixture(),raw=JSON.parse(JSON.stringify(f.execution));delete raw.input.authoring.shots;
 expect(inheritFailedContinueMotion(raw,{document:f.original,production:f.production},f.current)).toMatchObject({input:{authoring:{shots:[{id:"windmill",visual_intent:f.current.shots[0]!.intent,visual_requirement:{motion:"required"},visual_motion:{kind:"native_video"}}]}}});
});
it("uses only original typed video authoring when an older sealed canonical motion field is absent",()=>{
 const f=fixture();delete f.production.effective.shots[0]!.visual_motion;
 const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{authoring:{schema_version:1,narration:true,visual_kind:"video",shots:[{id:"windmill",visual_kind:"video"}]}}};
 expect(inheritFailedContinueMotion(f.execution as never,{document:f.original,production:f.production,request},f.current)).toMatchObject({input:{authoring:{shots:[{id:"windmill",visual_motion:{kind:"native_video"}}]}}});
});

it("reuses the adopted native take and its exact clock before considering a new generation",()=>{
 const f=fixture(),raw=structuredClone(f.execution),clip=f.current.timeline.clips[0]!,shot=f.current.shots[0]!;
 const image=f.current.artifacts[0]!;
 const adopted={...image,kind:"video",id:"adopted_video",content:{...image.content as object,kind:"video"}} as typeof image;
 if(adopted.kind==="image"||adopted.kind==="video")delete adopted.placeholder;
 f.current.artifacts.push(adopted);
 shot.selected_visual={id:adopted.id,revision:adopted.revision};shot.candidates=[shot.selected_visual];shot.visual_motion={kind:"native_video"};
 clip.artifact=shot.selected_visual;clip.source_in_frame=13;
 f.current.audio_tracks=[{id:`source_${shot.id}`,role:"source",locked:true,clips:[{id:"embedded",artifact:shot.selected_visual,start_frame:clip.start_frame,duration_frames:clip.duration_frames,source_in_frame:13,gain:0.8}]}];
 f.production.effective.shots[0]!.source_audio={gain:1,locked:false};
 expect(inheritFailedContinueMotion(raw as never,{document:f.original,production:f.production},f.current)).toMatchObject({
  input:{authoring:{shots:[{source_work:shot.selected_visual,source_in_frame:13,duration_frames:150,source_audio:{gain:0.8,locked:true}}]}}
 });
});

it("reuses an adopted still on plain continuation even when the failed plan had no required motion",()=>{
 const f=fixture(),shot=f.current.shots[0]!,clip=f.current.timeline.clips[0]!,image=f.current.artifacts[0]!;
 if(image.kind!=="image")throw Error("fixture requires its adopted still");
 delete image.placeholder;
 delete f.original.shots[0]!.visual_requirement;
 delete f.production.effective.shots[0]!.visual_requirement;
 delete f.production.effective.shots[0]!.visual_motion;
 clip.source_in_frame=7;
 expect(inheritFailedContinueMotion(f.execution as never,{document:f.original,production:f.production},f.current)).toMatchObject({
  input:{authoring:{shots:[{id:shot.id,visual_kind:"image",source_work:shot.selected_visual,source_in_frame:7,duration_frames:150}]}}
 });
});
