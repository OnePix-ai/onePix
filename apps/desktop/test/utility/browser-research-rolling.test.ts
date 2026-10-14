import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { BrowserResearchBridgeClient } from "../../src/utility/agent/browser-research-client.js";
import { BrowserResearchBridgeHost, type BrowserResearchService } from "../../src/main/browser-research-bridge-host.js";
class Port extends EventEmitter {
  peer?: Port; messages: unknown[] = []; closed = false;
  start() {}
  close() { this.closed = true; this.emit("close"); }
  postMessage(data: unknown) { this.messages.push(data); this.peer?.emit("message", { data }); }
}
const snapshot = { canonical_url:"https://example.com/",content_digest:"a".repeat(64),links:[],page_id:`page_${"a".repeat(32)}`,retrieved_at:"2026-09-23T00:00:00.000Z",schema_version:1 as const,text:"Evidence",title:"Example" };
function setup() {
  const left = new Port(), right = new Port();left.peer=right;right.peer=left;
  let reads=0;
  const service:BrowserResearchService={async open(){return snapshot;},async read(){reads++;return snapshot;},async follow(){return snapshot;},async find(){return {matches:[],page_id:snapshot.page_id,query:"a",schema_version:1};},async close(){return {closed:true};},dispose(){}};
  const host=new BrowserResearchBridgeHost(service);host.attach(right);
  let n=0;
  const client=new BrowserResearchBridgeClient({nextRequestId:()=>`browser_${(++n).toString(16).padStart(32,"0")}`,timeoutMs:1000});
  client.attach({request_id:`browser_bridge_${"a".repeat(26)}`,schema_version:1,timestamp:snapshot.retrieved_at,type:"browser.research.bridge"},left);
  return {client,host,left,right,reads:()=>reads};
}
it("continues beyond 256 completed requests and rejects replay of an expired transport request",async()=>{
  const fixture=setup();
  try {
    for(let i=0;i<300;i++) await expect(fixture.client.read({page_id:snapshot.page_id,schema_version:1},new AbortController().signal)).resolves.toEqual(snapshot);
    expect(fixture.client.pendingCount).toBe(0);expect(fixture.reads()).toBe(300);
    fixture.left.postMessage(fixture.left.messages[0]);
    expect(fixture.reads()).toBe(300);expect(fixture.right.closed).toBe(true);
  } finally {fixture.client.dispose();fixture.host.dispose();}
});
it("does not let a late reply or cancellation target a reused correlation ID",async()=>{
  const left=new Port(),right=new Port();left.peer=right;right.peer=left;
  let finishFirst!:(value:typeof snapshot)=>void;let finishSecond!:(value:typeof snapshot)=>void;
  const signals:AbortSignal[]=[];
  const service:BrowserResearchService={async open(){return snapshot;},read(_request,signal){signals.push(signal);return new Promise(resolve=>{if(signals.length===1)finishFirst=resolve;else finishSecond=resolve;});},async follow(){return snapshot;},async find(){return {matches:[],page_id:snapshot.page_id,query:"a",schema_version:1};},async close(){return {closed:true};},dispose(){}};
  const host=new BrowserResearchBridgeHost(service);host.attach(right);
  const client=new BrowserResearchBridgeClient({nextRequestId:()=>`browser_${"a".repeat(32)}`,timeoutMs:1000});
  client.attach({request_id:`browser_bridge_${"a".repeat(26)}`,schema_version:1,timestamp:snapshot.retrieved_at,type:"browser.research.bridge"},left);
  try {
    const abort=new AbortController();const first=client.read({page_id:snapshot.page_id,schema_version:1},abort.signal);abort.abort();await expect(first).rejects.toThrow();
    const second=client.read({page_id:snapshot.page_id,schema_version:1},new AbortController().signal);
    left.postMessage({request_id:`browser_${"a".repeat(32)}`,sequence:1,schema_version:1,type:"cancel"});
    right.postMessage({request_id:`browser_${"a".repeat(32)}`,sequence:1,schema_version:1,operation:"read",status:"completed",result:{...snapshot,text:"stale"}});
    expect(signals[0]!.aborted).toBe(true);expect(signals[1]!.aborted).toBe(false);expect(client.pendingCount).toBe(1);
    finishFirst({...snapshot,text:"late"});await Promise.resolve();expect(client.pendingCount).toBe(1);
    finishSecond(snapshot);await expect(second).resolves.toEqual(snapshot);
  } finally {client.dispose();host.dispose();}
});
it("sends a sequence-bound cancellation when the client deadline expires",async()=>{
  const port=new Port();let timeout!:()=>void;
  const client=new BrowserResearchBridgeClient({nextRequestId:()=>`browser_${"a".repeat(32)}`,timeoutMs:1000,timer:{setTimeout(callback){timeout=callback;return 1;},clearTimeout(){}}});
  client.attach({request_id:`browser_bridge_${"a".repeat(26)}`,schema_version:1,timestamp:snapshot.retrieved_at,type:"browser.research.bridge"},port);
  const request=client.read({page_id:snapshot.page_id,schema_version:1},new AbortController().signal);timeout();
  await expect(request).rejects.toThrow("timed out");
  expect(port.messages.at(-1)).toEqual({request_id:`browser_${"a".repeat(32)}`,sequence:1,schema_version:1,type:"cancel"});
  client.dispose();
});
it("bounds still-running operations even when their callers repeatedly cancel",async()=>{
  const port=new Port();let running=0;
  const service:BrowserResearchService={async open(){return snapshot;},read(){running++;return new Promise(()=>{});},async follow(){return snapshot;},async find(){return {matches:[],page_id:snapshot.page_id,query:"a",schema_version:1};},async close(){return {closed:true};},dispose(){}};
  const host=new BrowserResearchBridgeHost(service);host.attach(port);
  for(let n=1;n<=33;n++){
    const request_id=`browser_${n.toString(16).padStart(32,"0")}`;
    port.emit("message",{data:{request_id,sequence:n,schema_version:1,operation:{type:"read",request:{page_id:snapshot.page_id,schema_version:1}}}});
    port.emit("message",{data:{request_id,sequence:n,schema_version:1,type:"cancel"}});
  }
  expect(running).toBe(32);expect(port.closed).toBe(true);host.dispose();
});

