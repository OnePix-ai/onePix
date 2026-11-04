import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {canonicalCreationValue,type ArtifactStore} from "@onepix/application";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {fixture} from "./creation-provider-recovery-fixture.js";
import {NativeProductionRequestOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/request-owner.js";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
function setup(){
 const f=fixture();if("kind"in f.admission.request)throw Error("pipeline required");f.admission.request.pipeline_id="short-drama";f.admission.input_digest=digest(f.admission.request);f.admission.identity_digest=digest(creationAdmissionIdentity(f.admission));
 const rows=new Map<string,any>(),bytes=new Map<string,Uint8Array>();let current=f.admission;
 const artifacts={list:async()=>[...rows.values()],get:async(_task:string,path:string)=>bytes.get(path),put:async(input:any)=>{await input.admit?.();const row={schema_version:1,task_id:input.task_id,path:input.path,kind:input.kind,size:input.bytes.byteLength,sha256:createHash("sha256").update(input.bytes).digest("hex"),created_at:"2026-10-21T00:00:00Z"};rows.set(input.path,row);bytes.set(input.path,input.bytes);return row;}} as ArtifactStore;
 const owner=new NativeProductionRequestOwner({artifacts,originalAdmission:async()=>current});
 const call={capability:"video",snapshot:f.snapshot,request:f.request};
 return {f,owner,call,rows,bytes,change(){current={...current,input_digest:"f".repeat(64)};}};
}
const signal=new AbortController().signal;
it("requires an independently retained native request before accounting and verifies exact bytes on restart",async()=>{
 const f=setup();await expect(f.owner.verifyRequest(f.f.admission,f.f.state,f.call,signal)).rejects.toThrow("production_request_missing");
 await f.owner.retain(f.f.admission,{kind:"shot-video",node_id:f.f.state.document.work_kind==="video"?f.f.state.document.shots[0]!.id:"invalid",input_digest:digest(f.f.admission.document)},f.call,signal);
 await expect(f.owner.verifyRequest(f.f.admission,f.f.state,f.call,signal)).resolves.toBeUndefined();
 await expect(f.owner.verifyRequest(f.f.admission,f.f.state,{...f.call,request:{...f.f.request,prompt:"Different prompt"}},signal)).rejects.toThrow("production_request_mismatch");
 const path=[...f.bytes.keys()][0]!;f.bytes.set(path,new TextEncoder().encode("{}"));await expect(f.owner.verifyRequest(f.f.admission,f.f.state,f.call,signal)).rejects.toThrow("production_request_digest");
});
it("never replaces original node facts, permits no foreign task, and rechecks the original admission",async()=>{
 const f=setup(),node={kind:"shot-video" as const,node_id:"shot_1",input_digest:digest(f.f.admission.document)};
 await f.owner.retain(f.f.admission,node,f.call,signal);
 await expect(f.owner.retain(f.f.admission,{...node,input_digest:"a".repeat(64)},f.call,signal)).rejects.toThrow("production_request_conflict");
 await expect(f.owner.retain(f.f.admission,node,{...f.call,request:{...f.f.request,task_id:"task_foreign"}},signal)).rejects.toThrow("production_request_owner");
 f.change();await expect(f.owner.verifyRequest(f.f.admission,f.f.state,f.call,signal)).rejects.toThrow("production_request_original_changed");
});

it.each(["task_id","operation_id","input_digest","capability"] as const)("checks the retained original request envelope %s during read-only recovery",async field=>{
 const f=setup();await f.owner.retain(f.f.admission,{kind:"shot-video",node_id:"shot_1",input_digest:digest(f.f.admission.document)},f.call,signal);const path=[...f.bytes.keys()][0]!,value=JSON.parse(new TextDecoder().decode(f.bytes.get(path)));value[field]=field==="input_digest"?"f".repeat(64):field==="task_id"?"task_foreign":field==="capability"?"image":"foreign_operation";const bytes=new TextEncoder().encode(canonicalCreationValue(value));f.bytes.set(path,bytes);Object.assign(f.rows.get(path),{size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});await expect(f.owner.originalRequest(f.f.admission,f.call,signal)).rejects.toThrow("production_request_missing");
});
it("recovers only the one original pending native video request and rejects active replacement or ambiguity",async()=>{
 const f=setup();await f.owner.retain(f.f.admission,{kind:"shot-video",node_id:"video_S2",input_digest:digest(f.f.admission.document)},f.call,signal);
 expect(await f.owner.request(f.f.admission,f.f.state,"recovery",undefined,signal)).toEqual(f.f.request);
 expect(await f.owner.request(f.f.admission,f.f.state,"live",f.f.request,signal)).toEqual(f.f.request);
 await expect(f.owner.request(f.f.admission,f.f.state,"live",{...f.f.request,prompt:"caller replacement"},signal)).rejects.toThrow("production_recovery_original_request");
 const operation=f.f.state.operations[0]!;operation.provider_calls!.push({...operation.provider_calls![0]!,id:"provider_second",request_digest:"f".repeat(64)});await expect(f.owner.request(f.f.admission,f.f.state,"recovery",undefined,signal)).rejects.toThrow("production_recovery_original_request");
});

it("recovers original unknown backup while preserving the settled failed primary",async()=>{const f=setup();await f.owner.retain(f.f.admission,{kind:"shot-video",node_id:"vf_S2",input_digest:digest(f.f.admission.document)},f.call,signal);const calls=f.f.state.operations[0]!.provider_calls!;calls.push({...calls[0]!,id:"provider_failed_primary",status:"failed",request_digest:"e".repeat(64)});expect(await f.owner.request(f.f.admission,f.f.state,"recovery",undefined,signal)).toEqual(f.f.request);expect(calls).toHaveLength(2);expect(calls[1]!.status).toBe("failed");});
