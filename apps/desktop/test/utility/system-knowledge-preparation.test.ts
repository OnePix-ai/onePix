import {freshOutputRoot} from "../../../../tests/support/invocation-output.js";
import {cp,mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {expect,it,vi} from "vitest";
import {unwrapResource} from "@onepix/application";
import {createDesktopCreationResourceSources} from "../../src/utility/resources/sources.js";
import * as preparations from "../../src/utility/resources/system-knowledge-preparation.js";

async function copyFirstUsePackage(destination: string): Promise<string> {
 const source=resolve("resources"),knowledge=join(source,"knowledge");
 const fixtureKnowledge=join(destination,"knowledge");
 await mkdir(fixtureKnowledge,{recursive:true});
 await Promise.all(["compiled-skills","fonts","agent-resource-examples.v1.json"]
  .map(name=>cp(join(source,name),join(destination,name),{recursive:true})));
 // Keep every required collection and a real searchable document in each.
 for(const name of await readdir(knowledge)){
  const collection:{documents:unknown[]}=JSON.parse(await readFile(join(knowledge,name),"utf8"));
  await writeFile(join(fixtureKnowledge,name),`${JSON.stringify({...collection,documents:collection.documents.slice(0,1)},null,2)}\n`);
 }
 return realpath(destination);
}

it("prepares the exact protected collection before document attachments and real searchable index, preserving sources and read purity",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-packaged-knowledge-"));let passed=false;let prepare:preparations.DesktopSystemKnowledgePreparation|undefined;
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(Error("knowledge_original_test_deadline")),160_000);
 try{
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:controller.signal,root,resourcesRoot:resolve("resources"),policyKeys:{style:"a".repeat(64),skill:"b".repeat(64),knowledge:"c".repeat(64)}});
  const access={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true as const};
  const doc=(await sources.inventory.headers()).find(item=>item.metadata.ref.kind==="knowledge"&&item.metadata.ref.id==="brief.outcome")!.metadata.ref;
  const original=await sources.inventory.read(doc);expect(original).toBeDefined();
  const validation=vi.spyOn(sources.knowledge,"validateVersion"),projection=vi.spyOn(sources.knowledge,"projectVersion");
  unwrapResource(await sources.catalog.list(access,{scope:access.task_scope,kinds:["knowledge"],query:"",lifecycle:"live",defaults_only:false,limit:64}));
  expect(validation).not.toHaveBeenCalled();expect(projection).not.toHaveBeenCalled();
  prepare=new preparations.DesktopSystemKnowledgePreparation({root,sources,clock:{now:()=>new Date("2026-09-30T00:00:00Z")}});
  const trigger={kind:"settings" as const,request_id:"task_resource_request_knowledge",context:{...access,operation_id:"resource_operation_knowledge_settings",timestamp:"2026-09-30T00:00:00Z"},action:{kind:"prepare_system" as const,ref:doc}};
  await prepare.prepareSettings(trigger,controller.signal,async()=>{});
  expect(validation).not.toHaveBeenCalled();
  expect(projection).not.toHaveBeenCalled();
  expect((await sources.inventory.read(doc))?.content).toEqual(original!.content);
  expect((await sources.inventory.read(doc))?.state.status.projection.state).toBe("ready");
  const indexed=unwrapResource(await sources.knowledge.search(access,doc,{query:"brief",limit:16}));expect(indexed.indexed).toBe(true);
  expect(indexed.items.length).toBeGreaterThan(0);expect(indexed.items[0]!.citation.origin).toMatchObject({kind:"file"});
  const count=projection.mock.calls.length;
  await prepare.prepareSettings(trigger,controller.signal,async()=>{});expect(projection).toHaveBeenCalledTimes(count);
  await expect(prepare.prepareSettings({...trigger,context:{...trigger.context,actor:"agent"}} as never,controller.signal,async()=>{})).rejects.toThrow();
  await prepare.close();passed=true;
 }finally{clearTimeout(deadline);controller.abort(Error("knowledge_test_drain"));await prepare?.close();if(!passed)await cp(root,join(freshOutputRoot("system-knowledge-preparation-failed"),root.split('/').pop()!),{recursive:true});await rm(root,{recursive:true,force:true});}
},180_000);
it("initializes deferred packaged knowledge on the first authenticated settings preparation",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-packaged-settings-"));let passed=false;let prepare:preparations.DesktopSystemKnowledgePreparation|undefined;
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(Error("knowledge_original_test_deadline")),55000);
 let settleKnowledge: (()=>Promise<void>)|undefined;
 try{
  const {DesktopTaskResourceService}=await import("../../src/utility/resources/task-selection-service.js");
  const {FileSystemStylePreparationStore}=await import("@onepix/persistence");
  const {compositionDigest}=await import("../../src/utility/media/creation-composition-authority.js");
  const resourcesRoot=await copyFirstUsePackage(join(root,"resources"));
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:controller.signal,deferredKnowledgeSignal:controller.signal,root,resourcesRoot,policyKeys:{style:"a".repeat(64),skill:"b".repeat(64),knowledge:"c".repeat(64)}});
  settleKnowledge=sources.settleKnowledge;
  const ref=(await sources.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
  expect(await sources.readiness.read(ref)).toBeUndefined();
  expect(await readdir(root)).not.toContain(`knowledge-index-${sources.policies.knowledge}`);
  prepare=new preparations.DesktopSystemKnowledgePreparation({root,sources,clock:{now:()=>new Date("2026-09-30T00:00:00Z")}});
  const events:any[]=[];
  const service=new DesktopTaskResourceService({sources:async()=>sources,resolve:async()=>({kind:"global"}),emit:(event:import("@onepix/contracts").UtilityEvent)=>events.push(event),prepareSystem:async(trigger:any,signal:any,check:any)=>prepare!.prepareSettings(trigger,signal,check)} as any);
  const envelope={schema_version:1 as const,type:"task-resources.request" as const,request_id:`task_resource_request_${"a".repeat(26)}`,operation_id:"resource_operation_original_knowledge_request",timestamp:"2026-09-30T00:00:00Z",scope:{kind:"global" as const},input:{kind:"settings" as const,target:{kind:"workspace" as const},action:{kind:"prepare_system" as const,ref}}};
  await service.handle(envelope as import("@onepix/contracts").UtilityCommand);
  expect(events.at(-1)).toMatchObject({type:"task-resources.result",result:{kind:"settings",value:{kind:"system_preparation",ref,state:"ready"}}});
  expect((await sources.readiness.read(ref))?.status.projection.state).toBe("ready");
  const control=await new FileSystemStylePreparationStore(root).get(`resource_operation_${compositionDigest({ref,policy_key:sources.policies.knowledge})}`);
  expect(control).toBeUndefined();
  expect(unwrapResource(await sources.catalog.getDefault({actor:"user",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",scope:{kind:"global"},purpose:"creation"}))).toBeUndefined();
  service.dispose();await prepare.close();passed=true;
 }finally{clearTimeout(deadline);controller.abort(Error("knowledge_test_drain"));await settleKnowledge?.();await prepare?.close();if(!passed)await cp(root,join(freshOutputRoot("system-knowledge-preparation-failed"),root.split('/').pop()!),{recursive:true});await rm(root,{recursive:true,force:true});}
},60000);


it.each(["cancel","shutdown"] as const)("does not finish an index integrity read after %s and publishes no effects",async mode=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-index-read-lifetime-"));let prepare:preparations.DesktopSystemKnowledgePreparation|undefined;let release=()=>{};
 try{
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-22T00:00:00Z",signal:AbortSignal.timeout(160_000),root,resourcesRoot:resolve("resources"),policyKeys:{style:"a".repeat(64),skill:"b".repeat(64),knowledge:"c".repeat(64)}});
  const ref=(await sources.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
  const original=sources.knowledge.search.bind(sources.knowledge);let started!:()=>void;const began=new Promise<void>(resolve=>started=resolve),gate=new Promise<void>(resolve=>release=resolve);
  vi.spyOn(sources.knowledge,"search").mockImplementation(async(...args)=>{started();await gate;return original(...args);});
  const validate=vi.spyOn(sources.knowledge,"validateVersion"),project=vi.spyOn(sources.knowledge,"projectVersion"),signal=new AbortController();
  prepare=new preparations.DesktopSystemKnowledgePreparation({root,sources,clock:{now:()=>new Date("2026-10-22T00:00:00Z")}});
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true as const,operation_id:"resource_operation_read_index",timestamp:"2026-10-22T00:00:00Z"};
  const work=prepare.prepareSettings({kind:"settings",request_id:"task_resource_request_read_index",context,action:{kind:"prepare_system",ref}},signal.signal,async()=>{});
  await began;if(mode==="cancel")signal.abort(Error("cancelled"));else await prepare.close();release();await expect(work).rejects.toThrow(mode==="cancel"?"cancelled":"shutdown");
  expect(validate).not.toHaveBeenCalled();expect(project).not.toHaveBeenCalled();expect((await sources.inventory.read(ref))?.state.status.effective_ref).toEqual(ref);
 }finally{release();await prepare?.close();await rm(root,{recursive:true,force:true});}
},180_000);
