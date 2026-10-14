import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {canonicalCreationValue} from "@onepix/application";
import {pipelineNativeSourceFixture as fixture} from "./pipeline-native-source-fixture.js";
import {FilePipelineSourceStore} from "../src/pipeline-source-store.js";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

it("reserves one native source child and retains unknown until an immutable exact terminal arrives",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-native-source-"));try{
 const store=new FilePipelineSourceStore(root),{value,terminal}=fixture();
 const api=store as unknown as {reserveNative:(raw:unknown)=>Promise<{created:boolean;owner:unknown}>;native:(id:string)=>Promise<unknown>;publishNative:(raw:unknown)=>Promise<unknown>;nativeTerminal:(id:string)=>Promise<unknown>};
 expect(api.reserveNative).toBeTypeOf("function");
 const claims=await Promise.all([api.reserveNative(value),api.reserveNative(value)]);expect(claims.filter(row=>row.created)).toHaveLength(1);expect(claims.every(row=>canonicalCreationValue(row.owner)===canonicalCreationValue(value))).toBe(true);
 expect(await api.nativeTerminal(value.id)).toBeUndefined();expect(await api.native(value.id)).toEqual(value);expect((await api.reserveNative(value)).created).toBe(false);
 await expect(api.reserveNative({...value,correlation_id:`correlation_${"f".repeat(26)}`})).rejects.toThrow(/conflict/);
 await expect(api.publishNative({...terminal,owner_digest:"f".repeat(64)})).rejects.toThrow(/binding/);
 await expect(api.publishNative({...terminal,artifact:{...terminal.artifact,id:`art_${"e".repeat(26)}`}})).rejects.toThrow(/binding/);
 expect(await api.publishNative(terminal)).toEqual(terminal);expect(await api.publishNative(terminal)).toEqual(terminal);
 await expect(api.publishNative({...terminal,record:{...terminal.record,size:124}})).rejects.toThrow(/conflict/);
 }finally{await rm(root,{recursive:true,force:true});}
});
it("rejects foreign tasks, roles, changed job/checkpoint/plan bytes and arbitrary native operations before reservation",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-native-source-binding-"));try{
 const store=new FilePipelineSourceStore(root) as unknown as {reserveNative:(raw:unknown)=>Promise<unknown>}, {value}=fixture();expect(store.reserveNative).toBeTypeOf("function");
 for(const changed of [{...value,role:"narration_concat"},{...value,shot_id:"foreign"},{...value,frame_index:1},{...value,job_digest:"f".repeat(64)},{...value,checkpoint_digest:"f".repeat(64)},{...value,plan_digest:"f".repeat(64)},{...value,inputs:[{...value.inputs[0],artifact:{...value.inputs[0]!.artifact,task_id:"task_foreign"}}]},{...value,job:{...value.job,kind:"segment"}},{...value,checkpoint:{...value.checkpoint,completed_stage:"produce_assets"}}])await expect(store.reserveNative(changed)).rejects.toThrow();
 }finally{await rm(root,{recursive:true,force:true});}
});

it("keeps one standalone provider observation for the original shot despite changed correlation and never infers an unknown terminal",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-provider-source-"));try{
 const {value}=fixture(),{job:_job,job_digest:_jd,inputs:_inputs,role:_role,correlation_id:_corr,id:_id,...original}=value;
 const request={task_id:value.run.task_id,correlation_id:`correlation_${"c".repeat(26)}`,selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"video"},prompt:"Original scene"};
 const observed={...original,id:`observed_${digest([value.run,value.request_digest,value.shot_id,"animation",0])}`,role:"animation",part_index:0,provider_request:request,provider_request_digest:digest(request),provider_snapshot:{snapshot_id:"original",profiles:[]},provider_snapshot_digest:digest({snapshot_id:"original",profiles:[]}),selection:request.selection};
 const store=new FilePipelineSourceStore(root) as unknown as {reserveObservedProvider:(raw:unknown)=>Promise<{created:boolean}>;observedProviderTerminal:(id:string)=>Promise<unknown>;publishObservedProvider:(raw:unknown)=>Promise<unknown>};expect(store.reserveObservedProvider).toBeTypeOf("function");
 expect((await store.reserveObservedProvider(observed)).created).toBe(true);expect((await store.reserveObservedProvider(observed)).created).toBe(false);expect(await store.observedProviderTerminal(observed.id)).toBeUndefined();
 const changed={...request,correlation_id:`correlation_${"d".repeat(26)}`};await expect(store.reserveObservedProvider({...observed,provider_request:changed,provider_request_digest:digest(changed)})).rejects.toThrow(/conflict/);
 await expect(store.reserveObservedProvider({...observed,id:"new_random_effect"})).rejects.toThrow(/identity/);
 await expect(store.reserveObservedProvider({...observed,run:{...observed.run,origin:{kind:"creation",operation_id:"operation_original",task_session_id:"creation_original"}}})).rejects.toThrow();
 const artifact={schema_version:1,id:`art_${"f".repeat(26)}`,task_id:value.run.task_id,kind:"video",digest:"f".repeat(64)},terminal={schema_version:1,id:observed.id,owner_digest:digest(observed),artifact,record:{schema_version:1,task_id:artifact.task_id,kind:"video",path:`media/${artifact.id}.mp4`,sha256:artifact.digest,size:123,created_at:"2026-10-02T00:00:00Z"},probe:{format:{duration:1}},provider_output:{artifact},provider_output_digest:digest({artifact})};
 await expect(store.publishObservedProvider({...terminal,artifact:{...artifact,task_id:"task_foreign"}})).rejects.toThrow();
 expect(await store.publishObservedProvider(terminal)).toEqual(terminal);expect(await store.publishObservedProvider(terminal)).toEqual(terminal);
 await expect(store.publishObservedProvider({...terminal,provider_output:{artifact,changed:true},provider_output_digest:digest({artifact,changed:true})})).rejects.toThrow(/conflict/);
 }finally{await rm(root,{recursive:true,force:true});}
});
