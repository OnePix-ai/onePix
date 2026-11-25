import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {canonicalCreationValue,type ArtifactStore} from "@onepix/application";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {resourceRefSchema} from "@onepix/domain";
import {imageGenerationRequestSchema} from "@onepix/model-ports";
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

function rewriteImageEditRecord(f:Pick<ReturnType<typeof setup>,"bytes"|"rows">,path:string,edit:(value:Record<string,unknown>)=>void) {
 const value=JSON.parse(new TextDecoder().decode(f.bytes.get(path)));
 edit(value);
 const bytes=new TextEncoder().encode(canonicalCreationValue(value));
 f.bytes.set(path,bytes);
 Object.assign(f.rows.get(path),{size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});
}

async function imageEditFixture(mode?: "storyboard" | "unconditioned", format:"unmarked" | "lf-multipart" | "current"="unmarked") {
 const f=setup(), task_id=f.f.admission.task_id;
 const instruction="Match the retained portrait.\nKeep the facial proportions.\n";
 const request=imageGenerationRequestSchema.parse({
  task_id, correlation_id:f.f.request.correlation_id, width:1024, height:1024,
  selection:{...f.f.request.selection,provider_id:"openai-image",model_id:"image-model"}, prompt:mode==="storyboard"?instruction.repeat(75):instruction, parameters:{},
  inputs:mode==="unconditioned"?[]:[{kind:"reference_image",resource:resourceRefSchema.parse({schema_version:1,task_id,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)})}],
 });
 const capability="image", call={
  ...f.f.state.operations[0]!.provider_calls![0]!, capability, request_digest:digest(request),
  id:`provider_${digest({task_id,capability,correlation_id:request.correlation_id}).slice(0,48)}`,
 };
 const node={kind:mode==="storyboard"?"storyboard" as const:"asset-view" as const,node_id:"portrait_front",input_digest:digest(f.f.admission.document)};
 const retain=()=>f.owner.retain(f.f.admission,node,{capability,snapshot:f.f.snapshot,request},signal);
 await retain();
 const path=[...f.bytes.keys()][0]!;
 if(format!=="current")rewriteImageEditRecord(f,path,value=>{
  if(format==="unmarked")delete value.image_edit_prompt_format;
  else value.image_edit_prompt_format=format;
 });
 return {...f,request,call,retain,path};
}

it.each(["unknown", "failed"] as const)("recovers the one authenticated native asset-view image edit from its original %s call", async status => {
 const f=await imageEditFixture();
 const call={...f.call,status,...(status==="failed"?{result_ref:resourceRefSchema.parse({schema_version:1,task_id:f.f.admission.task_id,id:`res_${"b".repeat(26)}`,digest:"b".repeat(64)})}:{})};
 const before=[...f.bytes.entries()];
 await expect(f.owner.legacyImageEditRequest(f.f.admission,call,signal)).resolves.toEqual(f.request);
 await f.retain();
 expect([...f.bytes.entries()]).toEqual(before);
});

it.each(["unmarked","lf-multipart"] as const)("recovers the exact retained long storyboard edit (%s)",async format=>{
 const f=await imageEditFixture("storyboard",format),before=[...f.bytes.entries()];
 await expect(f.owner.legacyImageEditRequest(f.f.admission,f.call,signal,"storyboard")).resolves.toEqual(f.request);
 await f.retain();
 expect([...f.bytes.entries()]).toEqual(before);
});

it.each(["asset-view","storyboard"] as const)("marks fixed-runtime %s edits and refuses to classify them as legacy", async kind => {
 const f=await imageEditFixture(kind==="storyboard"?kind:undefined,"current");
 await expect(f.owner.legacyImageEditRequest(f.f.admission,f.call,signal,kind)).rejects.toThrow("production_recovery_original_image_edit");
 expect(JSON.parse(new TextDecoder().decode(f.bytes.get(f.path)))).toMatchObject({image_edit_prompt_format:"full-prompt-multipart"});
 const result_ref=resourceRefSchema.parse({schema_version:1,task_id:f.f.admission.task_id,id:`res_${"b".repeat(26)}`,digest:"b".repeat(64)});
 await expect(f.owner.imageRequestForRecovery(f.f.admission,f.call,signal,kind)).rejects.toThrow("production_recovery_original_image_edit");
 await expect(f.owner.imageRequestForRecovery(f.f.admission,{...f.call,status:"failed",result_ref},signal,kind)).resolves.toEqual(f.request);
});

it("does not treat already LF-capable asset-view edits as old LF refusals",async()=>{
 const f=await imageEditFixture(undefined,"lf-multipart");
 await expect(f.owner.legacyImageEditRequest(f.f.admission,f.call,signal)).rejects.toThrow("production_recovery_original_image_edit");
});

it.each(["status","result","revision","task","snapshot","digest","call-id","storyboard","unconditioned","operation","corrupt","ambiguous","admission"] as const)("rejects mismatched original image-edit evidence (%s)", async defect => {
 const f=await imageEditFixture(defect==="storyboard"||defect==="unconditioned"?defect:undefined),call={...f.call};
 if(defect==="status")call.status="failed";
 if(defect==="task")call.provider_task_id="task_foreign";
 if(defect==="result")call.result_ref=resourceRefSchema.parse({schema_version:1,task_id:f.f.admission.task_id,id:`res_${"b".repeat(26)}`,digest:"b".repeat(64)});
 if(defect==="revision")call.production_revision={attempt_id:"b".repeat(64),node_id:"other_attempt"};
 if(defect==="snapshot")call.provider_snapshot_digest="f".repeat(64);
 if(defect==="digest")call.request_digest="f".repeat(64);
 if(defect==="call-id")call.id="provider_other";
 if(defect==="admission")f.change();
 const path=[...f.bytes.keys()][0]!;
 if(defect==="ambiguous")f.rows.set("duplicated",f.rows.get(path));
 if(defect==="corrupt")f.bytes.set(path,new TextEncoder().encode("{}"));
 if(defect==="operation")rewriteImageEditRecord(f,path,value=>{value.operation_id="other_operation";});
 await expect(f.owner.legacyImageEditRequest(f.f.admission,call,signal)).rejects.toThrow(defect==="corrupt"?"production_request_digest":defect==="admission"?"production_request_original_changed":"production_recovery_original_image_edit");
});
