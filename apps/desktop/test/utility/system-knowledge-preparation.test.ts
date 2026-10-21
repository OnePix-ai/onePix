import {freshOutputRoot} from "../../../../tests/support/invocation-output.js";
import {mkdtemp,rm,cp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {expect,it,vi} from "vitest";
import {unwrapResource} from "@onepix/application";
import {createDesktopCreationResourceSources} from "../../src/utility/resources/sources.js";
import * as preparations from "../../src/utility/resources/system-knowledge-preparation.js";
it("prepares the exact protected collection before document attachments and real searchable index, preserving sources and read purity",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-packaged-knowledge-"));let passed=false;let prepare:preparations.DesktopSystemKnowledgePreparation|undefined;
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(Error("knowledge_original_test_deadline")),55000);
 try{
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{style:"a".repeat(64),skill:"b".repeat(64),knowledge:"c".repeat(64)}});
  const access={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true as const};
  const doc=(await sources.inventory.headers()).find(item=>item.metadata.ref.kind==="knowledge"&&item.state.status.projection.state==="pending")!.metadata.ref;
  const original=await sources.inventory.read(doc);expect(original).toBeDefined();
  const validation=vi.spyOn(sources.knowledge,"validateVersion"),projection=vi.spyOn(sources.knowledge,"projectVersion");
  unwrapResource(await sources.catalog.list(access,{scope:access.task_scope,kinds:["knowledge"],query:"",lifecycle:"live",defaults_only:false,limit:64}));
  expect(validation).not.toHaveBeenCalled();expect(projection).not.toHaveBeenCalled();
  prepare=new preparations.DesktopSystemKnowledgePreparation({root,sources,clock:{now:()=>new Date("2026-09-30T00:00:00Z")}});
  const trigger={kind:"settings" as const,request_id:"task_resource_request_knowledge",context:{...access,operation_id:"resource_operation_knowledge_settings",timestamp:"2026-09-30T00:00:00Z"},action:{kind:"prepare_system" as const,ref:doc}};
  await prepare.prepareSettings(trigger,controller.signal,async()=>{});
  expect(validation.mock.calls.map(call=>call[1].id)).toEqual([(original!.content.body as any).collection.id,doc.id]);
  expect(projection.mock.calls.map(call=>call[1])).toEqual([doc]);
  expect((await sources.inventory.read(doc))?.content).toEqual(original!.content);
  expect((await sources.inventory.read(doc))?.state.status.projection.state).toBe("ready");
  const indexed=unwrapResource(await sources.knowledge.search(access,doc,{query:"brief",limit:16}));expect(indexed.indexed).toBe(true);
  expect(indexed.items.length).toBeGreaterThan(0);expect(indexed.items[0]!.citation.origin).toMatchObject({kind:"file"});
  const count=projection.mock.calls.length;
  await prepare.prepareSettings(trigger,controller.signal,async()=>{});expect(projection).toHaveBeenCalledTimes(count);
  await expect(prepare.prepareSettings({...trigger,context:{...trigger.context,actor:"agent"}} as never,controller.signal,async()=>{})).rejects.toThrow();
  await prepare.close();passed=true;
 }finally{clearTimeout(deadline);controller.abort(Error("knowledge_test_drain"));await prepare?.close();if(!passed)await cp(root,join(freshOutputRoot("system-knowledge-preparation-failed"),root.split('/').pop()!),{recursive:true});await rm(root,{recursive:true,force:true});}
},60000);
it("routes protected preparation through the real authenticated settings envelope and preserves original source/default separation",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-packaged-settings-"));let passed=false;let prepare:preparations.DesktopSystemKnowledgePreparation|undefined;
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(Error("knowledge_original_test_deadline")),55000);
 try{
  const {DesktopTaskResourceService}=await import("../../src/utility/resources/task-selection-service.js");
  const {FileSystemStylePreparationStore}=await import("@onepix/persistence");
  const {compositionDigest}=await import("../../src/utility/media/creation-composition-authority.js");
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{style:"a".repeat(64),skill:"b".repeat(64),knowledge:"c".repeat(64)}});
  const ref=(await sources.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
  prepare=new preparations.DesktopSystemKnowledgePreparation({root,sources,clock:{now:()=>new Date("2026-09-30T00:00:00Z")}});
  const events:any[]=[];
  const service=new DesktopTaskResourceService({sources:async()=>sources,resolve:async()=>({kind:"global"}),emit:(event:import("@onepix/contracts").UtilityEvent)=>events.push(event),settingsEvidence:{resolve:async()=>undefined},prepareSystem:async(trigger:any,signal:any,check:any)=>prepare!.prepareSettings(trigger,signal,check)} as any);
  const envelope={schema_version:1 as const,type:"task-resources.request" as const,request_id:`task_resource_request_${"a".repeat(26)}`,operation_id:"resource_operation_original_knowledge_request",timestamp:"2026-09-30T00:00:00Z",scope:{kind:"global" as const},input:{kind:"settings" as const,target:{kind:"workspace" as const},action:{kind:"prepare_system" as const,ref}}};
  await service.handle(envelope as import("@onepix/contracts").UtilityCommand);
  expect(events.at(-1)).toMatchObject({type:"task-resources.result",result:{kind:"settings",value:{kind:"system_preparation",ref,state:"ready"}}});
  const control=await new FileSystemStylePreparationStore(root).get(`resource_operation_${compositionDigest({ref,policy_key:sources.policies.knowledge})}`);
  expect(control?.first_trigger).toEqual({kind:"settings",request_id:envelope.request_id,context:{actor:"user",task_scope:envelope.scope,allow_global:true,operation_id:envelope.operation_id,timestamp:envelope.timestamp},action:envelope.input.action});
  expect(unwrapResource(await sources.catalog.getDefault({actor:"user",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",scope:{kind:"global"},purpose:"creation"}))).toBeUndefined();
  service.dispose();await prepare.close();passed=true;
 }finally{clearTimeout(deadline);controller.abort(Error("knowledge_test_drain"));await prepare?.close();if(!passed)await cp(root,join(freshOutputRoot("system-knowledge-preparation-failed"),root.split('/').pop()!),{recursive:true});await rm(root,{recursive:true,force:true});}
},60000);

for(const phase of ["validation","manifest"] as const)for(const boundary of ["shutdown","expiry"] as const)it(`fences original Knowledge after held ${phase} across ${boundary}`,async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-knowledge-lifetime-"));let passed=false,owner:preparations.DesktopSystemKnowledgePreparation|undefined,release:()=>void=()=>{},work:Promise<void>|undefined,closing:Promise<void>|undefined;
 const consumer=new AbortController(),deadline=setTimeout(()=>{consumer.abort(Error("knowledge_test_deadline"));release();},55000);let now=Date.parse("2026-09-30T00:00:00Z");
 try{
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{style:"a".repeat(64),skill:"b".repeat(64),knowledge:"c".repeat(64)}});
  const ref=(await sources.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
  const {KnowledgeResourceOwner}=await import("@onepix/library-management"),{FileKnowledgeProjectionStore}=await import("@onepix/persistence");let started!:()=>void;const began=new Promise<void>(resolve=>started=resolve),gate=new Promise<void>(resolve=>release=resolve);
  const index=new FileKnowledgeProjectionStore({root:join(root,`knowledge-index-${sources.policies.knowledge}`),files:sources.inventory.files,hooks:{beforeManifest:async()=>{if(phase==="manifest"){started();await gate;}}}});
  const knowledge=new KnowledgeResourceOwner({...sources.ownerDependencies.knowledge,files:sources.inventory.files,projections:index});
  const original=knowledge.validateVersion.bind(knowledge);
  vi.spyOn(knowledge,"validateVersion").mockImplementation(async(...args)=>{if(phase==="validation"&&args[1].id===ref.id){started();await gate;}return original(...args);});const projected=vi.spyOn(knowledge,"projectVersion");
  owner=new preparations.DesktopSystemKnowledgePreparation({root,sources:{...sources,knowledge},clock:{now:()=>new Date(now)}});
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true as const,operation_id:"resource_operation_held_knowledge",timestamp:new Date(now).toISOString()};
  const trigger={kind:"settings" as const,request_id:"task_resource_request_held",context,action:{kind:"prepare_system" as const,ref}};
  work=owner.prepareSettings(trigger,consumer.signal,async()=>{});void work.catch(()=>undefined);
  await Promise.race([began,work.then(()=>{throw Error("original_finished_before_validation_gate");}),new Promise<never>((_,reject)=>consumer.signal.addEventListener("abort",()=>reject(consumer.signal.reason),{once:true}))]);
  if(boundary==="shutdown")closing=owner.close();else now+=240001;
  release();await Promise.allSettled([work,closing]);
  expect(projected).toHaveBeenCalledTimes(phase==="validation"?0:1);
  expect((await sources.inventory.read(ref))?.state.status.projection.state).not.toBe("ready");
  const {FileSystemStylePreparationStore,FileSystemResourceAvailabilityStore}=await import("@onepix/persistence"),{compositionDigest}=await import("../../src/utility/media/creation-composition-authority.js");
  const binding={ref,policy_key:sources.policies.knowledge},id=`resource_operation_${compositionDigest(binding)}`;
  expect(await new FileSystemStylePreparationStore(root).getFence(id)).toMatchObject({reason:boundary==="shutdown"?"shutdown":"expired"});
  const receipt=unwrapResource(await new FileSystemResourceAvailabilityStore(root).get(binding));
  if(phase==="validation")expect(receipt?.validation).toBeUndefined();else{
   expect(receipt?.validation?.validation.state).toBe("passed");expect(receipt?.projection).toBeUndefined();
   const source=(await sources.inventory.read(ref))!.content as import("@onepix/library-management").KnowledgeDocumentRevision;
   expect(await index.search(context,source,{query:"brief",limit:1})).toMatchObject({status:"error",error:{code:"recovery_required"}});
   const {readdir}=await import("node:fs/promises");expect((await readdir(join(root,`knowledge-index-${sources.policies.knowledge}`,"resource-knowledge-index-v1"))).filter(name=>name.endsWith(".json")).length).toBeGreaterThan(0);
  }
  passed=true;
 }finally{clearTimeout(deadline);consumer.abort(Error("knowledge_test_drain"));release();await Promise.allSettled([work,closing]);await owner?.close();if(!passed)await cp(root,join(freshOutputRoot("system-knowledge-preparation-failed"),root.split('/').pop()!),{recursive:true});await rm(root,{recursive:true,force:true});}
},60000);
