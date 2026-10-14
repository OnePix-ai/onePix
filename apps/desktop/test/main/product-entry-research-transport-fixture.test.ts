import {expect,it,vi} from "vitest";
import {createProductEntryResearchFetch,createProductEntryBrowserForward} from "../../src/main/product-entry-research-transport-fixture.js";
import {ExternalSearchFetchTransport} from "../../src/main/external-search-fetch-transport.js";

it("keeps the exact research transport substitution disabled outside the explicit unpackaged E2E boundary",()=>{
 const input={isPackaged:false,e2eTest:"1",origin:"http://127.0.0.1:23456",record:(_value:unknown)=>{}};
 expect(createProductEntryResearchFetch({...input,origin:undefined})).toBeUndefined();
 for(const patch of [{isPackaged:true},{e2eTest:undefined}])expect(()=>createProductEntryResearchFetch({...input,...patch})).toThrow("fixture_research_transport_forbidden");
 for(const origin of ["https://example.com","http://localhost:1234","http://127.0.0.1:1234/path","http://u@127.0.0.1:1234/","http://127.0.0.1:1234/?q=1"])expect(()=>createProductEntryResearchFetch({...input,origin})).toThrow("fixture_research_origin_required");
});

it("uses the fixture in the actual search fetch channel while retaining response byte consumption",async()=>{
 const received:unknown[]=[],consumed:number[]=[];
 vi.stubGlobal("fetch",()=>{throw Error("Any unsubstituted network is forbidden");});
 try{
  const body='{"results":[]}',original:typeof fetch=async(url,options)=>{received.push({url:String(url),method:options?.method,redirect:options?.redirect,signal:options?.signal instanceof AbortSignal});return new Response(body,{status:200});};
  const substituted=createProductEntryResearchFetch({isPackaged:false,e2eTest:"1",origin:"http://127.0.0.1:23456",record:()=>{}},original)!;
  const transport=new ExternalSearchFetchTransport(substituted);
  const result=await transport.request({url:"https://api.tavily.com/search",method:"POST",headers:{},body:{query:"source"}},new AbortController().signal,async bytes=>{consumed.push(bytes);});
  expect(result).toEqual({status:200,body:{results:[]}});expect(consumed).toEqual([Buffer.byteLength(body)]);
  expect(received).toEqual([{url:"http://127.0.0.1:23456/search",method:"POST",redirect:"error",signal:true}]);
 }finally{vi.unstubAllGlobals();}
});

it("forwards only the original exact Tavily POST body and signal, with no public fallback",async()=>{
 const issued:{url:string;init:RequestInit|undefined}[]=[],records:unknown[]=[],controller=new AbortController();
 const original:typeof fetch=async(target,init)=>{issued.push({url:String(target),init});return new Response('{"results":[]}',{status:200});};
 const substituted=createProductEntryResearchFetch({isPackaged:false,e2eTest:"1",origin:"http://127.0.0.1:23456",record:value=>records.push(value)},original)!;
 const body='{"query":"Original source"}',headers={authorization:"Bearer synthetic-fixture-only"};
 const response=await substituted("https://api.tavily.com/search",{method:"POST",body,headers,signal:controller.signal,redirect:"error"});
 expect(await response.text()).toBe('{"results":[]}');expect(issued).toEqual([{url:"http://127.0.0.1:23456/search",init:{method:"POST",body,headers,signal:controller.signal,redirect:"error"}}]);
 for(const [url,method] of [["http://api.tavily.com/search","POST"],["https://api.tavily.com:444/search","POST"],["https://api.tavily.com/search?q=1","POST"],["https://api.tavily.com/search#x","POST"],["https://u@api.tavily.com/search","POST"],["https://api.tavily.com/other","POST"],["https://example.com/search","POST"],["https://api.tavily.com/search","GET"]])await expect(substituted(url!,{method:method!})).rejects.toThrow("fixture_research_request_denied");
 expect(issued).toHaveLength(1);expect(records).toEqual([{event:"controlled-search-transport",target:"https://api.tavily.com/search",owned_origin:"http://127.0.0.1:23456",public_network_or_tls_proven:false}]);
 expect(JSON.stringify(records)).not.toContain("synthetic");
});

it("allows only exact controlled browser GET paths with no alternate transport or nonfixture activation",async()=>{
 const input={isPackaged:false,e2eTest:"1",origin:"http://127.0.0.1:23456",record:()=>{}};
 expect(createProductEntryBrowserForward({...input,origin:undefined})).toBeUndefined();
 for(const patch of [{isPackaged:true},{e2eTest:undefined}])expect(()=>createProductEntryBrowserForward({...input,...patch})).toThrow("fixture_research_transport_forbidden");
 const calls:unknown[]=[],fetcher:typeof fetch=async(target,init)=>{calls.push({target:String(target),signal:init?.signal});return new Response("source");};
 const forward=createProductEntryBrowserForward(input,fetcher)!;
 for(const url of ["http://entry-source.onepix.test/entry","https://entry-source.onepix.test:444/entry","https://entry-source.onepix.test/entry?q=1","https://entry-source.onepix.test/entry#x","https://other.test/entry","https://127.0.0.1/entry","https://entry-source.onepix.test/other"])await expect(forward(undefined,new Request(url))).rejects.toThrow("fixture_browser_request_denied");
 await expect(forward(undefined,new Request("https://entry-source.onepix.test/entry",{method:"POST"}))).rejects.toThrow("fixture_browser_request_denied");
 expect(calls).toHaveLength(0);
 const controller=new AbortController(),request=new Request("https://entry-source.onepix.test/brand.png",{signal:controller.signal});
 expect(await (await forward(undefined,request)).text()).toBe("source");expect(calls).toEqual([{target:"http://127.0.0.1:23456/brand.png",signal:request.signal}]);
});

it("keeps the original bounded response stream and cancellation signal on browser forwarding",async()=>{
 const input={isPackaged:false,e2eTest:"1",origin:"http://127.0.0.1:23456",record:()=>{}};
 const forward=createProductEntryBrowserForward(input,async()=>new Response(new Uint8Array(1024*1024+1)))!;
 await expect((await forward(undefined,new Request("https://entry-source.onepix.test/brand.png"))).arrayBuffer()).rejects.toThrow("fixture_browser_response_limit");
 const controller=new AbortController();controller.abort();
 const original:typeof fetch=async(_target,options)=>{options?.signal?.throwIfAborted();throw Error("Unexpected network");};
 const cancelled=createProductEntryBrowserForward(input,original)!;
 await expect(cancelled(undefined,new Request("https://entry-source.onepix.test/entry",{signal:controller.signal}))).rejects.toMatchObject({name:"AbortError"});
 for(const origin of ["https://example.com","http://localhost:1234","http://127.0.0.1:1234/path"])expect(()=>createProductEntryBrowserForward({...input,origin})).toThrow("fixture_research_origin_required");
});
