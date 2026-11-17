import {it,expect,vi} from "vitest";
import type {UtilityCommand,UtilityEvent} from "@onepix/contracts";
import {TaskResourceUtilityClient} from "../../src/main/task-resource-utility-client.js";
function fixture(resolveMaterial?:ConstructorParameters<typeof TaskResourceUtilityClient>[0]["resolveMaterial"]){
 let ready=()=>{},disposed=()=>{},event=(_value:UtilityEvent)=>{};let sequence=0;
 const commands:UtilityCommand[]=[];
 const reader={select:vi.fn(async()=>({grant_id:"agent_grant_"+"a".repeat(32)})),read:vi.fn(async()=>({display_name:"brief.txt",bytes:new TextEncoder().encode("facts")})),revoke:vi.fn(async()=>{})};
 const resolve=vi.fn(async()=>({kind:"global" as const}));
 const client=new TaskResourceUtilityClient({reader,resolve,...(resolveMaterial?{resolveMaterial}:{}),nextId:()=>String(++sequence).padStart(26,"a"),now:()=>"2026-09-12T00:00:00Z",supervisor:{request:command=>commands.push(command),subscribe:listener=>{event=listener;return()=>{};},onGenerationReady:listener=>{ready=listener;return()=>{};},onGenerationDisposed:listener=>{disposed=listener;return()=>{};}}});
 ready();return {client,reader,resolve,commands,ready,disposed,event:(value:UtilityEvent)=>event(value)};
}
const target={kind:"workspace" as const};
const pendingCommand=async(f:ReturnType<typeof fixture>,count=1)=>{await vi.waitFor(()=>expect(f.commands).toHaveLength(count));return f.commands[count-1]!;};
it("uses asset catalogue scope for asset management even when ordinary project access is unavailable",async()=>{
 const scope={kind:"project" as const,project_id:`project_${"a".repeat(26)}`};
 const f=fixture(async()=>scope);f.resolve.mockRejectedValue(Error("scope_denied"));
 const target={kind:"workspace" as const,project_id:scope.project_id};
 const signal=new AbortController().signal;
 const pending=f.client.invoke({kind:"settings",target,action:{kind:"material",action:{kind:"list",filter:{query:"",kind:"all",source:"all",page_size:20}}}},signal).catch(error=>error);
 try {
  const command=await pendingCommand(f);
  expect(command).toMatchObject({scope,input:{target,action:{kind:"material"}}});
  f.event({schema_version:1,type:"task-resources.failed",timestamp:command.timestamp,request_id:command.request_id,code:"not_found"});
  expect(await pending).toEqual({kind:"error",code:"not_found"});
  await expect(f.client.invoke({kind:"list",resource_kind:"knowledge",target},signal)).rejects.toThrow("scope_denied");
 } finally {f.client.dispose();}
});
it("retains the original import bytes/operation across utility restart and rejects late events",async()=>{
 const f=fixture(),controller=new AbortController();const first=f.client.invoke({kind:"import",target},controller.signal);const outcome=first.catch(error=>error);
 const original=await pendingCommand(f);expect(original).toMatchObject({type:"task-resources.request",input:{kind:"import",source:{display_name:"brief.txt",base64:"ZmFjdHM="}},scope:{kind:"global"}});
 expect(JSON.stringify(original)).not.toContain("grant_id");
 f.disposed();expect(await outcome).toBeInstanceOf(Error);f.ready();
 const retry=f.client.invoke({kind:"import",target},new AbortController().signal),second=await pendingCommand(f,2);
 expect(second).toMatchObject({operation_id:(original as any).operation_id,input:(original as any).input,timestamp:original.timestamp});expect(second.request_id).not.toBe(original.request_id);
 f.event({schema_version:1,type:"task-resources.result",timestamp:original.timestamp,request_id:original.request_id,result:{kind:"import",descriptor:null}});
 f.event({schema_version:1,type:"task-resources.result",timestamp:second.timestamp,request_id:second.request_id,result:{kind:"import",descriptor:null}});
 expect(await retry).toEqual({kind:"import",descriptor:null});expect(f.reader.select).toHaveBeenCalledTimes(1);expect(f.reader.read).toHaveBeenCalledTimes(1);f.client.dispose();
});
it("does not accept a response of another operation kind",async()=>{
 const f=fixture();const result=f.client.invoke({kind:"list",resource_kind:"skill",target},new AbortController().signal);const command=await pendingCommand(f);
 f.event({schema_version:1,type:"task-resources.result",timestamp:command.timestamp,request_id:command.request_id,result:{kind:"import",descriptor:null}});
 expect(await result).toEqual({kind:"error",code:"validation_failed"});f.client.dispose();
});
it("revokes the original grant when scope checking fails after the picker and never sends bytes",async()=>{
 const f=fixture();f.resolve.mockImplementationOnce(async()=>({kind:"global"})).mockRejectedValueOnce(Error("scope changed"));
 await expect(f.client.invoke({kind:"import",target},new AbortController().signal)).rejects.toThrow();expect(f.reader.revoke).toHaveBeenCalledTimes(1);expect(f.commands).toEqual([]);f.client.dispose();
});

