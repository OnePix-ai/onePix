import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect,it } from "vitest";
import { snapshotResourceAccessContext } from "@onepix/application";
import { FileResourceAttachmentStore } from "../src/resource-attachment-store.js";
it("preserves explicit write authority and denies global agent attachment publication with read-only global access",async()=>{
 const root=await mkdtemp(join(tmpdir(),"resource-write-"));
 try {
 const store=new FileResourceAttachmentStore({root,isSystemId:()=>false});
 const scope={kind:"global" as const};
 const reader={actor:"agent" as const,task_scope:scope,allow_global:true};
 const writer={...reader,allow_global_write:true};
 expect(snapshotResourceAccessContext(writer)).toEqual(writer);
 const owner={id:"knowledge.test",kind:"knowledge" as const,scope};
 const source={media_type:"text/plain",bytes:new TextEncoder().encode("owned source")};
 expect(await store.put(reader,owner,source)).toMatchObject({status:"error",error:{code:"scope_denied"}});
 const saved=await store.put(writer,owner,source);
 expect(saved.status).toBe("ok");
 if(saved.status==="ok")expect(await store.readRange(reader,saved.value,{offset:0,limit:64})).toMatchObject({status:"ok",value:{total_bytes:12}});
 } finally {await rm(root,{recursive:true,force:true});}
});
it("enforces global-write independently at owner, admission and direct commit seams",async()=>{
 const {MemoryResourceOwner,memoryResourceBodySchema}=await import("@onepix/library-management");
 const {FileResourceOwnerRepository,resourceOwnerCommandDigest}=await import("../src/resource-owner-store.js");
 const {FileResourceIntentAdmissionStore}=await import("../src/resource-admission-store.js");
 const {unwrapResource,canonicalCreationValue}=await import("@onepix/application");
 const {createHash}=await import("node:crypto");
 const root=await mkdtemp(join(tmpdir(),"resource-write-seams-"));
 try {
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_seed",timestamp:"2026-10-23T00:00:00Z"};
  const repository=new FileResourceOwnerRepository({root,kind:"memory",body:memoryResourceBodySchema,isSystemId:()=>false}),admissions=new FileResourceIntentAdmissionStore({root,kind:"memory",body:memoryResourceBodySchema,isSystemId:()=>false});
  const owner=new MemoryResourceOwner({repository,admissions,isSystemId:()=>false,digests:{digest:async value=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex")},evidence:{resolve:async()=>undefined}});
  const input={schema_version:1,action:"create",identity:{kind:"memory",id:"private",scope:context.task_scope},fields:{name:"Memory",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,preference_key:"preference",content:"Candidate",basis:"inferred",evidence:[{kind:"inference",rationale:"candidate"}],merged_sources:[]},reason:"Save candidate"};
  unwrapResource(await owner.mutate(context,input));
  const original=unwrapResource(await admissions.readOriginal(context,context.operation_id))!;
  const reader={...context,actor:"agent" as const,operation_id:"resource_operation_denied"};
  expect(await owner.mutate(reader,input)).toMatchObject({status:"error",error:{code:"scope_denied"}});
  expect(await admissions.admit(reader,{intent_digest:original.intent_digest,reason:original.reason,command:original.command})).toMatchObject({status:"error",error:{code:"scope_denied"}});
  expect(await repository.commit({...reader,command_digest:resourceOwnerCommandDigest(original.command,reader)},original.command)).toMatchObject({status:"error",error:{code:"scope_denied"}});
  expect(await repository.readRevision(reader,original.command.primary!.state.ref)).toMatchObject({status:"ok"});
 }finally{await rm(root,{recursive:true,force:true});}
});
