import {expect,it} from "vitest";
import {createShortDramaDefinition,shortDramaPipelineInputSchema} from "../src/short-drama/index.js";
import {validatePipelineDefinition} from "../src/definition.js";
import {productionAuthoringFixture} from "../../application/test/production-authoring-fixture.js";
it("uses nine real production stages with a storyboard barrier before video and no fake Standard identity",()=>{
 const definition=createShortDramaDefinition();expect(()=>validatePipelineDefinition(definition)).not.toThrow();expect(definition.id).toBe("short-drama");expect(definition.steps.map(step=>step.id)).toEqual(["setup_environment","resolve_screenplay","prepare_assets","synthesize_dialogue","plan_storyboards","prepare_production","produce_assets","post_production","finalize"]);
 expect(shortDramaPipelineInputSchema.parse(productionAuthoringFixture()).screenplay.kind).toBe("inline");
});
it("rejects ambiguous speakers, missing asset instances, repeated utterances and hidden speaking roles before dispatch",()=>{
 const input=productionAuthoringFixture();expect(shortDramaPipelineInputSchema.safeParse(input).success).toBe(true);
 expect(shortDramaPipelineInputSchema.safeParse({...input,characters:[]}).success).toBe(false);
 expect(shortDramaPipelineInputSchema.safeParse({...input,instances:input.instances.slice(0,1)}).success).toBe(false);
 const repeated=structuredClone(input);repeated.shots[2]!.dialogue_cues=[{utterance_id:"line_A",delivery:"on_screen"}];expect(shortDramaPipelineInputSchema.safeParse(repeated).success).toBe(false);
 const hidden=structuredClone(input);hidden.shots[1]!.visible_instance_ids=["person_B"];expect(shortDramaPipelineInputSchema.safeParse(hidden).success).toBe(false);
});

import {PipelineRunner} from "../src/runner.js";
import type {PipelineCheckpointV1} from "@onepix/domain";
import {artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import type {ShortDramaPipelineServices} from "../src/short-drama/services.js";
import {productionFixture,json,digest} from "../../application/test/production-snapshot-fixture.js";
it.each(["success","foreign-snapshot","invalid-original","foreign-output"] as const)("enforces the native barrier and verified delivery through the original kernel: %s",async variant=>{
 const taskId="task_drama_kernel",input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),calls:string[]=[],events:string[]=[];let checkpoint:PipelineCheckpointV1|undefined;
 const ref=(label:string)=>resourceRefSchema.parse({...json({label}),task_id:taskId});
 const retained=async(name:string)=>{calls.push(name);return ref(name);};
 const output={schema_version:1 as const,task_id:taskId,pipeline:{id:"short-drama" as const,version:"1.0.0" as const},final_video:artifactRefSchema.parse({schema_version:1,task_id:variant==="foreign-output"?"task_other":taskId,id:`art_${"v".repeat(26)}`,kind:"video",digest:digest("native-video")}),thumbnail:artifactRefSchema.parse({schema_version:1,task_id:taskId,id:`art_${"i".repeat(26)}`,kind:"image",digest:digest("native-thumbnail")}),snapshot:ref("snapshot"),publication:ref("composition"),work:ref("work"),assessment:ref("assessment"),media_summary:{format:{duration:9.2,format_name:"mov,mp4,m4a,3gp,3g2,mj2"},streams:[{codec_type:"video" as const,codec_name:"h264",width:1080,height:1920}]},inventory:[{artifact:artifactRefSchema.parse({schema_version:1,task_id:taskId,id:`art_${"v".repeat(26)}`,kind:"video",digest:digest("native-video")}),frame_index:0,operation:"visual" as const,path:"provider/control.mp4",size_bytes:100,generation_receipt:ref("generation")}]};
 // Host boundaries are controlled here; actual bytes and original receipts are exercised by the native flow tests.
 const controlledDocument=productionFixture().document,preparation={schema_version:1 as const,status:"unavailable" as const,phase_id:"phase_controlled",request_digest:digest(input),draft:controlledDocument,draft_ref:ref("draft"),assessment_ref:ref("assessment"),reason:"Controlled host contract; native media and phase ownership have separate integration tests"},plan={schema_version:1 as const,phase_id:preparation.phase_id,request_digest:preparation.request_digest,checkpoint_digest:digest("checkpoint"),policy_digest:digest("policy"),target_seal_digest:digest("targets"),parent_allowance_digest:digest("allowance"),prepared_document_digest:digest(controlledDocument),work:{id:controlledDocument.id,revision:controlledDocument.revision,digest:digest(controlledDocument)},feedback_event_ids:[],effective:{schema_version:1 as const,task_id:taskId,pipeline_id:"short-drama" as const,context:{},title:controlledDocument.brief.title,objective:controlledDocument.brief.objective,output:controlledDocument.brief.output,narration_requested:false,shots:controlledDocument.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))},document:controlledDocument,source_overrides:[]};
 const services:ShortDramaPipelineServices={drama:{preflight:async()=>{calls.push("preflight");},resolveScreenplay:()=>retained("screenplay"),prepareAssets:()=>retained("assets"),synthesizeDialogue:()=>retained("dialogue"),planStoryboards:()=>retained("storyboards"),prepareProduction:async()=>{calls.push("barrier");if(variant==="invalid-original")throw Error("original_binding_invalid");return{snapshot:variant==="foreign-snapshot"?resourceRefSchema.parse({...ref("snapshot"),task_id:"task_other"}):ref("snapshot"),production_preparation:preparation};},produceAssets:async state=>{expect(state.production_preparation).toEqual(preparation);return{videos:await retained("videos"),snapshot:ref("snapshot"),production_plan:plan,production_work:ref("production-work"),inventory:output.inventory};},postProduction:state=>{expect(state.inventory).toEqual(output.inventory);expect(state.production_work).toEqual(ref("production-work"));return retained("composition");},finalize:async()=>{calls.push("finalize");return output;},verify:async()=>{calls.push("verify");}}};
 const runner=new PipelineRunner({clock:{now:()=>new Date("2026-10-21T00:00:00Z")},checkpointStore:{load:async()=>checkpoint,save:async value=>{checkpoint=value;},remove:async()=>{checkpoint=undefined;}},pipelineEventSink:{emit:async event=>{events.push(event.type);}},traceSink:{emit:async()=>{}},requestHasher:{hash:async value=>digest(value)},sleeper:{sleep:async()=>{throw Error("Unexpected retry");}}});
 const run=runner.run({taskId,input,definition:createShortDramaDefinition(),services,signal:new AbortController().signal});
 if(variant==="success"){expect(await run).toMatchObject({status:"completed",output});expect(calls).toEqual(["preflight","screenplay","assets","dialogue","storyboards","barrier","videos","composition","finalize","verify"]);expect(events).toContain("pipeline.completed");}
 else{await expect(run).rejects.toBeDefined();expect(events).not.toContain("pipeline.completed");if(variant!=="foreign-output")expect(calls).not.toContain("videos");else expect(calls).not.toContain("verify");expect(checkpoint).toBeDefined();}
});