it("keeps completed traffic available beyond 4096 requests", async () => {
 const f=fixture();
 for(let i=0;i<4100;i++){
  const pending=f.client.invoke({kind:"list",resource_kind:"skill",target},new AbortController().signal);
  for(let tick=0;tick<12&&f.commands.length<=i;tick++)await Promise.resolve();
  expect(f.commands).toHaveLength(i+1);
  const command=f.commands[i]!;
  f.event({schema_version:1,type:"task-resources.failed",timestamp:command.timestamp,request_id:command.request_id,code:"not_found"});
  expect(await pending).toEqual({kind:"error",code:"not_found"});
 }
 f.client.dispose();
});

it("retains the original operation when a known collection rejection is retargeted", async () => {
 const f=fixture();
 const first=f.client.invoke({kind:"import",target},new AbortController().signal);
 const original=await pendingCommand(f);
 f.event({schema_version:1,type:"task-resources.failed",timestamp:original.timestamp,request_id:original.request_id,code:"collection_unavailable"});
 expect(await first).toEqual({kind:"error",code:"collection_unavailable"});
 const collection_ref={kind:"knowledge" as const,id:"alternate",scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)};
 const second=f.client.invoke({kind:"import",target,collection_ref},new AbortController().signal);
 const retry=await pendingCommand(f,2);
 expect(retry).toMatchObject({operation_id:(original as any).operation_id,timestamp:original.timestamp,input:{kind:"import",collection_ref,source:(original as any).input.source}});
 f.event({schema_version:1,type:"task-resources.result",timestamp:retry.timestamp,request_id:retry.request_id,result:{kind:"import",descriptor:null}});
 await second;expect(f.reader.select).toHaveBeenCalledTimes(1);f.client.dispose();
});

