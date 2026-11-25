import {expect,it,vi} from "vitest";
import {creationExecutionInputsSchema} from "@onepix/agent-contracts";
import {templateBundleRefSchema} from "@onepix/domain";
import {prepareCreationExecutionRequest} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-execution-policy.js";
const select=(model_id:string)=>({model_id,profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"configured-provider"});
const template=templateBundleRefSchema.parse({id:"onepix.720x1280.test",version:"1.0.0",digest:"f".repeat(64)});
const catalog=[{...select("text"),capabilities:["text"]},{...select("selected-video"),capabilities:["video"]},{...select("other-video"),capabilities:["video"]},{...select("speech"),capabilities:["speech"],speech_configuration:{voice_ids:["saved-voice"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false}}].map(row=>({...row,alias:"Saved",provider_display_name:"Configured",model_display_name:row.model_id}));
const inputs=()=>creationExecutionInputsSchema.parse({schema_version:1,provider_snapshot:{id:`provider_snapshot_${"a".repeat(64)}`,digest:"a".repeat(64)},capability_catalog:catalog,capability_defaults:{text:select("text"),video:select("selected-video"),speech:select("speech")},resolved_model_policy:{schema_version:2,planning:select("text"),execution:{text:select("text"),video:select("selected-video"),speech:select("speech")},automatic_execution:["image","vision","transcription"]},standard_template:template});
const request=(video="selected-video",voice:string|null="saved-voice")=>({kind:"standard",input:{schema_version:2,mode:"generate",text:"Paper boat on a pond",text_selection:select("text"),visual:select(video),speech:{mode:"direct",selection:select("speech"),...(voice===null?{}:{voice_id:voice})},authoring:{schema_version:1,narration:true,visual_kind:"video"},n_scenes:1}});
it("seals direct series authoring with the same owned state and retained template catalog",async()=>{
 const {seriesProductionFixture}=await import("../../../../packages/application/test/series-production-fixture.js"),{createStoryStateSnapshot,canonicalCreationValue}=await import("@onepix/application"),{input}=await seriesProductionFixture(["E1"]);
 input.script_model=select("text");input.shared_assets.image!.selection=select("image");
 for(const episode of input.episodes){episode.recipe.storyboard.selection=select("image");episode.recipe.video.selection=select("selected-video");for(const character of episode.recipe.characters)if(character.voice){character.voice.selection=select("speech");character.voice.voice_id="saved-voice";}}
 input.scripts[0]!.context.input_state.digest="a".repeat(64);input.scripts[0]!.context.outline.input_state_digest="a".repeat(64);
 const configured=inputs();configured.capability_catalog=[...configured.capability_catalog,{...select("image"),capabilities:["image"],alias:"Image",provider_display_name:"Configured",model_display_name:"image"}];
 configured.authoring_recipes=[{schema_version:1,policy:"caption-recipe-v1",bundle:template,layout:"video-caption",parameters:{}}];
 const result=await prepareCreationExecutionRequest(JSON.parse(canonicalCreationValue({kind:"series-production",input})),configured,{work:input.work,fresh:true,check:async()=>{}});
 if(result.kind!=="series-production")throw Error("series");
 expect(result.input.scripts[0]!.context.input_state).toEqual(await createStoryStateSnapshot(input.scripts[0]!.context.input_state.content));expect(result.input.episodes[0]!.recipe.template).toEqual(template);
});
it("rejects a conflicting selected video model before submission instead of substituting it",async()=>{
 const submit=vi.fn();await expect(prepareCreationExecutionRequest(request("other-video"),inputs()).then(submit)).rejects.toThrow("creation_execution_model_unavailable:video");expect(submit).not.toHaveBeenCalled();
});
it("rejects an invented voice while retaining narration and exposes a finite correction reason",async()=>{
 const error=await prepareCreationExecutionRequest(request("selected-video","private-unused-voice"),inputs()).catch(error=>error);
 expect(error).toMatchObject({message:"creation_speech_voice_unavailable",validation:{schema_version:1,issues:[{code:"invalid_value",path:["input","speech","voice_id"]}]}});
 expect(JSON.stringify(error)).not.toContain("private-unused-voice");
});

it("identifies each invalid series voice at its episode and character slot",async()=>{
 const {seriesProductionFixture}=await import("../../../../packages/application/test/series-production-fixture.js");
 const {input}=await seriesProductionFixture(["E1","E2"]);
 const configured=inputs();
 configured.authoring_recipes=[{schema_version:1,policy:"caption-recipe-v1",bundle:template,layout:"video-caption",parameters:{}}];
 input.episodes.forEach((episode,index)=>episode.recipe.characters.forEach(character=>{
  if(character.voice){character.voice.selection=select("speech");character.voice.voice_id=index===1?"private-unused-voice":"saved-voice";}
 }));
 const characters=input.episodes[1]!.recipe.characters.flatMap((character,index)=>character.voice?[index]:[]);
 expect(characters.length).toBeGreaterThan(0);
 const error=await prepareCreationExecutionRequest(JSON.parse(JSON.stringify({kind:"series-production",input})),configured,{work:input.work,fresh:true,check:async()=>{}}).catch(error=>error);
 expect(error).toMatchObject({message:"creation_speech_voice_unavailable",validation:{schema_version:1,issues:characters.map(index=>({code:"invalid_value",path:["input","episodes",1,"recipe","characters",index,"voice","voice_id"]}))}});
 expect(JSON.stringify(error)).not.toContain("private-unused-voice");
});
it("uses the retained catalogue default for an omitted voice and preserves selected video and spoken brief",async()=>{
 const result=await prepareCreationExecutionRequest(request("selected-video",null),inputs());expect(result).toMatchObject({kind:"standard",input:{text:"Paper boat on a pond",visual:select("selected-video"),speech:{voice_id:"saved-voice"},authoring:{narration:true}}});
});
it("validates shot-specific selections as well as the fallback visual model",async()=>{
 const raw=request();raw.input.authoring=Object.assign(raw.input.authoring,{shots:[{id:"shot_1",visual_kind:"video",selection:select("other-video")} ]});
 await expect(prepareCreationExecutionRequest(raw,inputs())).rejects.toThrow("creation_execution_model_unavailable:video");
});
it("does not consult current global defaults or permit unavailable models through an explicit-null automatic choice",async()=>{
 const original=inputs();original.resolved_model_policy={schema_version:2,planning:select("text"),execution:{text:select("text"),speech:select("speech")},automatic_execution:["video"]};
 await expect(prepareCreationExecutionRequest(request("other-video"),original)).resolves.toMatchObject({input:{visual:select("other-video")}});
 await expect(prepareCreationExecutionRequest(request("not-in-original-catalog"),original)).rejects.toThrow("creation_execution_model_unavailable:video");
});

// Exercise the actual preparation boundary: no admission lookup, workspace write,
// provider snapshot activation or kernel request is reached on either rejection.
it.each(["model","voice"] as const)("stops %s mismatch at live-stage admission before any effect",async kind=>{
 const {DesktopCreationLiveStage}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-live-stage.js");
 const get=vi.fn(async()=>undefined);
 const entry={admissions:{get}} as unknown as import("../../src/utility/task-session/creation-entry.js").DesktopCreationEntry;
 const stage=new DesktopCreationLiveStage(entry,{} as import("../../src/utility/agent/runtime-factory.js").CreationModelIdentityV1,"original",async()=>inputs());
 vi.spyOn(stage,"authorization").mockResolvedValue({} as Awaited<ReturnType<typeof stage.authorization>>);
 const input=request(kind==="model"?"other-video":"selected-video",kind==="voice"?"Cherry":"saved-voice");
 const state={session:{task_session_id:`task_session_${"a".repeat(26)}`}} as Parameters<typeof stage.prepare>[1];
 await expect(stage.prepare({schema_version:2,type:"command",tool:{id:"pipeline.execute",version:"1.0.0"},input,assistant_message:"Create"},state,{} as Parameters<typeof stage.prepare>[2])).rejects.toThrow(kind==="model"?"creation_execution_model_unavailable:video":"creation_speech_voice_unavailable");
 expect(get).not.toHaveBeenCalled();
});
it("permits an explicit custom voice only when the retained exact provider configuration permits it",async()=>{
 const original=inputs();const speech=original.capability_catalog.find(row=>row.model_id==="speech")!;
 const configured={...original,capability_catalog:original.capability_catalog.map(row=>row===speech?{...row,speech_configuration:{...row.speech_configuration!,voice_ids:[],custom_voice_id_allowed:true}}:row)};
 await expect(prepareCreationExecutionRequest(request("selected-video","registered-custom"),configured)).resolves.toMatchObject({input:{speech:{voice_id:"registered-custom"}}});
});

it("accepts an already canonical pipeline command with null template parameters under its original voice and model policy",async()=>{
 const canonical=await prepareCreationExecutionRequest(request(),inputs());
 expect(await prepareCreationExecutionRequest(JSON.parse(JSON.stringify(canonical)),inputs())).toEqual(canonical);
});
it("reports only finite schema-owned input paths for pre-admission correction",async()=>{
 const raw=JSON.parse(JSON.stringify(request()));raw.input.n_scenes="synthetic-private-invalid-value";
 const error=await prepareCreationExecutionRequest(raw,inputs()).catch(error=>error);
 expect(error).toMatchObject({message:"creation_execution_input_invalid",validation:{schema_version:1,issues:[{code:"invalid_type",path:["input","n_scenes"],expected_type:"number"}]}});
 expect(JSON.stringify(error)).not.toContain("synthetic-private-invalid-value");
});

it("reports the original short-drama shot ordinal when a required visible subject is missing",async()=>{
 const {DesktopCreationLiveStage}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-live-stage.js");
 const {productionAuthoringFixture}=await import("../../../../packages/application/test/production-authoring-fixture.js");
 const {productionFixture,digest}=await import("../../../../packages/application/test/production-snapshot-fixture.js");
 const {shortDramaPipelineInputSchema}=await import("@onepix/application");
 const {document}=productionFixture(), input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
 const invariant="Keep the same navy coat.";
 document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"lead",kind:"character",shot_ids:["S1","S2","S3"],invariants:invariant,visual_inputs:[],preparation:{pipeline:"short-drama",subject_ids:["A"]}}]};
 input.asset_preparation.plan.assets.find(asset=>asset.definition.asset_id==="A")!.definition.invariants.push({id:"original_coat",kind:"costume",value:invariant,locked:true});
 input.work={id:document.id,revision:document.revision,digest:digest(document)};input.template=template;
 input.asset_preparation.image!.selection=select("image");input.storyboard.selection=select("image");input.video.selection=select("selected-video");
 for(const character of input.characters)if(character.voice){character.voice.selection=select("speech");character.voice.voice_id="saved-voice";}
 const configured=inputs();configured.capability_catalog=[...configured.capability_catalog,{...select("image"),capabilities:["image"],alias:"Image",model_display_name:"Image",provider_display_name:"Configured"}];
 configured.authoring_recipes=[{schema_version:1,policy:"caption-recipe-v1",bundle:template,layout:"video-caption",parameters:{}}];
 const get=vi.fn();const entry={admissions:{get}} as unknown as import("../../src/utility/task-session/creation-entry.js").DesktopCreationEntry;
 const stage=new DesktopCreationLiveStage(entry,{} as import("../../src/utility/agent/runtime-factory.js").CreationModelIdentityV1,"original",async()=>configured);
 vi.spyOn(stage,"authorization").mockResolvedValue({} as Awaited<ReturnType<typeof stage.authorization>>);
 const state={session:{task_session_id:`task_session_${"a".repeat(26)}`},document} as Parameters<typeof stage.prepare>[1];
 const error=await stage.prepare({schema_version:2,type:"command",tool:{id:"pipeline.execute",version:"1.0.0"},input:JSON.parse(JSON.stringify({kind:"short-drama",input})),assistant_message:"Create"},state,{} as Parameters<typeof stage.prepare>[2]).catch(error=>error);
 expect(error).toMatchObject({message:"creation_continuity_native:subject_not_in_shot",validation:{schema_version:1,issues:[{code:"invalid_value",path:["input","shots",2]}]}});
 expect(get).not.toHaveBeenCalled();
});