it("routes creator dispatch and read-only lookup through separate durable authority on the rolling bridge",async()=>{
 const left=new Port(),right=new Port();left.peer=right;right.peer=left;let dispatch=0,lookups=0;
 const fixture=setup();fixture.client.dispose();fixture.host.dispose();
 const service:BrowserResearchService={async open(){throw Error("creator is not planning");},async read(){throw Error("creator is not planning");},async follow(){throw Error("creator is not planning");},async find(){throw Error("creator is not planning");},async close(){return {closed:true};},dispose(){}};
 const result={status:"succeeded" as const,output:{text:"Original receipt"}};
 const host=new BrowserResearchBridgeHost(service,{execute:async()=>{dispatch++;return result;},lookup:async()=>{lookups++;return result;}});host.attach(right);
 let n=0;const client=new BrowserResearchBridgeClient({nextRequestId:()=>`browser_${(++n).toString(16).padStart(32,"0")}`,timeoutMs:1000});client.attach({request_id:`browser_bridge_${"a".repeat(26)}`,schema_version:1,timestamp:snapshot.retrieved_at,type:"browser.research.bridge"},left);
 const request={schema_version:1 as const,task_session_id:`task_session_${"a".repeat(26)}`,action_event_id:"original-action",command:{id:"browser.open" as const,version:"1.0.0" as const},input:{schema_version:1,url:"https://example.com/"}};
 try{expect(await client.creator(request,"dispatch",new AbortController().signal)).toEqual(result);expect(await client.creator(request,"lookup",new AbortController().signal)).toEqual(result);expect({dispatch,lookups}).toEqual({dispatch:1,lookups:1});}finally{client.dispose();host.dispose();}
});