it("finishes an admitted retained export without calling ordinary production or review services",async()=>{
 const taskId="task_recovered_episode",calls:string[]=[];
 const input=shortDramaPipelineInputSchema.parse({...productionAuthoringFixture(),retained_export:{schema_version:1,original_task_id:"task_stopped_episode"}});
 const ref=(label:string)=>resourceRefSchema.parse({...json({label}),task_id:taskId});
 const artifact=(kind:"video"|"image",id:string)=>artifactRefSchema.parse({schema_version:1,task_id:taskId,id:`art_${id.repeat(26)}`,kind,digest:digest(kind)});
 const video=artifact("video","v"),thumbnail=artifact("image","i"),composition=ref("retained-export-proof"),publication=ref("successor-publication");
 const probe={format:{duration:45,format_name:"mov,mp4"},streams:[{codec_type:"video" as const,codec_name:"h264",width:1080,height:1920}]};
 const output={schema_version:1 as const,task_id:taskId,pipeline:{id:"short-drama" as const,version:"1.0.0" as const},final_video:video,thumbnail,snapshot:ref("snapshot"),publication,work:ref("work"),assessment:ref("assessment"),media_summary:probe,inventory:[{artifact:video,frame_index:null,operation:"final" as const,path:"production/media/video.mp4",size_bytes:100,generation_receipt:publication,probe},{artifact:thumbnail,frame_index:null,operation:"thumbnail" as const,path:"production/media/thumb.png",size_bytes:20,generation_receipt:publication}]};
 const denied=async():Promise<never>=>{throw Error("Unexpected ordinary short-drama service");};
 const services:ShortDramaPipelineServices={drama:{
  preflight:denied,resolveScreenplay:denied,prepareAssets:denied,synthesizeDialogue:denied,planStoryboards:denied,
  prepareProduction:denied,produceAssets:denied,postProduction:denied,finalize:denied,verify:denied,afterCheckpoint:denied,
  retainedExport:{
   preflight:async()=>{calls.push("verify original export");},
   produce:async()=>{calls.push("recover and copy original export");return composition;},
   finalize:async state=>{expect(state.composition).toEqual(composition);calls.push("verify successor publication");return output;},
  },
 }};
 let checkpoint:PipelineCheckpointV1|undefined;
 const runner=new PipelineRunner({clock:{now:()=>new Date("2026-10-21T00:00:00Z")},checkpointStore:{load:async()=>checkpoint,save:async value=>{checkpoint=value;},remove:async()=>{checkpoint=undefined;}},pipelineEventSink:{emit:async()=>{}},traceSink:{emit:async()=>{}},requestHasher:{hash:async value=>digest(value)},sleeper:{sleep:denied}});
 await expect(runner.run({taskId,input,definition:createShortDramaDefinition(),services,signal:new AbortController().signal})).resolves.toMatchObject({status:"completed",output});
 expect(calls).toEqual(["verify original export","recover and copy original export","verify successor publication"]);
});
