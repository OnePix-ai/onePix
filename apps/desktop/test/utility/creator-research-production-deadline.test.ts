import { EventEmitter } from "node:events";
import { expect,it,vi } from "vitest";
import { CreatorResearchHost } from "../../src/main/creator-research-host.js";
import { BrowserResearchBridgeHost } from "../../src/main/browser-research-bridge-host.js";
class Port extends EventEmitter{peer?:Port;messages:unknown[]=[];start(){}close(){this.emit("close");}postMessage(data:unknown){this.messages.push(data);this.peer?.emit("message",{data});}}
it("production assembly keeps original research alive beyond 30 seconds and Main ends it at the admitted deadline",async()=>{
 const {createDesktopBrowserResearchClient}=await import("../../src/utility/agent/browser-research-assembly.js");
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-09-27T00:00:00Z"));
 const request={schema_version:1 as const,task_session_id:`task_session_${"a".repeat(26)}`,action_event_id:"action",command:{id:"browser.open" as const,version:"1.0.0" as const},input:{schema_version:1,url:"https://example.com/"}};
 const owner={request,grant_id:`research_grant_${"a".repeat(64)}`,operation_id:"b".repeat(64),input_digest:"c".repeat(64),task_session_id:request.task_session_id,work_id:"work",scope:"global",owner:{kind:"initialization",operation_id:"original",identity_digest:"d".repeat(64)},request_digest:"e".repeat(64),model_digest:"f".repeat(64),resource_digest:"0".repeat(64),created_at:new Date().toISOString(),action_event_id:"action",authorization:{schema_version:1,allowed_actions:["browser.open"],connectors:[],network_policy:"public_only",budget:{max_operations:8,max_network_requests:32,max_bytes:10000,max_time_ms:600000,cost_policy:{kind:"bounded",max_cost_microunits:0}}}};
 let operationSignal:AbortSignal|undefined,deadline="",physicalCalls=0;
 const host=new CreatorResearchHost({clock:{now:()=>new Date()},authority:{resolve:async()=>owner} as any,store:{finish:async(_grant:any,_operation:any,outcome:any)=>outcome,get:async()=>undefined,reserve:async(_grant:any,_action:any,admit:()=>Promise<void>,timeout:number)=>{await admit();deadline=new Date(Date.now()+timeout).toISOString();return{created:true,reservation:{deadline}};}} as any,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{physicalCalls++;operationSignal=context.signal;context.markDispatched();return new Promise(()=>{});}}});
 const left=new Port(),right=new Port();left.peer=right;right.peer=left;
 const bridge=new BrowserResearchBridgeHost({dispose(){}} as any,host);bridge.attach(right);
 const client=createDesktopBrowserResearchClient();client.attach({schema_version:1,type:"browser.research.bridge",request_id:`browser_bridge_${"a".repeat(26)}`,timestamp:new Date().toISOString()},left);
 try{
  let done=false;const result=client.creator(request,"dispatch",new AbortController().signal).then(value=>{done=true;return value;});
  await vi.advanceTimersByTimeAsync(30001);expect(operationSignal?.aborted).toBe(false);expect(done).toBe(false);expect(Date.parse(deadline)-Date.now()).toBe(269999);
  await vi.advanceTimersByTimeAsync(269999);expect(operationSignal?.aborted).toBe(true);expect(done).toBe(true);expect(await result).toMatchObject({status:"unknown"});
  expect(left.messages.some(value=>(value as any).type==="cancel")).toBe(false);
  for(let n=1;n<32;n++){const pending=client.creator(request,"dispatch",new AbortController().signal);await vi.advanceTimersByTimeAsync(300000);expect(await pending).toMatchObject({status:"unknown"});}
  const refused=client.creator(request,"dispatch",new AbortController().signal);await vi.advanceTimersByTimeAsync(300000);expect(await refused).toMatchObject({status:"failed"});expect(physicalCalls).toBe(32);
 }finally{client.dispose();bridge.dispose();vi.useRealTimers();}
});