it("retains the original human settings action through unknown completion and requires explicit retry", async () => {
 const f = fixture();
 const action = { kind: "save_collection" as const, id: "knowledge.concise", expected_revision: null, fields: { name: "Concise", summary: "", applicability: { stages: [], tags: [], languages: [], condition: "" } }, description: "Always be concise" };
 const input = { kind: "settings" as const, target, action };
 const first = f.client.invoke(input, new AbortController().signal).catch(error => error);
 const original = await pendingCommand(f);
 f.disposed(); expect(await first).toBeInstanceOf(Error); f.ready();
 expect(await f.client.invoke({ kind: "settings", target, action: { kind: "pending" } }, new AbortController().signal)).toEqual({ kind: "settings", value: { kind: "pending", action, running: false } });
 await expect(f.client.invoke({ ...input, action: { ...action, description: "Changed intent" } }, new AbortController().signal)).rejects.toThrow("operation_conflict");
 const retry = f.client.invoke({ kind: "settings", target, action: { kind: "retry" } }, new AbortController().signal);
 const second = await pendingCommand(f, 2);
 expect(second).toMatchObject({ operation_id: (original as any).operation_id, input: (original as any).input, timestamp: original.timestamp });
 f.event({ schema_version: 1, type: "task-resources.failed", timestamp: original.timestamp, request_id: original.request_id, code: "revision_conflict" });
 expect(await f.client.invoke({ kind: "settings", target, action: { kind: "pending" } }, new AbortController().signal)).toMatchObject({ value: { running: true } });
 f.event({ schema_version: 1, type: "task-resources.failed", timestamp: second.timestamp, request_id: second.request_id, code: "revision_conflict" });
 expect(await retry).toEqual({ kind: "error", code: "revision_conflict" });
 expect(await f.client.invoke({ kind: "settings", target, action: { kind: "pending" } }, new AbortController().signal)).toMatchObject({ value: { action: null, running: false } });
 f.client.dispose();
});
it("exposes a retained import to settings after utility restart without reopening the source picker",async()=>{
 const f=fixture();const promise=f.client.invoke({kind:"import",target},new AbortController().signal).catch(error=>error);await pendingCommand(f);f.disposed();await promise;f.ready();
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},new AbortController().signal)).toMatchObject({kind:"settings",value:{kind:"pending",import_pending:true}});
 expect(f.reader.select).toHaveBeenCalledTimes(1);f.client.dispose();
});
it("keeps a newer settings operation when an older cancelled completion passes its final scope check late",async()=>{
 const f=fixture();let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 const originalResolve=f.resolve.getMockImplementation()!;let checks=0;
 f.resolve.mockImplementation(async(...args)=>{checks++;if(checks===3)await held;return originalResolve(...args);});
 const action={kind:"lifecycle" as const,resource_kind:"style" as const,id:"style.test",expected_revision:0,expected_state_revision:1,action:"rebuild_projection" as const};
 const old=f.client.invoke({kind:"settings",target,action},new AbortController().signal);
 const first=await pendingCommand(f);
 f.event({schema_version:1,type:"task-resources.failed",request_id:first.request_id,timestamp:first.timestamp,code:"revision_conflict"});
 await vi.waitFor(()=>expect(checks).toBe(3));
 const cancel=f.client.invoke({kind:"settings",target,action:{kind:"cancel_effect",resource_kind:"style",effect_operation_id:(first as Extract<UtilityCommand,{type:"task-resources.request"}>).operation_id}},new AbortController().signal);
 const second=await pendingCommand(f,2);
 f.event({schema_version:1,type:"task-resources.result",request_id:second.request_id,timestamp:second.timestamp,result:{kind:"settings",value:{kind:"effect_status",resource_kind:"style",effect_operation_id:(first as Extract<UtilityCommand,{type:"task-resources.request"}>).operation_id,phase:"admitted",cancelled:true,revision:1}}});
 await cancel;
 const newer=f.client.invoke({kind:"settings",target,action:{...action,expected_state_revision:2}},new AbortController().signal);
 const third=await pendingCommand(f,3);
 release();await old;
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},new AbortController().signal)).toMatchObject({value:{action:{expected_state_revision:2},running:true}});
 f.event({schema_version:1,type:"task-resources.failed",request_id:third.request_id,timestamp:third.timestamp,code:"revision_conflict"});await newer;f.client.dispose();
});
it("gives original Skill evaluation and Style preview enough transport time for their bounded effects",async()=>{
 const f=fixture(),timer=vi.spyOn(globalThis,"setTimeout");
 const action={kind:"lifecycle" as const,resource_kind:"skill" as const,id:"skill.test",expected_revision:0,expected_state_revision:1,action:"validate" as const};
 const promise=f.client.invoke({kind:"settings",target,action},new AbortController().signal);
 const command=await pendingCommand(f);
 expect(timer.mock.calls.some(([,ms])=>ms===330000)).toBe(true);
 f.event({schema_version:1,type:"task-resources.failed",request_id:command.request_id,timestamp:command.timestamp,code:"revision_conflict"});await promise;timer.mockRestore();f.client.dispose();
});

