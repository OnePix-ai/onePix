import {expect,it} from "vitest";
import {mkdtemp,realpath,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FsArtifactStore} from "@onepix/persistence";
import {NativeDramaVideoStore,DramaVideoOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/video-owner.js";
import {dramaVideoFixture} from "../../../../packages/application/test/drama-video-fixture.js";
import {digest} from "../../../../packages/application/test/production-snapshot-fixture.js";
const signal=new AbortController().signal;
it("retains original prepared inputs, requests and results across native artifact-store restart",async()=>{
 const f=await dramaVideoFixture(),root=await realpath(await mkdtemp(join(tmpdir(),"onepix-drama-video-"))),artifacts=new FsArtifactStore(root,{now:()=>new Date("2026-10-21T00:00:00Z")}),key=`drama_${digest(f.input())}`,options={task_id:f.input().task_id,artifacts,admitRetention:async()=>{}};
 try{const store=new NativeDramaVideoStore(options),value={schema_version:1,kind:"control-request",original_snapshot:f.reference};await store.retain(key,"request",value);expect(await new NativeDramaVideoStore(options).read(key,"request",signal)).toEqual(value);await writeFile(join(root,f.input().task_id,"production/drama-video",key,"request.json"),"{}");await expect(new NativeDramaVideoStore(options).read(key,"request",signal)).rejects.toThrow();}finally{await rm(root,{recursive:true,force:true});}
});
it("requires the original admitted drama operation and preserves the same frozen request through its original invocation port",async()=>{
 const f=await dramaVideoFixture(),admission={schema_version:2,operation_id:"original_op",task_id:f.input().task_id,document:{id:f.snapshot.work.id,work_kind:"video"},request:{pipeline_id:"short-drama"}},saved=new Map<string,unknown>();let original=true;
 const owner=new DramaVideoOwner({readAdmission:async()=>original?admission as never:undefined,load:async()=>f.ports.load(),isCurrent:async()=>true,prepareInputs:f.ports.prepareInputs,store:{read:async(key:string,part:string)=>saved.get(`${key}:${part}`),retain:async(key:string,part:string,value:unknown)=>{saved.set(`${key}:${part}`,value);}},generate:f.ports.generate,materializeVideo:f.ports.materializeVideo,probe:f.ports.probe});
 const result=await owner.produce(f.input(),signal);expect(result.shot_id).toBe("S2");expect(f.requests).toHaveLength(1);expect([...saved.keys()].some(key=>key.endsWith(":request"))).toBe(true);
 expect(await owner.produce(f.input(),signal)).toEqual(result);expect(f.requests).toHaveLength(1);original=false;await expect(owner.produce(f.input(),signal)).rejects.toThrow("drama_video_original_owner");expect(f.requests).toHaveLength(1);
});
it("prepares an unknown drama call only under the exact original frozen request, allowing earlier succeeded shots",async()=>{
 const {fixture}=await import("./creation-provider-recovery-fixture.js"),{createCreationProviderRecovery}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-provider-recovery.js"),{creationAdmissionIdentity,creationAdmissionAuthorization}=await import("@onepix/agent-contracts");
 const f=fixture();if("kind"in f.admission.request)throw Error("pipeline required");f.admission.request.pipeline_id="short-drama";f.admission.input_digest=digest(f.admission.request);f.admission.identity_digest=digest(creationAdmissionIdentity(f.admission));f.run.pipeline_id="short-drama";f.state.production_phase!.production!.effective.pipeline_id="short-drama";f.operation.input_digest=f.admission.input_digest;f.operation.authorization=creationAdmissionAuthorization(f.admission);f.state.operations[0]!.input_digest=f.admission.input_digest;f.state.operations[0]!.authorization=f.operation.authorization;
 f.state.operations[0]!.provider_calls!.push({...f.state.operations[0]!.provider_calls![0]!,id:"earlier_video",status:"succeeded",request_digest:"c".repeat(64)});let current=true,verified=0;
 const recovery=createCreationProviderRecovery({entry:()=>f.entry,providers:{prepareAcceptedVideoRecovery:f.prepare},drama:{request:async(_admission,_state,_mode,request)=>{verified++;if(!current||request&&digest(request)!==digest(f.request))throw Error("drama_original_request_rejected");return f.request;}}});
 const original={snapshot:f.snapshot,request:f.request,task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id};const prepared=await recovery.prepareCall(original,signal);expect(verified).toBeGreaterThan(0);expect(f.prepare).toHaveBeenCalledTimes(1);expect(f.execute).not.toHaveBeenCalled();prepared.close();
 current=false;await expect(recovery.prepareCall(original,signal)).rejects.toThrow("drama_original_request_rejected");expect(f.prepare).toHaveBeenCalledTimes(1);
});
it("requires trusted frozen production-request authority before accounting can dispatch a drama model call",async()=>{
 const {fixture}=await import("./creation-provider-recovery-fixture.js"),{createCreationProviderAccounting}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-provider-accounting.js"),{creationAdmissionIdentity}=await import("@onepix/agent-contracts"),f=fixture();if("kind"in f.admission.request)throw Error("pipeline required");f.admission.request.pipeline_id="short-drama";f.admission.input_digest=digest(f.admission.request);f.admission.identity_digest=digest(creationAdmissionIdentity(f.admission));f.run.pipeline_id="short-drama";f.operation.input_digest=f.admission.input_digest;const {creationAdmissionAuthorization}=await import("@onepix/agent-contracts");f.operation.authorization=creationAdmissionAuthorization(f.admission);let checked=0,dispatches=0;
 const request={capability:"video",request:f.request,snapshot:f.snapshot},dispatch=async()=>{dispatches++;return{};},accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:{} as never,production:{verifyRequest:async()=>{checked++;throw Error("frozen_production_request_mismatch");}}});
 await expect(accounting.run(request,signal,dispatch)).rejects.toThrow("frozen_production_request_mismatch");expect(checked).toBe(1);expect(dispatches).toBe(0);
 await expect(createCreationProviderAccounting({entry:()=>f.entry,resources:{} as never}).run(request,signal,dispatch)).rejects.toThrow("creation_production_request_authority_missing");expect(dispatches).toBe(0);
});
