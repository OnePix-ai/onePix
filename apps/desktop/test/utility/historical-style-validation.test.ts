import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {expect,it,vi} from "vitest";
import {unwrapResource} from "@onepix/application";
import {StyleResourceOwner} from "@onepix/library-management";
import {FileSystemResourceAvailabilityStore} from "@onepix/persistence";
import {createDesktopCreationResourceSources} from "../../src/utility/resources/sources.js";

it("never borrows current-head or previous-policy validation for an unprepared exact historical Style",async({signal})=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-historical-validation-"));
 try{
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal,deferredKnowledgeSignal:signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
  const ref={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"1e51263cca16bc9bc818d5ce85d3b7c6c5aa831e4fdaa56519f9783cab605ac2"};
  const head=(await sources.inventory.headers()).find(value=>value.metadata.ref.id===ref.id)!.metadata.ref,store=new FileSystemResourceAvailabilityStore(root);
  const context={actor:"system" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_current_validation",timestamp:"2026-10-17T00:00:00Z"};
  for(const binding of [{ref:head,policy_key:sources.policies.style},{ref,policy_key:"d".repeat(64)}]){
    unwrapResource(await store.admit(binding,{...context,operation_id:binding.ref===head?"resource_operation_head_validation":"resource_operation_previous_policy"}));
    unwrapResource(await store.validation(binding,0,{validation:{state:"passed",issues:[]},projection_required:true}));
  }
  let projections=0;
  const owner=new StyleResourceOwner({...sources.ownerDependencies.style,files:sources.files,bytesDigest:sources.bytesDigest,validation:{validate:async()=>({state:"passed",issues:[]})},projections:{reconcile:async()=>{projections++;throw Error("Unprepared source reached projection");}}});
  expect(await owner.projectVersion(context,ref)).toMatchObject({status:"error",error:{code:"validation_failed"}});
  expect(unwrapResource(await sources.repositories.style.readVersion(context,ref))!.recorded_state.status.validation.state).toBe("unverified");
  const headVersion=unwrapResource(await sources.repositories.style.readVersion(context,head))!;
  const read=vi.spyOn(sources.repositories.style,"readVersion").mockResolvedValue({status:"ok",value:headVersion});
  expect(await owner.projectVersion(context,ref)).toMatchObject({status:"error",error:{code:"validation_failed"}});
  read.mockResolvedValue({status:"ok",value:{content:unwrapResource(await sources.repositories.style.readRevision(context,ref))!,recorded_state:headVersion.recorded_state}});
  expect(await owner.projectVersion(context,ref)).toMatchObject({status:"error",error:{code:"validation_failed"}});read.mockRestore();
  expect(projections).toBe(0);
 }finally{await rm(root,{recursive:true,force:true});}
},120_000);