it.each(["prepare_system", "prepare_style_preview"] as const)("accepts %s settlement after the original four-minute preparation lifetime", async kind => {
 vi.useFakeTimers();
 const f=fixture(),ref={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)};
 const sample={schema_version:1 as const,id:"scene-long-zh" as const,aspect:"16:9" as const};
 const action=kind==="prepare_system"?{kind,ref}:{kind,ref,sample};
 let completed=false;
 try {
  const pending=f.client.invoke({kind:"settings",target,action},new AbortController().signal).then(value=>{completed=true;return value;},error=>{completed=true;return error;});
  const command=await pendingCommand(f);
  await vi.advanceTimersByTimeAsync(245000);
  expect(completed).toBe(false);
  const value=kind==="prepare_system"?{kind:"system_preparation" as const,ref,state:"ready" as const,issues:[]}:{kind:"style_preview_preparation" as const,ref,sample,state:"ready" as const,issues:[]};
  f.event({schema_version:1,type:"task-resources.result",request_id:command.request_id,timestamp:command.timestamp,result:{kind:"settings",value}});
  expect(await pending).toEqual({kind:"settings",value});
 } finally {f.client.dispose();vi.useRealTimers();}
});

it("cancels protected preparation immediately while waiting for settlement",async()=>{
 vi.useFakeTimers();
 const f=fixture(),controller=new AbortController(),ref={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)};
 try {
  let completed=false;
  const pending=f.client.invoke({kind:"settings",target,action:{kind:"prepare_system",ref}},controller.signal).catch(error=>{completed=true;return error;});
  const command=await pendingCommand(f);
  await vi.advanceTimersByTimeAsync(245000);
  expect(completed).toBe(false);
  controller.abort();
  expect(await pending).toBeInstanceOf(Error);
  expect(f.commands.at(-1)).toMatchObject({type:"task-resources.cancel",request_id:command.request_id});
 } finally {f.client.dispose();vi.useRealTimers();}
});

it("retains protected preparation after cancellation or unknown reply and retries the exact original envelope",async()=>{
 const f=fixture(),controller=new AbortController(),ref={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)},action={kind:"prepare_system" as const,ref};
 const first=f.client.invoke({kind:"settings",target,action},controller.signal).catch(error=>error),original=await pendingCommand(f);
 controller.abort();expect(await first).toBeInstanceOf(Error);
 expect(f.commands[1]).toMatchObject({type:"task-resources.cancel",request_id:original.request_id});
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},new AbortController().signal)).toMatchObject({value:{action,running:false}});
 await expect(f.client.invoke({kind:"settings",target,action:{...action,ref:{...ref,id:"onepix.editorial"}}},new AbortController().signal)).rejects.toThrow("operation_conflict");
 const retry=f.client.invoke({kind:"settings",target,action:{kind:"retry"}},new AbortController().signal),second=await pendingCommand(f,3);
 expect(second).toMatchObject({operation_id:(original as any).operation_id,timestamp:original.timestamp,input:(original as any).input});
 f.event({schema_version:1,type:"task-resources.result",timestamp:original.timestamp,request_id:original.request_id,result:{kind:"settings",value:{kind:"system_preparation",ref,state:"ready",issues:[]}}});
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},new AbortController().signal)).toMatchObject({value:{running:true}});
 f.event({schema_version:1,type:"task-resources.result",timestamp:second.timestamp,request_id:second.request_id,result:{kind:"settings",value:{kind:"system_preparation",ref,state:"pending",issues:["Original outcome unknown"]}}});
 await retry;expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},new AbortController().signal)).toMatchObject({value:{action,running:false}});
 const final=f.client.invoke({kind:"settings",target,action:{kind:"retry"}},new AbortController().signal),third=await pendingCommand(f,4);
 f.event({schema_version:1,type:"task-resources.result",timestamp:third.timestamp,request_id:third.request_id,result:{kind:"settings",value:{kind:"system_preparation",ref,state:"ready",issues:[]}}});await final;
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},new AbortController().signal)).toMatchObject({value:{action:null,running:false}});expect(f.reader.select).not.toHaveBeenCalled();f.client.dispose();
});

