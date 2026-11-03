// @vitest-environment happy-dom
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {cleanup,screen,waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {it,expect} from "vitest";
import {ipcChannels,type UtilityCommand,type UtilityEvent} from "@onepix/contracts";
import {unwrapResource} from "@onepix/application";
import {MemoryResourceOwner,CreationResourceSourceReader} from "@onepix/library-management";
import {createDesktopCreationResourceSources} from "../../src/utility/resources/sources.js";
import {DesktopTaskResourceService} from "../../src/utility/resources/task-selection-service.js";
import {TaskResourceUtilityClient} from "../../src/main/task-resource-utility-client.js";
import {createOnePixApi} from "../../src/preload/api.js";
import {MemoryWorkbench} from "../../src/renderer/src/features/libraries/MemoryWorkbench.js";
import {KnowledgeWorkbench} from "../../src/renderer/src/features/libraries/KnowledgeWorkbench.js";
import {renderSettings} from "./settings-resource-fixture.js";

function trackResourceRequests() {
 const pending=new Set<Promise<void>>(),errors:unknown[]=[];
 let started=0,settled=0;
 return {
  request(service:DesktopTaskResourceService,command:UtilityCommand) {
   const promise=service.handle(command);started++;pending.add(promise);
   void promise.then(()=>{settled++;pending.delete(promise);},error=>{settled++;pending.delete(promise);errors.push(error);});
  },
  async drain() {
   while(pending.size)await Promise.allSettled([...pending]);
   console.log(JSON.stringify({phase:"settings-owned-handles-drained",started,settled,pending:pending.size}));
   if(started!==settled)errors.push(Error("Owned settings handles remain unsettled"));
   if(errors.length)throw new AggregateError(errors,"Owned settings request failed");
  }
 };
}
async function finishResourceFixture(input:{root:string;client:TaskResourceUtilityClient|undefined;service:DesktopTaskResourceService|undefined;handles:ReturnType<typeof trackResourceRequests>;bodyFailed:boolean;bodyError:unknown}) {
 const errors:unknown[]=input.bodyFailed?[input.bodyError]:[];
 for(const dispose of [()=>cleanup(),()=>input.client?.dispose(),()=>input.service?.dispose()]) {
  try{dispose();}catch(error){errors.push(error);}
 }
 try{await input.handles.drain();}catch(error){errors.push(error);}
 try{await rm(input.root,{recursive:true,force:true});}catch(error){errors.push(error);}
 if(errors.length===1)throw errors[0];
 if(errors.length)throw new AggregateError(errors,"Owned settings fixture failed");
}
it("connects actual existing pages through preload/main/utility to shared owner publications and creator reads",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-settings-ui-"));
 let client:TaskResourceUtilityClient|undefined,service:DesktopTaskResourceService|undefined;
 const handles=trackResourceRequests();let bodyFailed=false,bodyError:unknown;
 try{
  const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}});
  const memory=new MemoryResourceOwner({...host.ownerDependencies.memory,evidence:{resolve:async()=>undefined},publications:host.repositories.memory});
  const context={actor:"agent" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_ui_ai",timestamp:"2026-09-12T00:00:00Z"};
  const identity={kind:"memory" as const,id:"memory.inferred",scope:context.task_scope};
  unwrapResource(await memory.mutate({...context,allow_global_write:true},{schema_version:1,action:"create",identity,fields:{name:"AI 建议",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,preference_key:"tone",content:"可能偏好简洁",basis:"inferred",evidence:[{kind:"inference",rationale:"Observed"}],merged_sources:[]},reason:"Save inferred suggestion"}));
  let listener=(_event:UtilityEvent)=>{},ready=()=>{},sequence=0;
  service=new DesktopTaskResourceService({sources:async()=>host,settingsEvidence:{resolve:async()=>undefined},resolve:async()=>({kind:"global"}),emit:event=>listener(event)});
  client=new TaskResourceUtilityClient({resolve:async()=>({kind:"global"}),nextId:()=>`ui_${++sequence}`,now:()=>context.timestamp,reader:{select:async()=>({grant_id:"agent_grant_"+"a".repeat(32)}),read:async()=>({display_name:"真实资料.txt",bytes:new TextEncoder().encode("用户原始资料🙂")}),revoke:async()=>{}},supervisor:{request:command=>{handles.request(service!,command);},subscribe:callback=>{listener=callback;return()=>{};},onGenerationReady:callback=>{ready=callback;return()=>{};},onGenerationDisposed:()=>()=>{}}});ready();
  const api=createOnePixApi({invoke:async(channel,request)=>{
   if(channel===ipcChannels.taskResourcesSettings)return {ok:true,value:await client!.invoke({...request as import("@onepix/contracts").SettingsResourceRequest,kind:"settings"},new AbortController().signal)};
   if(channel===ipcChannels.taskResourcesImport)return {ok:true,value:await client!.invoke({...request as {target:{kind:"workspace"}},kind:"import"},new AbortController().signal)};
   throw Error("Unexpected route");
  },subscribe:()=>()=>{}});
  renderSettings(MemoryWorkbench,api.taskResources);const user=userEvent.setup();
  await screen.findByRole("button",{name:"选择AI 建议"});const content=await screen.findByLabelText("内容");await user.clear(content);await user.type(content,"以后总是保持简洁");await user.click(screen.getByRole("button",{name:"保存记忆"}));
  await waitFor(async()=>expect(unwrapResource(await memory.get(context,identity))!.content.body.content).toBe("以后总是保持简洁"),{timeout:15000});
  await waitFor(()=>expect(screen.getByRole("button",{name:"校验"}).hasAttribute("disabled")).toBe(false),{timeout:10000});await user.click(screen.getByRole("button",{name:"校验"}));
  await waitFor(async()=>expect(unwrapResource(await memory.get(context,identity))!.state.status.effective_ref?.revision).toBe(1),{timeout:15000});
  const saved=unwrapResource(await memory.get(context,identity))!;expect(unwrapResource(await host.repositories.memory.readPublication(context,saved.content.metadata.ref))!.actor).toBe("user");
  expect(unwrapResource(await new CreationResourceSourceReader({toolkit:host.toolkit,bytesDigest:host.bytesDigest}).read(context,{ref:saved.content.metadata.ref,source:{kind:"body"},offset:0,limit:65536})).text).toContain("以后总是保持简洁");
  cleanup();renderSettings(KnowledgeWorkbench,api.taskResources);await user.click(await screen.findByRole("button",{name:"导入源文件"}));
  await waitFor(()=>expect(screen.getByRole("button",{name:"导入源文件"}).hasAttribute("disabled")).toBe(false),{timeout:20000});
  await screen.findByRole("button",{name:"选择真实资料.txt"},{timeout:20000});
  const catalog=unwrapResource(await host.catalog.list(context,{scope:context.task_scope,kinds:["knowledge"],query:"真实资料",lifecycle:"all",defaults_only:false,limit:32}));
  const imported=catalog.items[0]!;expect(imported.status.effective_ref).toEqual(imported.ref);
  const original=unwrapResource(await host.knowledge.readRevision(context,imported.ref))!;expect(original.body).toMatchObject({subtype:"document",source:{origin:{kind:"imported_file",display_name:"真实资料.txt"},usage:{state:"unknown"}}});
  if(original.body.subtype!=="document")throw Error("document");expect(unwrapResource(await host.knowledge.readSection(context,imported.ref,original.body.sections[0]!.id,{offset:0,limit:65536})).text).toBe("用户原始资料🙂");
 }catch(error){bodyFailed=true;bodyError=error;}finally{await finishResourceFixture({root,client,service,handles,bodyFailed,bodyError});}
},90000);

