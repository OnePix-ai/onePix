import { createHash } from "node:crypto";
import { mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { canonicalCreationValue, type ResourceMutationContext, type ResourceResult, type ResourceRevisionPublicationPort } from "@onepix/application";
import type { ResourceScope, ResourceRevisionRef } from "@onepix/domain";
import { FileResourceOwnerRepository, FileResourceIntentAdmissionStore } from "@onepix/persistence";
import { MemoryResourceOwner, memoryResourceBodySchema, type MemoryResourceBody } from "../src/memory-owner.js";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, {recursive:true,force:true}); });
const scope = {kind:"global"} as const;
const fields = {name:"Direct preference",summary:"Use concise subtitles",applicability:{stages:[],tags:[],languages:["zh"],condition:"Subtitles"}};
function body(): MemoryResourceBody { return {schema_version:1,preference_key:"subtitles.concise",content:"以后使用简洁字幕。",basis:"explicit",evidence:[{kind:"user_edit"}],merged_sources:[]}; }
function value<T>(result: ResourceResult<T>): T {expect(result.status,JSON.stringify(result)).toBe("ok");if(result.status!=="ok")throw Error(JSON.stringify(result.error));return result.value;}
async function fixture() {
 const root=await mkdtemp(join(tmpdir(),"onepix-memory-user-edit-"));roots.push(root);let sequence=0;
 const context=(actor:ResourceMutationContext["actor"]="agent",task_scope:ResourceScope=scope):ResourceMutationContext=>({actor,task_scope,allow_global:true,operation_id:`resource_operation_memory_${++sequence}`,timestamp:"2026-09-09T04:00:00Z"});
 const mutationContext=(actor:ResourceMutationContext["actor"]="agent",task_scope:ResourceScope=scope):ResourceMutationContext=>({...context(actor,task_scope),allow_global_write:true});
 const identity=(id:string,scope:ResourceScope= {kind:"global"})=>({id,kind:"memory" as const,scope});
 const isSystemId=()=>false;
 const repository=()=>new FileResourceOwnerRepository({root,kind:"memory",body:memoryResourceBodySchema,isSystemId});
 const state:{publication?:ResourceRevisionPublicationPort;withoutPort:boolean;messages:number}={withoutPort:false,messages:0};
 const owner=()=>new MemoryResourceOwner({repository:repository(),admissions:new FileResourceIntentAdmissionStore({root,kind:"memory",body:memoryResourceBodySchema,isSystemId}),isSystemId,digests:{digest:async value=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex")},...(!state.withoutPort?{publications:state.publication??repository()}:{}),evidence:{resolve:async()=>{state.messages++;return undefined;}}});
 const current=async(id:string,taskScope:ResourceScope=scope)=>value(await owner().get(context("agent",taskScope),identity(id,taskScope)));
 const save=async(id:string,actor:ResourceMutationContext["actor"],input=body(),taskScope:ResourceScope=scope)=>{
  const old=await current(id,taskScope),ctx=mutationContext(actor,taskScope);
  return value(await owner().mutate(ctx,{schema_version:1,action:old?"update":"create",identity:identity(id,taskScope),fields,body:input,...(old?{expected_revision:old.state.ref.revision}:{}),reason:"Save literal preference"}));
 };
 const validate=async(id:string,actor:ResourceMutationContext["actor"]="agent",taskScope:ResourceScope=scope)=>{
  const old=(await current(id,taskScope))!;return value(await owner().mutate(mutationContext(actor,taskScope),{schema_version:1,action:"validate",identity:identity(id,taskScope),expected_revision:old.state.ref.revision,expected_state_revision:old.state.state_revision,reason:"Verify original committed author"}));
 };
 return {root,state,context,mutationContext,identity,repository,owner,current,save,validate};
}
it("confirms a direct original user save without any conversation and without validator-user authority",async()=>{
 const f=await fixture();await f.save("preference","user");
 const ref=(await f.current("preference"))!.state.ref;
 expect((await f.validate("preference","agent")).completion_receipt?.result).toMatchObject({validation:"passed",enabled:true});
 expect((await f.current("preference"))!.state.status.effective_ref).toEqual(ref);expect(f.state.messages).toBe(0);
 expect(value(await f.repository().readPublication(f.context(),ref))?.actor).toBe("user");
});
it("does not reuse user origin or a later user validator for an agent edit, and retains last-good",async()=>{
 const f=await fixture();await f.save("preference","user");await f.validate("preference");const original=(await f.current("preference"))!.state.ref;
 await f.save("preference","agent",{...body(),content:"Use elaborate subtitles."});expect((await f.current("preference"))!.content.metadata.origin).toBe("user");
 expect((await f.validate("preference","user")).completion_receipt?.result).toMatchObject({validation:"failed",enabled:true});expect((await f.current("preference"))!.state.status.effective_ref).toEqual(original);
 await f.save("preference","user",{...body(),content:"Use elaborate subtitles."});expect((await f.validate("preference","agent")).completion_receipt?.result).toMatchObject({validation:"passed",enabled:true});
 expect((await f.current("preference"))!.state.status.effective_ref?.revision).toBe(2);
});
it("cannot confirm an original agent revision by later user lifecycle validation",async()=>{
 const f=await fixture();await f.save("candidate","agent");expect((await f.validate("candidate","user")).completion_receipt?.result).toMatchObject({validation:"failed",enabled:false});
});
it("pins faithful clone chains to the original directly saved user revision",async()=>{
 const f=await fixture();await f.save("original","user");const ref=(await f.current("original"))!.state.ref;
 for(const [id,source] of [["clone",ref],["clone-again",undefined]] as const){
  const sourceRef=source??(await f.current("clone"))!.state.ref;
  value(await f.owner().mutate(f.mutationContext(),{schema_version:1,action:"clone",identity:f.identity(id),source:sourceRef,reason:"Faithful copied preference"}));
  const current=(await f.current(id))!;expect(current.content.body.evidence).toEqual([{kind:"user_edit",source_ref:ref}]);expect(current.content.metadata.dependencies).toEqual([ref]);
  expect((await f.validate(id)).completion_receipt?.result).toMatchObject({validation:"passed",enabled:true});
 }
 expect(value(await f.owner().readRevision(f.context(),ref))!.body.evidence).toEqual([{kind:"user_edit"}]);expect(f.state.messages).toBe(0);
});
it("preserves exact user edit references in same-identity historical restoration",async()=>{
 const f=await fixture();await f.save("original","user");await f.validate("original");const ref=(await f.current("original"))!.state.ref;
 await f.save("original","agent",{...body(),content:"An unsupported edit"});const current=(await f.current("original"))!;
 value(await f.owner().mutate(f.mutationContext(),{schema_version:1,action:"restore_content_version",identity:f.identity("original"),source:ref,expected_revision:current.state.ref.revision,expected_state_revision:current.state.state_revision,reason:"Restore original literal preference"}));
 const restored=(await f.current("original"))!;expect(restored.content.body.evidence).toEqual([{kind:"user_edit",source_ref:ref}]);expect(restored.content.metadata.dependencies).toEqual([ref]);
 expect((await f.validate("original")).completion_receipt?.result).toMatchObject({validation:"passed",enabled:true});expect((await f.current("original"))!.state.status.effective_ref?.revision).toBe(2);
 expect(value(await f.repository().readPublication(f.context(),restored.state.ref))?.actor).toBe("agent");
});
it("pins merge evidence before deduplication and rejects changed merged literal content",async()=>{
 const f=await fixture();await f.save("first","user");await f.save("second","user");const first=(await f.current("first"))!.state.ref,second=(await f.current("second"))!.state.ref;
 await f.save("merged","agent",{...body(),evidence:[{kind:"user_edit",source_ref:first}],merged_sources:[first,second]});
 const merged=(await f.current("merged"))!;expect(merged.content.body.evidence).toEqual([{kind:"user_edit",source_ref:first},{kind:"user_edit",source_ref:second}]);expect(merged.content.metadata.dependencies).toEqual([first,second]);expect((await f.validate("merged")).completion_receipt?.result).toMatchObject({validation:"passed"});
 await f.save("merged","agent",{...merged.content.body,content:"Changed literal preference"});expect((await f.validate("merged")).completion_receipt?.result).toMatchObject({validation:"failed",enabled:true});
});
it.each(["content","key","inferred","no-marker"])("rejects an explicit source with mismatched %s",async fault=>{
 const f=await fixture();let source=body();
 if(fault==="inferred")source={...source,basis:"inferred"};
 if(fault==="no-marker")source={...source,evidence:[{kind:"inference",rationale:"Only a candidate"}]};
 await f.save("source","user",source);const ref=(await f.current("source"))!.state.ref;
 await f.save("copy","agent",{...body(),...(fault==="content"?{content:"Another preference"}:{}),...(fault==="key"?{preference_key:"another.key"}:{}),evidence:[{kind:"user_edit",source_ref:ref}]});
 expect((await f.validate("copy")).completion_receipt?.result).toMatchObject({validation:"failed",enabled:false});
});
it("keeps inference-only content and publication-unavailable user edits pending",async()=>{
 const f=await fixture();await f.save("inferred","user",{...body(),basis:"inferred"});expect((await f.validate("inferred")).completion_receipt?.result).toMatchObject({validation:"pending",enabled:false});
 f.state.withoutPort=true;await f.save("direct","user");expect((await f.validate("direct")).completion_receipt?.result).toMatchObject({validation:"pending",enabled:false});
});
it("does not skip an invalid mixed citation after a valid direct edit",async()=>{
 const f=await fixture();await f.save("valid","user");await f.save("invalid","agent");const valid=(await f.current("valid"))!.state.ref,invalid=(await f.current("invalid"))!.state.ref;
 await f.save("mixed","agent",{...body(),evidence:[{kind:"user_edit",source_ref:valid},{kind:"user_edit",source_ref:invalid}]});expect((await f.validate("mixed")).completion_receipt?.result).toMatchObject({validation:"failed"});
 await f.save("mixed-message","user",{...body(),evidence:[{kind:"user_edit"},{kind:"user_message",task_session_id:`task_session_${"a".repeat(26)}`,event_id:`task_session_event_${"a".repeat(26)}`,digest:"a".repeat(64),excerpt:"Missing original message"}]});expect((await f.validate("mixed-message")).completion_receipt?.result).toMatchObject({validation:"failed"});
});
it("rejects private source copies into global or another project before publication",async()=>{
 const f=await fixture(),project={kind:"project",project_id:`project_${"a".repeat(26)}`} as const;await f.save("private","user",body(),project);const ref=(await f.current("private",project))!.state.ref;
 for(const target of [scope,{kind:"project",project_id:`project_${"b".repeat(26)}`} as const]){
  const result=await f.owner().mutate(f.context("agent",project),{schema_version:1,action:"create",identity:f.identity("copy",target),fields,body:{...body(),evidence:[{kind:"user_edit",source_ref:ref}]},reason:"Must not publish private evidence"});expect(result).toMatchObject({status:"error",error:{code:"scope_denied"}});
 }
});
it.each(["missing","wrong-ref","malformed"])("rejects %s original publication instead of trusting validation actor",async fault=>{
 const f=await fixture();await f.save("direct","user");
 f.state.publication={readPublication:async(ctx,ref)=>{
  const result=await f.repository().readPublication(ctx,ref);if(result.status!=="ok"||!result.value)return result;
  if(fault==="missing")return {status:"ok",value:undefined};
  return {status:"ok",value:fault==="wrong-ref"?{...result.value,ref:{...result.value.ref,digest:"b".repeat(64)}}:{...result.value,committed_at:"invalid"}};
 }};
 expect((await f.validate("direct","user")).completion_receipt?.result).toMatchObject({validation:"failed",enabled:false});
});
it("rejects an uncommitted exact source and corrupted original source bytes",async()=>{
 const f=await fixture();const absent:ResourceRevisionRef={kind:"memory",id:"absent",scope,revision:0,digest:"a".repeat(64)};
 expect(await f.owner().mutate(f.mutationContext(),{schema_version:1,action:"create",identity:f.identity("missing-copy"),fields,body:{...body(),evidence:[{kind:"user_edit",source_ref:absent}]},reason:"No original source exists"})).toMatchObject({status:"error",error:{code:"validation_failed"}});
 await f.save("source","user");const ref=(await f.current("source"))!.state.ref;await f.save("copy","agent",{...body(),evidence:[{kind:"user_edit",source_ref:ref}]});
 const files=await readdir(f.root,{recursive:true});let path:string|undefined;
 for(const name of files.filter(name=>name.endsWith(".json"))){const json=JSON.parse(await readFile(join(f.root,name),"utf8"));if(json.metadata?.ref?.digest===ref.digest&&json.body){path=join(f.root,name);json.body.content="Corrupted source bytes";await writeFile(path,JSON.stringify(json));break;}}
 expect(path).toBeDefined();expect((await f.validate("copy")).completion_receipt?.result).toMatchObject({validation:"failed",enabled:false});
});
