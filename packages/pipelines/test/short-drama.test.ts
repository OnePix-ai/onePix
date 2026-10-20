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
 const repeated=structuredClone(input);repeated.shots[2]!.utterance_ids=["line_A"];expect(shortDramaPipelineInputSchema.safeParse(repeated).success).toBe(false);
 const hidden=structuredClone(input);hidden.shots[1]!.visible_instance_ids=["person_B"];expect(shortDramaPipelineInputSchema.safeParse(hidden).success).toBe(false);
});

import {PipelineRunner} from "../src/runner.js";
import type {PipelineCheckpointV1} from "@onepix/domain";
import {artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import type {ShortDramaPipelineServices} from "../src/short-drama/services.js";
import {json,digest} from "../../application/test/production-snapshot-fixture.js";
it.each(["success","foreign-snapshot","invalid-original","foreign-output"] as const)("enforces the native barrier and verified delivery through the original kernel: %s",async variant=>{
 const taskId="task_drama_kernel",input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),calls:string[]=[],events:string[]=[];let checkpoint:PipelineCheckpointV1|undefined;
 const ref=(label:string)=>resourceRefSchema.parse({...json({label}),task_id:taskId});
 const retained=async(name:string)=>{calls.push(name);return ref(name);};
 const output={schema_version:1 as const,task_id:taskId,pipeline:{id:"short-drama" as const,version:"1.0.0" as const},final_video:artifactRefSchema.parse({schema_version:1,task_id:variant==="foreign-output"?"task_other":taskId,id:`art_${"v".repeat(26)}`,kind:"video",digest:digest("native-video")}),thumbnail:artifactRefSchema.parse({schema_version:1,task_id:taskId,id:`art_${"i".repeat(26)}`,kind:"image",digest:digest("native-thumbnail")}),snapshot:ref("snapshot"),publication:ref("composition"),work:ref("work"),assessment:ref("assessment")};
 // Host boundaries are controlled here; actual bytes and original receipts are exercised by the native flow tests.
 const services:ShortDramaPipelineServices={drama:{preflight:async()=>{calls.push("preflight");},resolveScreenplay:()=>retained("screenplay"),prepareAssets:()=>retained("assets"),synthesizeDialogue:()=>retained("dialogue"),planStoryboards:()=>retained("storyboards"),prepareProduction:async()=>{calls.push("barrier");if(variant==="invalid-original")throw Error("original_binding_invalid");return variant==="foreign-snapshot"?resourceRefSchema.parse({...ref("snapshot"),task_id:"task_other"}):ref("snapshot");},produceAssets:()=>retained("videos"),postProduction:()=>retained("composition"),finalize:async()=>{calls.push("finalize");return output;},verify:async()=>{calls.push("verify");}}};
 const runner=new PipelineRunner({clock:{now:()=>new Date("2026-10-21T00:00:00Z")},checkpointStore:{load:async()=>checkpoint,save:async value=>{checkpoint=value;},remove:async()=>{checkpoint=undefined;}},pipelineEventSink:{emit:async event=>{events.push(event.type);}},traceSink:{emit:async()=>{}},requestHasher:{hash:async value=>digest(value)},sleeper:{sleep:async()=>{throw Error("Unexpected retry");}}});
 const run=runner.run({taskId,input,definition:createShortDramaDefinition(),services,signal:new AbortController().signal});
 if(variant==="success"){expect(await run).toMatchObject({status:"completed",output});expect(calls).toEqual(["preflight","screenplay","assets","dialogue","storyboards","barrier","videos","composition","finalize","verify"]);expect(events).toContain("pipeline.completed");}
 else{await expect(run).rejects.toBeDefined();expect(events).not.toContain("pipeline.completed");if(variant!=="foreign-output")expect(calls).not.toContain("videos");else expect(calls).not.toContain("verify");expect(checkpoint).toBeDefined();}
});