it.each(["memory","document"] as const)("completes actual page lifecycle with original source preservation for %s",async(kind)=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-settings-lifecycle-"));let client:TaskResourceUtilityClient|undefined,service:DesktopTaskResourceService|undefined;
 const handles=trackResourceRequests();let bodyFailed=false,bodyError:unknown;
 try{
  const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}});
  const memory=new MemoryResourceOwner({...host.ownerDependencies.memory,evidence:{resolve:async()=>undefined},publications:host.repositories.memory});
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_lifecycle_seed",timestamp:"2026-09-12T00:00:00Z"};
  const {executeSettingsResource}=await import("../../src/utility/resources/settings-service.js");
  const {importKnowledgeFile}=await import("../../src/utility/resources/task-selection.js");
  let ref:import("@onepix/domain").ResourceRevisionRef;
  if(kind==="memory"){
   const result=await executeSettingsResource({host,memory,context,check:async()=>{},action:{kind:"save_memory",id:"memory.lifecycle",expected_revision:null,fields:{name:"Lifecycle memory",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},preference_key:"tone",content:"Original memory"}});if(result.kind!=="mutation")throw Error("mutation");ref=result.outcome.receipt.resource_ref!;
   await executeSettingsResource({host,memory,context:{...context,operation_id:"resource_operation_lifecycle_validate"},check:async()=>{},action:{kind:"lifecycle",resource_kind:"memory",id:ref.id,expected_revision:0,expected_state_revision:0,action:"validate"}});
  }else{ref=(await importKnowledgeFile({host,context,source:{display_name:"Lifecycle source.txt",base64:Buffer.from("Original imported source").toString("base64")},check:async()=>{},signal:new AbortController().signal})).ref;}
  const owner={
   get:async(ctx:typeof context,id:import("@onepix/domain").ResourceIdentity)=>kind==="memory"?unwrapResource(await memory.get(ctx,id)):unwrapResource(await host.knowledge.get(ctx,id)),
   readRevision:async(ctx:typeof context,revision:import("@onepix/domain").ResourceRevisionRef)=>kind==="memory"?unwrapResource(await memory.readRevision(ctx,revision)):unwrapResource(await host.knowledge.readRevision(ctx,revision))
  };
  let identity={kind:ref.kind,id:ref.id,scope:ref.scope};
  const original=(await owner.readRevision(context,ref))!;
  const actions:import("@onepix/contracts").SettingsResourceAction[]=[];
  let listener=(_event:UtilityEvent)=>{},ready=()=>{},sequence=0;
  service=new DesktopTaskResourceService({sources:async()=>host,settingsEvidence:{resolve:async()=>undefined},resolve:async()=>({kind:"global"}),emit:event=>listener(event)});
  client=new TaskResourceUtilityClient({resolve:async()=>({kind:"global"}),nextId:()=>`ui_${++sequence}`,now:()=>context.timestamp,reader:{select:async()=>({grant_id:"agent_grant_"+"a".repeat(32)}),read:async()=>({display_name:"真实资料.txt",bytes:new TextEncoder().encode("用户原始资料🙂")}),revoke:async()=>{}},supervisor:{request:command=>{handles.request(service!,command);},subscribe:callback=>{listener=callback;return()=>{};},onGenerationReady:callback=>{ready=callback;return()=>{};},onGenerationDisposed:()=>()=>{}}});ready();
  const api=createOnePixApi({invoke:async(channel,request)=>{
   if(channel===ipcChannels.taskResourcesSettings){ actions.push((request as import("@onepix/contracts").SettingsResourceRequest).action); return {ok:true,value:await client!.invoke({...request as import("@onepix/contracts").SettingsResourceRequest,kind:"settings"},new AbortController().signal)};}
   if(channel===ipcChannels.taskResourcesImport)return {ok:true,value:await client!.invoke({...request as {target:{kind:"workspace"}},kind:"import"},new AbortController().signal)};
   throw Error("Unexpected route");
  },subscribe:()=>()=>{}});

  renderSettings(kind==="memory"?MemoryWorkbench:KnowledgeWorkbench,api.taskResources);const user=userEvent.setup();
  const eventually=(assertion:()=>unknown|Promise<unknown>)=>waitFor(assertion,{timeout:15000});
  await eventually(()=>expect(screen.getByRole("button",{name:`选择${original.metadata.name}`})).toBeDefined());
  await user.click(screen.getByRole("button",{name:`选择${original.metadata.name}`}));
  const current=async()=>(await owner.get(context,identity))!;
  const click=async(name:string)=>{await eventually(()=>expect(screen.getByRole("button",{name}).hasAttribute("disabled")).toBe(false));await user.click(screen.getByRole("button",{name}));};
  const toggle=async(enabled:boolean)=>{
   const before=await current();await click(enabled?"启用":"停用");
   await eventually(async()=>expect((await current()).state.status.requested_enabled).toBe(enabled));
   expect(actions.filter(action=>action.kind==="set_enabled").at(-1)).toMatchObject({expected_revision:before.content.metadata.ref.revision,expected_state_revision:before.state.state_revision,enabled});
  };
  if(!(await current()).state.status.requested_enabled)await toggle(true);
  await toggle(false);await toggle(true);
  const cloneSource=(await current()).content.metadata.ref,cloneId=`${ref.kind}.lifecycle-copy`;
  await user.type(screen.getByLabelText("新的自定义 ID"),cloneId);await click("克隆为自定义");
  await eventually(async()=>expect((await owner.get(context,{...identity,id:cloneId}))).toBeDefined());
  expect(actions.filter(action=>action.kind==="clone").at(-1)).toMatchObject({source:cloneSource,id:cloneId});
  const clone=(await owner.get(context,{...identity,id:cloneId}))!;expect(clone.content.metadata.ref.id).toBe(cloneId);
  identity={...identity,id:cloneId};ref=clone.content.metadata.ref;
  for(const [button,status,action] of [["回收站","trashed","trash"],["恢复资源","live","restore"]] as const){
   const before=await current();await click(button);await eventually(async()=>expect((await current()).state.status.lifecycle).toBe(status));
   expect(actions.filter(value=>value.kind==="lifecycle"&&value.action===action).at(-1)).toMatchObject({expected_revision:before.content.metadata.ref.revision,expected_state_revision:before.state.state_revision});
  }
  const contentLabel=kind==="memory"?"内容":"文档内容";
  await eventually(()=>expect(screen.getByLabelText(contentLabel).hasAttribute("disabled")).toBe(false));
  await user.clear(screen.getByLabelText(contentLabel));await user.type(screen.getByLabelText(contentLabel),"A deliberate newer version");await click(kind==="memory"?"保存记忆":"保存文档");
  await eventually(async()=>expect((await current()).content.metadata.ref.revision).toBeGreaterThan(ref.revision));
  await click("版本历史");await user.click(await screen.findByRole("button",{name:`${ref.revision} · ${ref.digest.slice(0,12)}`}));
  const beforeRestore=await current();await click("恢复此内容版本");
  await eventually(async()=>expect((await current()).content.metadata.ref.revision).toBeGreaterThan(beforeRestore.content.metadata.ref.revision));
  expect(actions.filter(value=>value.kind==="restore_version").at(-1)).toMatchObject({source:ref,expected_revision:beforeRestore.content.metadata.ref.revision,expected_state_revision:beforeRestore.state.state_revision});
  const restored=await current();expect(restored.content.body).toEqual(clone.content.body);
  expect((await owner.readRevision(context,original.metadata.ref))!.body).toEqual(original.body);
  if(original.body.schema_version===1&&"source" in original.body){
   const {readOwnedResourceBytes}=await import("@onepix/library-management");
   expect(new TextDecoder().decode(await readOwnedResourceBytes(host.files,context,original.body.source.snapshot))).toBe("Original imported source");
  }
 }catch(error){bodyFailed=true;bodyError=error;}finally{await finishResourceFixture({root,client,service,handles,bodyFailed,bodyError});}
},90000);
