import {unavailableDramaGenerationAuthority} from "./drama-services-fixture.js";
import {dramaPresentationFixture} from "./drama-presentation-host-fixture.js";
import {expect,it} from "vitest";
import {PipelineRunner} from "@onepix/pipelines";
import {pipelineRequestSchema,type PipelineCheckpointV1,type TaskRunV1} from "@onepix/domain";
import type {ProviderRegistryLease} from "@onepix/model-ports";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {UtilityPipelineExecutionAdapter} from "../../../../packages/node-engine/src/internal/utility/runtime.js";
it.each([false,true])("routes the real native asset factory and keeps the original snapshot across interrupted delivery: %s",async interrupt=>{
 const f=await assetHostFixture(),task=f.f.admission.task_id,lifecycle:string[]=[],events:string[]=[],clock={now:()=>new Date("2026-10-21T00:00:00Z")};let checkpoint:PipelineCheckpointV1|undefined,fail=interrupt;
 const lease={...f.context.lease,release(){lifecycle.push("release");}} as ProviderRegistryLease;
 const checkpoints={load:async()=>checkpoint,save:async(value:PipelineCheckpointV1)=>{checkpoint=value;},remove:async()=>{checkpoint=undefined;}},run:TaskRunV1={schema_version:1,task_id:task,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",status:"failed",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),origin:{kind:"creation",operation_id:f.f.admission.operation_id,task_session_id:f.f.admission.task_session_id},provider_invocation_scope:"direct"};
 const adapter=new UtilityPipelineExecutionAdapter({
  clock,services:{},registry:{get:()=>undefined},checkpoints,taskRuns:{loadRun:async()=>run},
  providerTasks:{
   providers:{retainCurrent:()=>lease,restore:async()=>{lifecycle.push("restore");return lease;}},
   bindings:{completeTask:async()=>{lifecycle.push("complete");}},
   snapshots:{loadForTask:async()=>lease.snapshot,saveForTask:async()=>{lifecycle.push("save");},removeForTask:async()=>{lifecycle.push("remove");}},
   standardTaskServices:{create:()=>{throw Error("must use asset factory");}},
   assetPreparationTaskServices:{create:actual=>({
    ...f.context,lease:actual,services:{assets:{
     ...f.context.services.assets,
     deliver:async(...args)=>{if(fail){fail=false;throw Error("delivery interrupted");}return f.context.services.assets.deliver(...args);},
    }},
   })},
  },
  createRunner:observer=>new PipelineRunner({clock,checkpointStore:checkpoints,requestHasher:{hash:async value=>productionDigest(value)},pipelineEventSink:{emit:event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:async()=>{throw Error("no automatic retries");}}}) as never,
 });
 const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",input:f.input}),observer={onEvent:async(value:any)=>{if(value.kind==="pipeline")events.push(value.event.type);}};
 const result=await adapter.start(task,request,observer);if(interrupt){expect(result.status).toBe("failed");expect(checkpoint?.next_stage).toBe("finalize");expect(lifecycle).not.toContain("remove");expect((await adapter.resume(task,observer)).status).toBe("completed");}else expect(result.status).toBe("completed");
 expect(events).toContain("pipeline.completed");expect(f.submits()).toBe(3);expect(lifecycle).toContain("remove");
});
it("routes the registered short-drama task under its own retained provider identity before effects",async()=>{
 const {dramaStoryboardHostFixture}=await import("./drama-storyboard-host-fixture.js"),{createUtilityShortDramaTaskServiceFactory}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/services.js"),{f,options}=await dramaStoryboardHostFixture(),asset=f.f.f,admission=asset.f.admission,task=admission.task_id,clock={now:()=>new Date("2026-10-21T00:00:00Z")},calls:string[]=[];let checkpoint:PipelineCheckpointV1|undefined;
 const presentation=await dramaPresentationFixture(f.f.input.template);
 const lease={...options.lease,release(){calls.push("release");}} as ProviderRegistryLease,checkpoints={load:async()=>checkpoint,save:async(value:PipelineCheckpointV1)=>{checkpoint=value;},remove:async()=>{checkpoint=undefined;}},factory=createUtilityShortDramaTaskServiceFactory({...asset.hostOptions,authenticateGeneration:unavailableDramaGenerationAuthority,standardTaskServices:{create:()=>({services:{assets:{...asset.imageAssets,...f.options.assets}}})} as never,composition:()=>({sourceAuthority:options.authority,fullPipeline:{prepare:async()=>presentation,options:{runtime:{},utilityRoot:"unused"}}}) as never,audio:f.options.audio as never});
 const adapter=new UtilityPipelineExecutionAdapter({clock,services:{},registry:{get:()=>undefined},checkpoints,taskRuns:{loadRun:async()=>undefined},providerTasks:{providers:{retainCurrent:()=>lease,restore:async()=>lease},bindings:{completeTask:async()=>{}},snapshots:{loadForTask:async()=>lease.snapshot,saveForTask:async()=>{},removeForTask:async()=>{}},standardTaskServices:{create:()=>{throw Error("no Standard task");}},shortDramaTaskServices:{create:actual=>{calls.push("factory");const real=factory.create(actual);return{...real,services:{drama:{...real.services.drama,preflight:async(...args)=>{await real.services.drama.preflight(...args);calls.push("preflight");throw Error("controlled_stop_before_paid_media");}}}};}}},createRunner:observer=>new PipelineRunner({clock,checkpointStore:checkpoints,requestHasher:{hash:async value=>productionDigest(value)},pipelineEventSink:{emit:event=>observer.onEvent({kind:"pipeline",event})},traceSink:{emit:event=>observer.onEvent({kind:"trace",event})},sleeper:{sleep:async()=>{throw Error("no retries");}}}) as never});
 expect((await adapter.start(task,pipelineRequestSchema.parse(admission.request),{onEvent:async()=>{}})).status).toBe("failed");expect(calls).toEqual(["factory","preflight","release"]);expect(asset.submits()).toBe(0);expect(f.requests).toHaveLength(0);
});
