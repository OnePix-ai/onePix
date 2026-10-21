import {expect,it} from "vitest";
import {z} from "zod";
import {pipelineStages,type PipelineCheckpointV1,type PipelineEventV1} from "@onepix/domain";
import {PipelineRunner} from "../src/index.js";

it("durably yields before bulk, retains original checkpoint, and resumes the same request only after exact confirmation",async()=>{
 let saved:PipelineCheckpointV1|undefined,confirmed=false,terminal=0,removed=0;
 const calls:string[]=[],events:PipelineEventV1[]=[],gateCheckpoints:PipelineCheckpointV1[]=[];
 const definition={id:"fixture",version:"1.0.0",inputSchema:z.object({seed:z.number()}),contextSchema:z.object({seed:z.number()}),outputSchema:z.object({seed:z.number()}),createContext:async(input:{seed:number})=>input,buildResult:async(context:{seed:number})=>context,
  steps:pipelineStages.map(id=>({id,version:"1.0.0",retryPolicy:{decide:()=>({retry:false as const})},execute:async(context:{seed:number})=>{calls.push(id);return context;}})),
  afterCheckpoint:async(checkpoint:PipelineCheckpointV1)=>{
   if(checkpoint.completed_stage!=="initialize_storyboard")return undefined;
   expect(saved).toEqual(checkpoint);expect(checkpoint.original_request?.input).toEqual({seed:42});gateCheckpoints.push(structuredClone(checkpoint));
   return confirmed?undefined:{schema_version:1 as const,phase_id:"phase_1",stage:"rough_cut" as const,work:{id:"work",revision:1},request_digest:"a".repeat(64),checkpoint_digest:"b".repeat(64),artifacts:[]};
  },
 };
 const dependencies={checkpointStore:{load:async()=>saved,save:async(value:PipelineCheckpointV1)=>{saved=structuredClone(value);},remove:async()=>{removed++;saved=undefined;}},clock:{now:()=>new Date("2026-10-01T00:00:00.000Z")},pipelineEventSink:{emit:async(event:PipelineEventV1)=>{events.push(event);}},requestHasher:{hash:async()=>"a".repeat(64)},sleeper:{sleep:async()=>{}},traceSink:{emit:async()=>{}},terminalCapture:{capture:async()=>{terminal++;}}};
 const input={definition,services:{},signal:new AbortController().signal,taskId:"task_review",input:{seed:42}};
 const first=await new PipelineRunner(dependencies).run(input);
 expect(first.status).toBe("awaiting_review");expect(calls).not.toContain("produce_assets");expect(removed).toBe(0);expect(terminal).toBe(0);
 expect(events.some(event=>event.type==="pipeline.completed")).toBe(false);
 const original=structuredClone(saved),again=await new PipelineRunner(dependencies).resume(input);
 expect(again.status).toBe("awaiting_review");expect(saved).toEqual(original);expect(calls.filter(stage=>stage==="initialize_storyboard")).toHaveLength(1);
 confirmed=true;
 expect((await new PipelineRunner(dependencies).resume(input)).status).toBe("completed");
 expect(calls.filter(stage=>stage==="produce_assets")).toHaveLength(1);expect(terminal).toBe(1);expect(removed).toBe(1);
 expect(gateCheckpoints).toHaveLength(3);expect(gateCheckpoints[2]).toEqual(original);
});
it("resumes a confirmed final review from its null-next-stage checkpoint without repeating any step",async()=>{
 let saved:PipelineCheckpointV1|undefined,confirmed=false,steps=0,terminals=0;const definition={id:"fixture",version:"1.0.0",inputSchema:z.object({seed:z.number()}),contextSchema:z.object({seed:z.number()}),outputSchema:z.object({seed:z.number()}),createContext:async(input:{seed:number})=>input,buildResult:async(context:{seed:number})=>context,steps:pipelineStages.map(id=>({id,version:"1.0.0",retryPolicy:{decide:()=>({retry:false as const})},execute:async(context:{seed:number})=>{steps++;return context;}})),afterCheckpoint:async(checkpoint:PipelineCheckpointV1)=>checkpoint.completed_stage!=="finalize"||confirmed?undefined:{schema_version:1 as const,phase_id:"final_original",stage:"final" as const,work:{id:"work",revision:0},request_digest:"a".repeat(64),checkpoint_digest:"b".repeat(64),artifacts:[]}},runner=new PipelineRunner({checkpointStore:{load:async()=>saved,save:async value=>{saved=value;},remove:async()=>{saved=undefined;}},clock:{now:()=>new Date("2026-10-21T00:00:00Z")},requestHasher:{hash:async()=>"a".repeat(64)},pipelineEventSink:{emit:async()=>{}},traceSink:{emit:async()=>{}},sleeper:{sleep:async()=>{}},terminalCapture:{capture:async()=>{terminals++;}}}),input={definition,taskId:"task_final_review",input:{seed:42},services:{},signal:new AbortController().signal};expect((await runner.run(input)).status).toBe("awaiting_review");expect(saved?.next_stage).toBeNull();expect((await runner.resume(input)).status).toBe("awaiting_review");expect(steps).toBe(pipelineStages.length);confirmed=true;expect((await runner.resume(input)).status).toBe("completed");expect(steps).toBe(pipelineStages.length);expect(terminals).toBe(1);
});
