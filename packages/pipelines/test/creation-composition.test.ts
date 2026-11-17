import { expect,it } from "vitest";
import { artifactRefSchema,resourceRefSchema,type PipelineCheckpointV1,type PipelineEventV1 } from "@onepix/domain";
import { PipelineRunner } from "../src/runner.js";
import { createCreationCompositionDefinition,type CreationCompositionPipelinePort } from "../src/creation-composition/definition.js";
const taskId=`task_${"a".repeat(26)}`,ref=resourceRefSchema.parse({schema_version:1,task_id:taskId,id:`res_${"r".repeat(26)}`,digest:"a".repeat(64)});
const input={schema_version:1 as const,intent:{execution_id:"execution1",owner:{kind:"creation" as const,admission_id:"admission1"}},expected_owner_digest:"a".repeat(64)};
it("has three real steps, preserves pending reason/checkpoint, and resumes the same execution to verified publication",async()=>{
 const events:PipelineEventV1[]=[];let checkpoint:PipelineCheckpointV1|undefined;const calls:string[]=[];let ready=false;
 const frames = Array.from({ length: 3510 }, (_, index) => ({ pts: String(index * 512), duration: "512" }));
 const evidence = {
  decoded_visual: { frames: frames.map(frame => ({ ...frame, difference: 1, digest: "b".repeat(64) })) },
  sources: [{ frames }],
 };
 const composition:CreationCompositionPipelinePort={admit:async()=>{calls.push("admit");},reconcile:async()=>{calls.push("reconcile");return ready?{status:"ready",receipt_ref:ref}:{status:"pending",stage:"thumbnail",reason:"publication"};},finalize:async request=>{calls.push("finalize");return{schema_version:1,task_id:taskId,pipeline:{id:"creation.compose",version:"1.0.0"},final_video:artifactRefSchema.parse({...ref,id:`art_${"v".repeat(26)}`,kind:"video"}),thumbnail:artifactRefSchema.parse({...ref,id:`art_${"i".repeat(26)}`,kind:"image"}),receipt_ref:request.receipt_ref,work:{id:"work1",revision:0,digest:"a".repeat(64)},variant:{id:"authored",revision:0,purpose:"export",policy_version:"v1"},probe:{},evidence};}};
 let finalized: PipelineCheckpointV1 | undefined;
 const runner=()=>new PipelineRunner({checkpointStore:{load:async()=>checkpoint,save:async value=>{checkpoint=value;if(value.completed_stage==="finalize")finalized=value;},remove:async()=>{checkpoint=undefined;}},clock:{now:()=>new Date("2026-09-08T00:00:00Z")},pipelineEventSink:{emit:async e=>{
  if (e.type === "pipeline.completed" && new TextEncoder().encode(JSON.stringify(e)).byteLength > 256 * 1024) throw Error("Completion event exceeds journal limit");
  events.push(e);
 }},traceSink:{emit:async()=>{}},requestHasher:{hash:async()=>"a".repeat(64)},sleeper:{sleep:async()=>{throw Error("no hidden retry");}}});
 const request={definition:createCreationCompositionDefinition(),input,services:{composition},signal:new AbortController().signal,taskId};
 await expect(runner().run(request)).rejects.toMatchObject({code:"TASK_INTERRUPTED",message:expect.stringContaining("thumbnail:publication")});expect(calls).toEqual(["admit","reconcile"]);expect(events.some(e=>e.type==="pipeline.completed")).toBe(false);expect(checkpoint?.completed_stage).toBe("setup_environment");
 ready=true;const result=await runner().resume(request);if(result.status!=="completed")throw Error("Expected completed composition");expect(result.completed_stages).toEqual(["setup_environment","post_production","finalize"]);expect(result.output.receipt_ref).toEqual(ref);expect(calls).toEqual(["admit","reconcile","reconcile","finalize"]);expect(checkpoint).toBeUndefined();
 expect(finalized).toMatchObject({ next_stage: null, context: { output: { evidence } } });
 expect(result.output.evidence).toEqual({ receipt_digest: ref.digest });
 expect(events.at(-1)).toMatchObject({ type: "pipeline.completed", output: result.output });

 checkpoint = finalized;
 const replay = await runner().resume(request);
 expect(replay).toEqual(result);
 expect(calls).toEqual(["admit", "reconcile", "reconcile", "finalize"]);
});
