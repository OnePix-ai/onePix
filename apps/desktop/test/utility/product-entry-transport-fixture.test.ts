import {createServer} from "node:http";
import {mkdtemp,readFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {request} from "undici";
import {expect,it} from "vitest";
import {ProviderEndpointPolicy} from "../../../../packages/provider-adapters/src/http/endpoint-policy.js";
import {createProviderMediaHttpBoundary} from "@onepix/provider-adapters/node/utility-media-http-boundary";
import {createProductEntryTransportFixture} from "../../../../packages/node-engine/src/internal/utility/provider/product-entry-transport-fixture.js";
import {readProviderHttpTransportRequestExecutor} from "../../../../packages/provider-adapters/src/internal/provider-http-transport-test-seam.js";

it("does not activate outside unpackaged explicit external-capability E2E configuration",()=>{
 const base={executionMode:"development" as const,e2eTest:"1",externalCapabilities:true,origin:"http://127.0.0.1:12345",log:"/tmp/test-only-provider-route.jsonl"};
 expect(createProductEntryTransportFixture({...base,origin:undefined})).toBeUndefined();
 for(const change of [{executionMode:"packaged" as const},{e2eTest:undefined},{externalCapabilities:false}])expect(()=>createProductEntryTransportFixture({...base,...change})).toThrow("fixture_transport_forbidden");
 for(const origin of ["https://api.openai.com","http://localhost:12345","http://127.0.0.1:12345/path","http://user@127.0.0.1:12345","http://127.0.0.1:12345/?x=1"])expect(()=>createProductEntryTransportFixture({...base,origin})).toThrow("fixture_loopback_origin_required");
});
it("routes only the exact admitted image transport to an owned real response and rejects all other targets",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-entry-transport-")),received:unknown[]=[];
 const server=createServer(async(req,res)=>{const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));received.push({method:req.method,url:req.url,body:Buffer.concat(chunks).toString()});res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({data:[{b64_json:"actual controlled response bytes"}]}));});
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 try{
  const address=server.address();if(!address||typeof address==="string")throw Error("Original server missing");
  const fixture=createProductEntryTransportFixture({executionMode:"development",e2eTest:"1",externalCapabilities:true,origin:`http://127.0.0.1:${address.port}`,log:join(root,"route.jsonl")})!;
  const options=fixture.transportOptions({}),execute=readProviderHttpTransportRequestExecutor(options)!;
  expect(execute).not.toBe(request);expect(await fixture.lookup("api.openai.com")).toEqual([{address:"93.184.216.34",family:4}]);await expect(fixture.lookup("example.com")).rejects.toThrow("fixture_provider_host_denied");
  const response=await execute(new URL("https://api.openai.com/v1/images/generations"),{method:"POST",body:'{"prompt":"Original scene"}'});
  expect(response.statusCode).toBe(200);expect(await response.body.json()).toEqual({data:[{b64_json:"actual controlled response bytes"}]});expect(received).toEqual([{method:"POST",url:"/v1/images/generations",body:'{"prompt":"Original scene"}'}]);
  for(const [url,method] of [["http://api.openai.com/v1/images/generations","POST"],["https://api.openai.com:444/v1/images/generations","POST"],["https://api.openai.com/v1/images/generations?x=1","POST"],["https://api.openai.com/v1/images/edits","POST"],["https://example.com/v1/images/generations","POST"],["https://api.openai.com/v1/images/generations","GET"]] as const)await expect(execute(new URL(url),{method})).rejects.toThrow("fixture_provider_request_denied");
  expect(received).toHaveLength(1);
  const transport=createProviderMediaHttpBoundary().createTransport(fixture.transportOptions({credentialResolver:{resolve:async()=>{throw Error("No credential required in this transport-only test");}},endpointPolicy:new ProviderEndpointPolicy({lookup:fixture.lookup})}));
  const actual=await transport.request({origin:"https://api.openai.com",path:"/v1/images/generations",method:"POST",headers:{},json:{prompt:"Through actual media boundary"},operation:"non-idempotent-submit",proxy:null,deadline_at_ms:Date.now()+10000,limits:{connect_timeout_ms:1000,first_byte_timeout_ms:1000,idle_timeout_ms:1000,total_timeout_ms:10000}},new AbortController().signal);
  expect(actual.status).toBe(200);expect(JSON.parse(Buffer.from(actual.body).toString())).toEqual({data:[{b64_json:"actual controlled response bytes"}]});expect(received).toHaveLength(2);
  expect(await readFile(join(root,"route.jsonl"),"utf8")).toContain('"public_network_or_tls_proven":false');
 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
