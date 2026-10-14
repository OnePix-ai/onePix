/** Explicit local evidence transport; the production search parser and accounting remain in use. */
export function createProductEntryResearchFetch(input:{
 readonly isPackaged:boolean;
 readonly e2eTest:string|undefined;
 readonly origin:string|undefined;
 readonly record:(value:unknown)=>void;
},original:typeof fetch=fetch):typeof fetch|undefined{
 if(input.origin===undefined)return undefined;
 if(input.isPackaged||input.e2eTest!=="1")throw Error("fixture_research_transport_forbidden");
 let origin:URL;
 try{origin=new URL(input.origin);}catch{throw Error("fixture_research_origin_required");}
 if(origin.protocol!=="http:"||origin.hostname!=="127.0.0.1"||!origin.port||origin.pathname!=="/"||origin.search||origin.hash||origin.username||origin.password)throw Error("fixture_research_origin_required");
 return async(target,options)=>{
  if(!(typeof target==="string"||target instanceof URL))throw Error("fixture_research_request_denied");
  const url=new URL(target);
  if(url.protocol!=="https:"||url.hostname!=="api.tavily.com"||url.port||url.pathname!=="/search"||url.search||url.hash||url.username||url.password||options?.method!=="POST")throw Error("fixture_research_request_denied");
  input.record({event:"controlled-search-transport",target:url.href,owned_origin:origin.origin,public_network_or_tls_proven:false});
  return original(new URL("/search",origin),{...options,redirect:"error"});
 };
}

/** Use the production browser's accounting protocol handler; substitute only its external forward call. */
export function createProductEntryBrowserForward(
 input:Parameters<typeof createProductEntryResearchFetch>[0],
 original:typeof fetch=fetch,
):((isolated:unknown,request:Request)=>Promise<Response>)|undefined{
 if(input.origin===undefined)return undefined;
 if(input.isPackaged||input.e2eTest!=="1")throw Error("fixture_research_transport_forbidden");
 let origin:URL;
 try{origin=new URL(input.origin);}catch{throw Error("fixture_research_origin_required");}
 if(origin.protocol!=="http:"||origin.hostname!=="127.0.0.1"||!origin.port||origin.pathname!=="/"||origin.search||origin.hash||origin.username||origin.password)throw Error("fixture_research_origin_required");
 return async(_isolated,request)=>{
  const url=new URL(request.url);
  if(url.protocol!=="https:"||url.hostname!=="entry-source.onepix.test"||url.port||url.username||url.password||url.search||url.hash||request.method!=="GET"||!["/entry","/brand.png"].includes(url.pathname))throw Error("fixture_browser_request_denied");
  input.record({event:"controlled-browser-forward",target:url.href,owned_origin:origin.origin,public_network_or_tls_proven:false});
  const response=await original(new URL(url.pathname,origin),{method:"GET",headers:request.headers,signal:request.signal,redirect:"error"});
  let bytes=0;
  const body=response.body?.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({transform(chunk,controller){bytes+=chunk.byteLength;if(bytes>1024*1024)throw Error("fixture_browser_response_limit");controller.enqueue(chunk);}}))??null;
  return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
 };
}
