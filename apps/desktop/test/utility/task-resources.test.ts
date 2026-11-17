import {it,expect} from "vitest";
import * as contracts from "@onepix/contracts";
it("exposes bounded data-only task resource requests with no renderer authority",()=>{
 const schema=(contracts as any).taskResourceImportSchema;
 expect(schema).toBeDefined();
 const target={kind:"workspace"};
 expect(schema.safeParse({target}).success).toBe(true);
 for(const extra of [{path:"/tmp/private"},{grant:"grant"},{actor:"user"},{scope:{kind:"global"}},{operation_id:"resource_operation_fake"}])expect(schema.safeParse({target,...extra}).success).toBe(false);
});

it("imports immutable UTF-8 source with truthful provenance and durable replay through shared owner",async()=>{
 const {mkdtemp}=await import("node:fs/promises"),{tmpdir}=await import("node:os"),{join,resolve}=await import("node:path");
 const root=await mkdtemp(join(tmpdir(),"onepix-typed-import-"));
 try {
  const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js");
  const {importKnowledgeFile}=await import("../../src/utility/resources/task-selection.js");
  const {unwrapResource}=await import("@onepix/application");
  const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}});
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_import_test",timestamp:"2026-09-12T00:00:00Z"};
  const source={display_name:"事实.md",base64:Buffer.from("# Facts\n真实内容🙂").toString("base64")};
  const request={host,context,source,check:async()=>{},signal:new AbortController().signal};
  const first=await importKnowledgeFile(request), second=await importKnowledgeFile(request);
  expect(second.ref).toEqual(first.ref);
  const stored=unwrapResource(await host.knowledge.readRevision(context,first.ref))!;
  expect(stored.body).toMatchObject({subtype:"document",source:{origin:{kind:"imported_file",display_name:"事实.md"},usage:{state:"unknown"}},interpretation:"source_material",evidence:{authority:{level:"unassessed"},human_reviews:[]}});
  if(stored.body.subtype!=="document")throw Error("document expected");
  expect(unwrapResource(await host.knowledge.readRevision(context,stored.body.collection))!.body.subtype).toBe("collection");
  const page=unwrapResource(await host.files.readRange(context,stored.body.source.snapshot,{offset:0,limit:65536}));
  expect(Buffer.from(page!.bytes).toString("utf8")).toBe("# Facts\n真实内容🙂");

  // Simulate a lost response: the original operation must replay after current collection changes.
  const collectionIdentity={kind:"knowledge" as const,id:stored.body.collection.id,scope:stored.body.collection.scope};
  const reviseCollection=async(name:string,operation:string)=>{
    const current=unwrapResource(await host.knowledge.get(context,collectionIdentity))!;
    const updated=unwrapResource(await host.knowledge.mutate({...context,operation_id:`resource_operation_${operation}`},{schema_version:1,action:"update",identity:collectionIdentity,expected_revision:current.content.metadata.ref.revision,fields:{name,summary:"Revised collection summary",applicability:current.content.metadata.applicability},body:current.content.body,reason:"Edit user collection"}));
    unwrapResource(await host.knowledge.mutate({...context,operation_id:`resource_operation_validate_${operation}`},{schema_version:1,action:"validate",identity:collectionIdentity,expected_revision:updated.receipt.resource_ref!.revision,expected_state_revision:updated.receipt.state_revision!,reason:"Validate collection revision"}));
  };
  await reviseCollection("Imported files","compatible_collection_revision");
  expect((await importKnowledgeFile(request)).ref).toEqual(first.ref);
  await reviseCollection("Renamed by user","renamed_collection_revision");
  expect((await importKnowledgeFile(request)).ref).toEqual(first.ref);
  const beforeDisable=unwrapResource(await host.knowledge.get(context,collectionIdentity))!;
  unwrapResource(await host.knowledge.mutate({...context,operation_id:"resource_operation_disable_collection"},{schema_version:1,action:"set_enabled",identity:collectionIdentity,expected_revision:beforeDisable.content.metadata.ref.revision,expected_state_revision:beforeDisable.state.state_revision,enabled:false,reason:"Disable collection"}));
  expect((await importKnowledgeFile(request)).ref).toEqual(first.ref);
  await expect(importKnowledgeFile({...request,source:{...source,base64:Buffer.from("Different source").toString("base64")}})).rejects.toMatchObject({failure:{code:"operation_conflict"}});

  const {DesktopTaskResourceService}=await import("../../src/utility/resources/task-selection-service.js");
  const emitted:import("@onepix/contracts").UtilityEvent[]=[];
  const service=new DesktopTaskResourceService({sources:async()=>host,resolve:async()=>({kind:"global"}),emit:event=>emitted.push(event)});
  const command={schema_version:1 as const,type:"task-resources.request" as const,request_id:`task_resource_request_${"a".repeat(26)}`,operation_id:"resource_operation_catalog_test",timestamp:context.timestamp,scope:{kind:"global" as const},input:{kind:"list" as const,resource_kind:"knowledge" as const,target:{kind:"workspace" as const}}};
  await service.handle(command);
  expect(emitted.at(-1)).toMatchObject({type:"task-resources.result",result:{kind:"list",page:{items:expect.arrayContaining([expect.objectContaining({ref:first.ref})])}}});
  await service.handle({...command,request_id:`task_resource_request_${"b".repeat(26)}`,scope:{kind:"project",project_id:`project_${"p".repeat(26)}`}});
  expect(emitted.at(-1)).toMatchObject({type:"task-resources.failed",code:"scope_denied"});service.dispose();
  // Planning now requires actual original host/session proof; its real import-to-planner cases live in planning-shared-knowledge.test.ts.
  // This fixture remains the original shared Knowledge import/lineage owner consumer.
  const stageRefs=[];
  for(const id of ["script.one","script.two"]){
   const identity={id,kind:"knowledge" as const,scope:context.task_scope};
   const made=unwrapResource(await host.knowledge.mutate({...context,operation_id:`resource_operation_${id.replace(".","_")}`},{schema_version:1,action:"create",identity,fields:{name:id,summary:"Script source",applicability:{stages:["script"],tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:id},reason:"Save script source"}));
   unwrapResource(await host.knowledge.mutate({...context,operation_id:`resource_operation_validate_${id.replace(".","_")}`},{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate collection"}));stageRefs.push(made.receipt.resource_ref!);
  }
  // Even an alternate target cannot reinterpret an already admitted import or create a new document.
  expect((await importKnowledgeFile({...request,collection_ref:stageRefs[0]!})).ref).toEqual(first.ref);
  const originalAfterRetry=unwrapResource(await host.knowledge.readRevision(context,first.ref))!;
  expect(originalAfterRetry.body).toMatchObject({subtype:"document",collection:stored.body.collection});
  const projectContext={...context,task_scope:{kind:"project" as const,project_id:`project_${"p".repeat(26)}`},operation_id:"resource_operation_project_import"};
  const customRefs=[];
  for(const id of ["imported-files","chosen-collection"]){
    const identity={id,kind:"knowledge" as const,scope:projectContext.task_scope};
    const made=unwrapResource(await host.knowledge.mutate({...projectContext,operation_id:`resource_operation_create_${id}`},{schema_version:1,action:"create",identity,fields:{name:"User collection",summary:"Not the default import collection",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:"User-selected target"},reason:"Save user collection"}));
    unwrapResource(await host.knowledge.mutate({...projectContext,operation_id:`resource_operation_validate_${id}`},{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate collection"}));customRefs.push(made.receipt.resource_ref!);
  }
  await expect(importKnowledgeFile({...request,context:projectContext})).rejects.toMatchObject({failure:{code:"dependency_conflict"}});
  const custom=await importKnowledgeFile({...request,context:projectContext,collection_ref:customRefs[1]!});
  const customDocument=unwrapResource(await host.knowledge.readRevision(projectContext,custom.ref))!;
  expect(customDocument.body).toMatchObject({subtype:"document",collection:customRefs[1]});
  expect(unwrapResource(await host.knowledge.readRevision(projectContext,customRefs[0]!))!.body).toMatchObject({subtype:"collection",description:"User-selected target"});
  const controller=new AbortController();controller.abort();
  await expect(importKnowledgeFile({...request,signal:controller.signal})).rejects.toThrow();
  expect(unwrapResource(await host.knowledge.readRevision(context,first.ref))).toBeDefined();
 }finally{console.log(`Retained typed import fixture: ${root}`);}
},60000);

it("keeps utility traffic live beyond bounded replay tracking and ignores disposed generations",async()=>{
 const {DesktopTaskResourceService}=await import("../../src/utility/resources/task-selection-service.js");
 const events:import("@onepix/contracts").UtilityEvent[]=[];
 const service=new DesktopTaskResourceService({sources:async()=>{throw Error("Deterministic read failure");},resolve:async()=>({kind:"global"}),emit:event=>events.push(event)});
 for(let i=0;i<4100;i++){
  await service.handle({schema_version:1,type:"task-resources.request",request_id:`task_resource_request_${i.toString(36).padStart(26,"0")}`,operation_id:`resource_operation_${i}`,timestamp:"2026-09-12T00:00:00Z",scope:{kind:"global"},input:{kind:"list",resource_kind:"knowledge",target:{kind:"workspace"}}});
  expect(events.at(-1)).toMatchObject({type:"task-resources.failed",code:"recovery_required"});
 }
 service.dispose();const count=events.length;
 await service.handle({schema_version:1,type:"task-resources.request",request_id:`task_resource_request_${"z".repeat(26)}`,operation_id:"resource_operation_disposed",timestamp:"2026-09-12T00:00:00Z",scope:{kind:"global"},input:{kind:"list",resource_kind:"knowledge",target:{kind:"workspace"}}});
 expect(events).toHaveLength(count);
});

it("routes manual materials through the authenticated user scope without starting library owners",async()=>{
 const {DesktopTaskResourceService}=await import("../../src/utility/resources/task-selection-service.js");
 const events:unknown[]=[];const service=new DesktopTaskResourceService({sources:async()=>{throw Error("unrelated library host");},resolve:async()=>({kind:"global"}),emit:event=>events.push(event),materials:async(action,context)=>{expect(action.kind).toBe("list");expect(context).toMatchObject({actor:"user",task_scope:{kind:"global"}});return{kind:"page",scope:context.task_scope,catalog_revision:0,offset:0,items:[],total_count:0};}});
 await service.handle({schema_version:1,type:"task-resources.request",request_id:`task_resource_request_${"m".repeat(26)}`,operation_id:"resource_operation_materials_list",timestamp:"2026-10-28T00:00:00.000Z",scope:{kind:"global"},input:{kind:"settings",target:{kind:"workspace"},action:{kind:"material",action:{kind:"list",filter:{query:"",kind:"all",source:"all",page_size:20}}}}} as never);
 expect(events).toEqual([expect.objectContaining({type:"task-resources.result",result:{kind:"settings",value:{kind:"material",value:expect.objectContaining({kind:"page",total_count:0})}}})]);
});

it("admits detached project assets without granting access to the project's other resource owners", async () => {
 const { DesktopTaskResourceService } = await import("../../src/utility/resources/task-selection-service.js");
 const scope = { kind: "project" as const, project_id: `project_${"p".repeat(26)}` };
 const emitted: contracts.UtilityEvent[] = [];
 const service = new DesktopTaskResourceService({
  resolve: async () => ({ kind: "global" }),
  resolveMaterial: async () => scope,
  sources: async () => { throw Error("ordinary resource owners must remain untouched"); },
  materials: async (_action, context, _signal, check) => {
   expect(context.task_scope).toEqual(scope);
   await check();
   return { kind: "page", scope, catalog_revision: 1, offset: 0, total_count: 0, items: [] };
  },
  emit: event => emitted.push(event),
 });
 const target = { kind: "workspace" as const, project_id: scope.project_id };
 const request = {
  type: "task-resources.request" as const, schema_version: 1 as const, scope,
  request_id: `task_resource_request_${"a".repeat(26)}`, operation_id: "resource_operation_detached_catalog",
  timestamp: "2026-11-17T00:00:00.000Z",
 };
 await service.handle({ ...request, input: { kind: "settings", target, action: {
  kind: "material", action: { kind: "list", filter: { query: "", kind: "all", source: "all", page_size: 20 } },
 } } });
 expect(emitted.at(-1)).toMatchObject({ type: "task-resources.result", result: {
  kind: "settings", value: { kind: "material", value: { kind: "page", scope } },
 } });
 await service.handle({ ...request, request_id: `task_resource_request_${"b".repeat(26)}`,
  input: { kind: "list", target, resource_kind: "knowledge" } });
 expect(emitted.at(-1)).toMatchObject({ type: "task-resources.failed", code: "scope_denied" });
 service.dispose();
});