it("keeps a local preview case on its original action after pending and clears it after verified completion",async()=>{
 const {settingsResourceActionSchema}=await import("@onepix/contracts");
 const sample={schema_version:1 as const,id:"scene-long-zh" as const,aspect:"16:9" as const},ref={kind:"style" as const,id:"preset",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)};
 const action=settingsResourceActionSchema.parse({kind:"prepare_style_preview",ref,sample});
 const f=fixture(),first=f.client.invoke({kind:"settings",target,action},new AbortController().signal),command=await pendingCommand(f);
 f.event({schema_version:1,type:"task-resources.result",timestamp:command.timestamp,request_id:command.request_id,result:{kind:"settings",value:{kind:"style_preview_preparation",ref,sample,state:"pending",issues:["Original renderer outcome unknown"]}}});await first;
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},new AbortController().signal)).toMatchObject({value:{action,running:false}});
 const retry=f.client.invoke({kind:"settings",target,action:{kind:"retry"}},new AbortController().signal),second=await pendingCommand(f,2);
 expect(second).toMatchObject({operation_id:(command as any).operation_id,timestamp:command.timestamp,input:(command as any).input});
 f.event({schema_version:1,type:"task-resources.result",timestamp:second.timestamp,request_id:second.request_id,result:{kind:"settings",value:{kind:"style_preview_preparation",ref,sample,state:"ready",issues:[]}}});await retry;
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},new AbortController().signal)).toMatchObject({value:{action:null}});f.client.dispose();
});

it("settles material results on their own durable operation without poisoning other settings pages",async()=>{
 const f=fixture(),operation_id=`material_operation_${"c".repeat(32)}`,action={kind:"material" as const,action:{kind:"create" as const,operation_id,name:"Note",description:"",text:"Local source"}},signal=new AbortController().signal;
 const saving=f.client.invoke({kind:"settings",target,action},signal).catch(error=>error),command=await pendingCommand(f);
 const version={scope:{kind:"global" as const},asset_id:"note",revision:1,digest:"c".repeat(64)};
 f.event({schema_version:1,type:"task-resources.result",timestamp:command.timestamp,request_id:command.request_id,result:{kind:"settings",value:{kind:"material",value:{kind:"saved",operation_id,version}}}});
 expect(await saving).toEqual({kind:"settings",value:{kind:"material",value:{kind:"saved",operation_id,version}}});
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},signal)).toMatchObject({value:{action:null,running:false}});
 const settings=f.client.invoke({kind:"settings",target,action:{kind:"save_collection",id:"knowledge.after_material",expected_revision:null,fields:{name:"After",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},description:"Available"}},signal),next=await pendingCommand(f,2);
 f.event({schema_version:1,type:"task-resources.failed",timestamp:next.timestamp,request_id:next.request_id,code:"revision_conflict"});expect(await settings).toMatchObject({kind:"error",code:"revision_conflict"});f.client.dispose();
});
it("leaves an unknown material operation to material recovery while keeping library mutations independent",async()=>{
 const f=fixture(),operation_id=`material_operation_${"d".repeat(32)}`,action={kind:"material" as const,action:{kind:"create" as const,operation_id,name:"Note",description:"",text:"Source"}},signal=new AbortController().signal;
 const first=f.client.invoke({kind:"settings",target,action},signal).catch(error=>error);await pendingCommand(f);f.disposed();expect(await first).toBeInstanceOf(Error);f.ready();
 expect(await f.client.invoke({kind:"settings",target,action:{kind:"pending"}},signal)).toMatchObject({value:{action:null,running:false}});
 const retry=f.client.invoke({kind:"settings",target,action},signal),command=await pendingCommand(f,2);expect(command).toMatchObject({input:{action}});
 f.event({schema_version:1,type:"task-resources.result",timestamp:command.timestamp,request_id:command.request_id,result:{kind:"settings",value:{kind:"material",value:{kind:"rejected",reason:"revision_conflict",applied:false}}}});expect(await retry).toMatchObject({value:{kind:"material",value:{kind:"rejected"}}});f.client.dispose();
});
