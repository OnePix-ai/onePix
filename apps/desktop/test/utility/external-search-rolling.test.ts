import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { ExternalSearchBridgeClient } from "../../src/utility/agent/external-search-client.js";
import { ExternalSearchBridgeHost } from "../../src/main/external-search-bridge-host.js";
class Port extends EventEmitter {
 peer?:Port;messages:unknown[]=[];closed=false;
 start(){} close(){this.closed=true;this.emit("close");}
 postMessage(data:unknown){this.messages.push(data);this.peer?.emit("message",{data});}
}
const request={schema_version:1 as const,max_results:1,query:"Evidence",safe_search:"strict" as const};
const result={schema_version:1 as const,fetched_at:"2026-09-23T00:00:00.000Z",page_digest:"a".repeat(64),provider_id:"exa",query:"Evidence",results:[]};
it("keeps search and availability usable beyond 256 calls without replaying old transport effects",async()=>{
 const left=new Port(),right=new Port();left.peer=right;right.peer=left;let calls=0;
 const host=new ExternalSearchBridgeHost({async availableConnectors(){return ["exa"];},async search(){calls++;return result;}});host.attach(right);
 let n=0;const client=new ExternalSearchBridgeClient({nextRequestId:()=>`search_${(++n).toString(16).padStart(32,"0")}`,timeoutMs:1000});
 client.attach({request_id:`search_bridge_${"a".repeat(26)}`,schema_version:1,timestamp:result.fetched_at,type:"external.search.bridge"},left);
 try {
  for(let n=0;n<300;n++){await expect(client.available()).resolves.toEqual(["exa"]);await expect(client.search(request,new AbortController().signal)).resolves.toEqual(result);}
  expect(calls).toBe(300);left.postMessage(left.messages[1]);expect(calls).toBe(300);expect(right.closed).toBe(true);
 }finally{client.dispose();host.dispose();}
});
it("counts cancelled but still running search work against its 16-operation bound",()=>{
 const port=new Port();let calls=0;const host=new ExternalSearchBridgeHost({async availableConnectors(){return [];},search(){calls++;return new Promise(()=>{});}});host.attach(port);
 for(let n=1;n<=17;n++){const request_id=`search_${n.toString(16).padStart(32,"0")}`;port.emit("message",{data:{request_id,sequence:n,schema_version:1,request}});port.emit("message",{data:{request_id,sequence:n,schema_version:1,type:"cancel"}});}
 expect(calls).toBe(16);expect(port.closed).toBe(true);host.dispose();
});
