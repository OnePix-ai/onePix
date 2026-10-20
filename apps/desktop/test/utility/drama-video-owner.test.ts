import {expect,it} from "vitest";
import {DramaVideoService} from "@onepix/application";
import {dramaVideoFixture} from "../../../../packages/application/test/drama-video-fixture.js";
const signal=new AbortController().signal;
it.each([false,true])("uses_frozen_native_or_postprocess_route_without_duplicate_voice (postprocess=%s)",async postprocess=>{
 const f=await dramaVideoFixture(postprocess),service=new DramaVideoService(f.ports as never),receipts=await Promise.all(["S1","S2","S3"].map(shot=>service.produce(f.input(shot),signal)));
 expect(receipts.map(row=>row.requested_native_duration_seconds)).toEqual([2,3,5]);expect(receipts.map(row=>row.range.duration_frames)).toEqual([60,90,126]);expect(receipts.every(row=>row.provider_audio==="discard")).toBe(true);expect(receipts.map(row=>row.canonical_dialogue.length)).toEqual([0,1,1]);expect(receipts[1]!.speaker_role_id).toBe("A");expect(receipts[2]!.speaker_role_id).toBe("B");
 expect(f.requests).toHaveLength(postprocess?5:3);const first=f.requests.find(row=>row.key===receipts[0]!.requests[0]!.key)!;expect(first.request.inputs).toHaveLength(1);
 if(postprocess){const lip=f.requests.filter(row=>row.kind==="workflow");expect(lip).toHaveLength(2);expect(lip[0]!.request.resources).toHaveLength(2);expect(lip[0]!.request.artifacts).toEqual([]);}else expect((f.requests[1]!.request.inputs as {kind:string}[]).map(item=>item.kind)).toEqual(["first_frame","driving_audio"]);
});
it("reuses retained exact clips and rejects short speech coverage without looping or another submit",async()=>{
 const f=await dramaVideoFixture(),service=new DramaVideoService(f.ports as never),first=await service.produce(f.input(),signal);expect(await service.produce(f.input(),signal)).toEqual(first);expect(f.requests).toHaveLength(1);
 const short=await dramaVideoFixture();short.short();await expect(new DramaVideoService(short.ports as never).produce(short.input(),signal)).rejects.toThrow("drama_video_source_too_short");expect(short.requests).toHaveLength(1);
});
it("rejects changed routes, missing driving offsets and stale snapshots before submitting",async()=>{
 const f=await dramaVideoFixture(),service=new DramaVideoService(f.ports as never);await expect(service.produce({...f.input(),route:"postprocess"},signal)).rejects.toThrow("drama_video_route_changed");expect(f.requests).toHaveLength(0);
 f.stale();await expect(service.produce(f.input(),signal)).rejects.toThrow("drama_current_changed");expect(f.requests).toHaveLength(0);
});
it("archives a late paid clip without selecting it after the work changes",async()=>{
 const f=await dramaVideoFixture(),generate=f.ports.generate;f.ports.generate=async input=>{const result=await generate(input);f.stale();return result;};
 await expect(new DramaVideoService(f.ports as never).produce(f.input(),signal)).rejects.toThrow("drama_current_changed");expect(f.requests).toHaveLength(1);expect(f.retained.size).toBe(1);
});
it("uses the shared talking-video call with the original workflow ID and no repeat submission after collection failure",async()=>{
 const {invokeTalkingVideo}=await import("../../../../packages/node-engine/src/internal/utility/media/talking-video.js"),{resourceRefSchema}=await import("@onepix/domain"),refs=new Map<string,string>();let submissions=0,collections=0;
 const resource=resourceRefSchema.parse({schema_version:1,task_id:`task_${"a".repeat(26)}`,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)}),request={task_id:resource.task_id,correlation_id:`correlation_${"a".repeat(26)}`,selection:{provider_id:"workflow",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"lip-runtime",workflow_id:"characterized-lip"},resources:[resource],artifacts:[],parameters:{}},descriptor={adapter:{id:"fixture",version:"1.0.0"},supports_cancel:false},services={assets:{submitWorkflow:async()=>{submissions++;return{schema_version:1,adapter:descriptor.adapter,external_task_ref:"original-provider-job",submitted_at:"2026-10-21T00:00:00Z"};},collectWorkflow:async(input:{external_task_ref:string})=>{collections++;expect(input.external_task_ref).toBe("original-provider-job");if(collections===1)throw Error("collection interrupted");return{artifact:{id:"original"}};}}},runtime={externalTaskRef:(key:string)=>refs.get(key),registerExternalTaskRef:async(key:string,value:string)=>{refs.set(key,value);}};
 await expect(invokeTalkingVideo({kind:"workflow",key:"short-drama.S2.lip",request,descriptor} as never,services as never,signal,runtime as never)).rejects.toThrow("collection interrupted");expect(await invokeTalkingVideo({kind:"workflow",key:"short-drama.S2.lip",request,descriptor} as never,services as never,signal,runtime as never)).toEqual({artifact:{id:"original"}});expect(submissions).toBe(1);expect(collections).toBe(2);
});
it("refuses a driving receipt whose speech offset differs from the final canonical clock",async()=>{
 const {dramaVideoPreparedInputsSchema}=await import("@onepix/application"),{json}=await import("../../../../packages/application/test/production-snapshot-fixture.js"),f=await dramaVideoFixture(),prepare=f.ports.prepareInputs;
 f.ports.prepareInputs=async(...args)=>{const value=dramaVideoPreparedInputsSchema.parse(await prepare(...args));value.driving!.value.offset_frames=0;value.driving!.receipt=json(value.driving!.value);return value;};
 await expect(new DramaVideoService(f.ports as never).produce(f.input(),signal)).rejects.toThrow("drama_video_driving_clock_mismatch");expect(f.requests).toHaveLength(0);
});

it("rejects a cached clip whose driving receipt moves canonical dialogue away from the frozen offset",async()=>{
 const {json}=await import("../../../../packages/application/test/production-snapshot-fixture.js"),f=await dramaVideoFixture(),service=new DramaVideoService(f.ports as never),first=await service.produce(f.input("S2"),signal),changed=structuredClone(first);changed.driving!.value.offset_frames=0;changed.driving!.receipt=json(changed.driving!.value);f.retained.set(first.id,changed);await expect(service.produce(f.input("S2"),signal)).rejects.toThrow("drama_video_cached_receipt_mismatch");expect(f.requests).toHaveLength(1);
});