it("bridges only the current authenticated work's stable visual intent before native admission without changing spoken text",async()=>{
 const {DesktopCreationLiveStage}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-live-stage.js"),{pipelineRequestSchema}=await import("@onepix/domain");
 const get=vi.fn(async()=>{throw Error("ADMISSION_BOUNDARY_REACHED");}),entry={admissions:{get}} as unknown as import("../../src/utility/task-session/creation-entry.js").DesktopCreationEntry;
 const stage=new DesktopCreationLiveStage(entry,{} as import("../../src/utility/agent/runtime-factory.js").CreationModelIdentityV1,"original",async()=>inputs());
 vi.spyOn(stage,"authorization").mockResolvedValue({} as Awaited<ReturnType<typeof stage.authorization>>);
 const visual="蓝色小风车立于春日草地，定格卡通质感，叶片缓转，镜头推进。",raw={...request(),input:{...request().input,mode:"fixed",text:"风车轻轻转。",split_mode:"sentence",authoring:{schema_version:1,narration:true,visual_kind:"video",shots:[{id:"windmill",visual_kind:"video",duration_frames:150}]}}};
 delete (raw.input as Record<string,unknown>).n_scenes;
 const state={session:{task_session_id:`task_session_${"a".repeat(26)}`},document:{work_kind:"video",shots:[{id:"windmill",intent:visual,visual_requirement:{motion:"required",description:visual}}]}} as Parameters<typeof stage.prepare>[1];
 const parse=vi.spyOn(pipelineRequestSchema,"parse");
 try{await expect(stage.prepare({schema_version:2,type:"command",tool:{id:"pipeline.execute",version:"1.0.0"},input:JSON.parse(JSON.stringify(raw)),assistant_message:"Create"},state,{} as Parameters<typeof stage.prepare>[2])).rejects.toThrow("ADMISSION_BOUNDARY_REACHED");
 expect(parse.mock.results.at(-1)?.value).toMatchObject({input:{text:"风车轻轻转。",authoring:{shots:[{id:"windmill",visual_intent:visual,visual_requirement:{motion:"required",description:visual}}]}}});}
 finally{parse.mockRestore();}
});
