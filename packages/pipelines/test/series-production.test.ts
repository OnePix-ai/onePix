import {expect,it} from "vitest";
import {createSeriesProductionDefinition} from "../src/series-production/index.js";
import {validatePipelineDefinition} from "../src/definition.js";
import {deriveSeriesDelivery} from "../../application/src/series/delivery.js";
import {resourceRefSchema,artifactRefSchema} from "@onepix/domain";
const task=`task_${"a".repeat(26)}`,child=`task_${"b".repeat(26)}`,digest="a".repeat(64);
const ref=(owner=task)=>resourceRefSchema.parse({schema_version:1,task_id:owner,id:`res_${"c".repeat(26)}`,digest});
const episode=(status="succeeded")=>({episode_id:"E2",node_id:"episode_E2",task_id:child,status,output:status==="succeeded"?{final_video:artifactRefSchema.parse({schema_version:1,task_id:child,id:`art_${"v".repeat(26)}`,kind:"video",digest}),thumbnail:artifactRefSchema.parse({schema_version:1,task_id:child,id:`art_${"i".repeat(26)}`,kind:"image",digest}),publication:ref(child),assessment:ref(child),project_publication:ref(child)}:undefined});
it("registers an exact nine-stage series lifecycle without a fabricated video timeline",()=>{
 const definition=createSeriesProductionDefinition();expect(()=>validatePipelineDefinition(definition)).not.toThrow();expect(definition.id).toBe("series-production");expect(definition.steps.map(step=>step.id)).toEqual(["setup_environment","resolve_series","prepare_scripts","prepare_shared_assets","materialize_episodes","seal_episode_inputs","produce_episodes","assess_series","finalize"]);
});
it.each(["failed","unknown","cancelled","blocked"])("only reports the requested E2 as partial when it is %s",async status=>{
 const delivery=await deriveSeriesDelivery({schema_version:1,task_id:task,series_id:"series_A",requested_episode_ids:["E2"],journal:ref(),episodes:[episode(status)],shared_assets:[],manifest:ref(),root_publication:{status:"published",receipt:ref()},product_acceptance:"unassessed"});
 expect(delivery.status).toBe("partial");expect(delivery.requested_episode_ids).toEqual(["E2"]);expect(delivery.product_acceptance).toBe("unassessed");
});
it("requires exact child and root publication and rejects a foreign task artifact",async()=>{
 const input={schema_version:1,task_id:task,series_id:"series_A",requested_episode_ids:["E2"],journal:ref(),episodes:[episode()],shared_assets:[],manifest:ref(),root_publication:{status:"failed",reason:"Project root changed"},product_acceptance:"unassessed"};
 expect((await deriveSeriesDelivery(input)).status).toBe("partial");
 const complete={...input,root_publication:{status:"published",receipt:ref()}};expect((await deriveSeriesDelivery(complete)).status).toBe("complete");
 const foreign=episode();foreign.output!.final_video={...foreign.output!.final_video,task_id:task};await expect(deriveSeriesDelivery({...complete,episodes:[foreign]})).rejects.toThrow();
 await expect(deriveSeriesDelivery({...complete,requested_episode_ids:["E1","E2"]})).rejects.toThrow();
});
import {seriesProductionFixture} from "../../application/test/series-production-fixture.js";
import {PipelineRunner} from "../src/runner.js";
import {productionValueDigest} from "@onepix/application";
it("seals every selected script before the single shared preparation barrier and keeps exact lifecycle recovery",async()=>{
 const fixture=await seriesProductionFixture(["E2"]),events:string[]=[];let saved:any,sharedCalls=0;
 const retain=async(name:string)=>{events.push(name);return ref();};
 const output=await deriveSeriesDelivery({schema_version:1,task_id:task,series_id:"series_A",requested_episode_ids:["E2"],journal:ref(),episodes:[episode()],shared_assets:[],manifest:ref(),root_publication:{status:"published",receipt:ref()},product_acceptance:"unassessed"});
 const services={series:{preflight:async()=>{events.push("preflight");},resolve:()=>retain("resolve"),prepareScripts:()=>retain("scripts"),prepareSharedAssets:()=>{sharedCalls++;expect(events).toContain("scripts");return retain("shared");},materializeEpisodes:()=>retain("materialize"),sealEpisodeInputs:()=>retain("seal"),produceEpisodes:()=>{expect(events).toEqual(["preflight","resolve","scripts","shared","materialize","seal"]);return retain("episodes");},assess:()=>retain("assess"),finalize:async()=>({schema_version:1 as const,task_id:task,pipeline:{id:"series-production" as const,version:"1.0.0" as const},delivery:output,delivery_reference:ref()}),verify:async()=>{events.push("verify");}}};
 const runner=new PipelineRunner({clock:{now:()=>new Date("2026-10-21T00:00:00Z")},checkpointStore:{load:async()=>saved,save:async value=>{saved=value;},remove:async()=>{saved=undefined;}},pipelineEventSink:{emit:async()=>{}},traceSink:{emit:async()=>{}},requestHasher:{hash:value=>productionValueDigest(value)},sleeper:{sleep:async()=>{throw Error("No blind retries");}}});
 const result=await runner.run({taskId:task,input:fixture.input,definition:createSeriesProductionDefinition(),services,signal:new AbortController().signal});expect(result.status).toBe("completed");expect(sharedCalls).toBe(1);expect(events).toEqual(["preflight","resolve","scripts","shared","materialize","seal","episodes","assess","verify"]);
});
