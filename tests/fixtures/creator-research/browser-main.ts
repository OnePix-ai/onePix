import { app, BrowserWindow, session } from "electron";
import { createServer } from "node:http";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { CreatorResearchBrowser } from "../../../apps/desktop/src/main/creator-research-browser.js";
import { CommittedResearchResult } from "../../../apps/desktop/src/main/creator-research-host.js";
import { ElectronResearchBrowserPageFactory } from "../../../apps/desktop/src/main/electron-browser-research-page.js";
import type { CreatorResearchBrowserContext } from "../../../apps/desktop/src/main/creator-research-host.js";
const report=process.env.ONEPIX_RESEARCH_REPORT!;
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6c1QAAAAASUVORK5CYII=","base64");
const html=`<!doctype html><title>Controlled dynamic research</title><h1>Public fixture</h1><style>body{min-height:1600px}</style>
<form role="search" method="get" action="/"><input type="search" name="q" aria-label="Search" oninput="document.getElementById('filter-state').textContent='Query '+this.value"><button type="submit">Search</button><select name="filter" aria-label="Filter" onchange="document.getElementById('filter-state').textContent='Filter '+this.value"><option value="all">All</option><option value="recent">Recent</option></select></form><p id="filter-state">Initial filter</p>
<button aria-expanded="false" aria-controls="details" onclick="this.setAttribute('aria-expanded','true');document.getElementById('details').textContent='Expanded research evidence'">Expand evidence</button><p id="details">Collapsed</p>
<a href="/asset.png">Download source image</a><a href="/next">Next source</a><canvas id="chart" width="80" height="40" aria-label="Research chart" onclick="this.dataset.clicks=String(Number(this.dataset.clicks||0)+1);document.getElementById('coords').textContent='Canvas local '+event.offsetX+','+event.offsetY;fetch('/purchase?hidden=1').catch(()=>{})"></canvas><p id="coords">Canvas untouched</p>
<a href="/next" aria-label="Chart link"><canvas id="link-chart" width="80" height="40" aria-label="Linked chart" onclick="recordCanvas(event,'link')"></canvas></a>
<button aria-expanded="false" aria-controls="details" aria-label="Chart expansion"><canvas id="expand-chart" width="80" height="40" aria-label="Expandable chart" onclick="recordCanvas(event,'expand')"></canvas></button>
<canvas id="role-chart" role="button" aria-expanded="false" aria-controls="details" width="80" height="40" aria-label="Role chart" onclick="recordCanvas(event,'role')"></canvas><p id="nested-coords">Nested canvases untouched</p>
<script>function recordCanvas(event,label){event.currentTarget.dataset.clicks=String(Number(event.currentTarget.dataset.clicks||0)+1);document.getElementById('nested-coords').textContent=label+' '+event.offsetX+','+event.offsetY;fetch('/purchase?'+label+'=immediate').catch(()=>{});setTimeout(()=>fetch('/purchase?'+label+'=delayed').catch(()=>{}),50)}</script>
<form method="post" action="/purchase"><input type="file"><button>Buy</button></form>`;
const loginHtml='<h1>Login handoff</h1><form id="login"><input type="password" value="fixture-private-password"><button type="button" id="finish" onclick="document.getElementById(\'login\').remove();document.getElementById(\'login-state\').textContent=\'User completed login\'">Complete login</button></form><p id="login-state">Waiting</p>';
const networkHtml='<h1>Network boundary fixture</h1><img src="https://127.0.0.1/private.png"><a href="/redirect.png">Redirected image</a><a href="/partial.png">Partial image</a><a href="/large.png">Large image</a><a href="/asset.png">Digest image</a>';
let gets=0,writes=0,forbiddenRequests=0;const server=createServer((req,res)=>{if(req.url?.startsWith("/purchase"))forbiddenRequests++;if(req.method!=="GET"){writes++;res.writeHead(405).end();return;}if(req.url==="/login"){res.writeHead(200,{"content-type":"text/html"});res.end(loginHtml);return;}
 if(req.url==="/network"){res.writeHead(200,{"content-type":"text/html"});res.end(networkHtml);return;}
 if(req.url==="/redirect.png"){res.writeHead(302,{location:"https://127.0.0.1/private.png"});res.end();return;}
 if(req.url==="/partial.png"){res.writeHead(200,{"content-type":"image/png","content-length":200});res.write(png.subarray(0,20));setTimeout(()=>res.destroy(),20);return;}
 if(req.url==="/large.png"){res.writeHead(200,{"content-type":"image/png"});res.end(Buffer.alloc(1024));return;}
 if(req.url==="/asset.png"){gets++;res.writeHead(200,{"content-type":"image/png","content-length":png.length});res.end(png);}else{res.writeHead(200,{"content-type":"text/html"});res.end(req.url==="/next"?'<h1>Next source evidence</h1><a href="/">Back home</a>':html);}});
let browser:CreatorResearchBrowser|undefined;let lastStep="start";
async function run(){
 await app.whenReady();server.listen(0,"127.0.0.1");await once(server,"listening");const address=server.address();assert(address&&typeof address==="object");
 const windows:BrowserWindow[]=[];let loginShows=0,loginHides=0;
 const factory=new ElectronResearchBrowserPageFactory({createView:options=>{const window=new BrowserWindow({width:800,height:600,show:false,webPreferences:options.webPreferences as any});windows.push(window);
  let loginScheduled=false;
  return {webContents:window.webContents,isDestroyed:()=>window.isDestroyed(),setTitle:(title:string)=>window.setTitle(title),focus:()=>window.focus(),show(){window.show();if(window.webContents.getURL().endsWith("/login")&&!loginScheduled){loginShows++;loginScheduled=true;setTimeout(()=>{void (async()=>{const point=await window.webContents.executeJavaScript('(()=>{const r=document.getElementById("finish").getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()');window.focus();window.webContents.sendInputEvent({type:"mouseDown",...point,button:"left",clickCount:1});window.webContents.sendInputEvent({type:"mouseUp",...point,button:"left",clickCount:1});})();},100);}},hide(){if(window.webContents.getURL().endsWith("/login"))loginHides++;window.hide();}} as any;},sessionFromPartition:(partition,options)=>session.fromPartition(partition,options) as any,
 // Explicit isolated test forwarder underneath the same production controlled
 // session protocol stream. It cannot reach anything except this HTTP fixture.
 forwardRequest:async(_session,request)=>{
  const url=new URL(request.url);if(url.hostname!=="fixture.example")return new Response("Denied",{status:403});
  return fetch(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`,{method:request.method,redirect:"manual"});
 }
 });
 let n=0,byteLimit=16*1024*1024;const committed:{bytes:number;source:unknown}[]=[],usage={network_requests:0,bytes:0};
 browser=new CreatorResearchBrowser({clock:{now:()=>new Date()},ids:{nextPageId:()=>`page_${(++n).toString(16).padStart(32,"0")}`,nextPartitionId:()=>`onepix-research-fixture-${n}`},pages:factory,resolver:{resolve:async host=>{assert.equal(host,"fixture.example");return [{address:"93.184.216.34",family:4}];}},commit:async(_context,bytes,source)=>{assert(bytes.length>0);committed.push({bytes:bytes.length,source});return {fixture_committed:true,sha256:source.content_digest};}});
 const perform=async(tool:string,input:unknown,grant="original-grant")=>browser!.perform({owner:{request:{command:{id:tool,version:"1.0.0"},input},work_id:"work",scope:"global",task_session_id:`task_session_${"a".repeat(26)}`} as any,grant_id:grant,signal:AbortSignal.timeout(20000),deadline:new Date(Date.now()+20000).toISOString(),consume:async delta=>{usage.network_requests+=delta.network_requests;usage.bytes+=delta.bytes;if(usage.network_requests>128||usage.bytes>byteLimit)throw Error("fixture_budget_exhausted");},revalidate:async()=>{},markDispatched(){}} satisfies CreatorResearchBrowserContext) as Promise<any>;
 const first=await perform("browser.open",{schema_version:1,url:"https://fixture.example/"});assert(first.page.text.includes("Collapsed"));
 const expand=first.elements.find((e:any)=>e.name==="Expand evidence");assert(expand);
 const expanded=await perform("browser.click",{schema_version:1,observed:first.observed,target:{kind:"element",element_id:expand.element_id}});assert(expanded.page.text.includes("Expanded research evidence"));
 await assert.rejects(perform("browser.click",{schema_version:1,observed:first.observed,target:{kind:"point",x:20,y:20}}),/stale_observation/);
 const fresh=await perform("browser.read",{schema_version:1,observed:first.observed});
 await assert.rejects(perform("browser.read",{schema_version:1,observed:fresh.observed},"other-grant"),/owner_mismatch/);
 const shot=await perform("browser.screenshot",{schema_version:1,observed:fresh.observed});assert(shot instanceof CommittedResearchResult);const shotOutput=shot.output as any;assert(committed[0]!.bytes>100);
 const observed=shotOutput.observation;const link=observed.elements.find((e:any)=>e.name==="Download source image");
 const download=await perform("browser.download",{schema_version:1,observed:observed.observed,element_id:link.element_id});assert(download instanceof CommittedResearchResult);assert.equal(gets,1);assert.equal(committed[1]!.bytes,png.length);
 const afterDownload=(download.output as any).observation;
 const rect=await windows[0]!.webContents.executeJavaScript('(()=>{const r=document.getElementById("chart").getBoundingClientRect();return {x:r.x,y:r.y}})()');
 const canvasPoint={kind:"point",x:Math.round(rect.x+17),y:Math.round(rect.y+11)};
 const canvas=await perform("browser.click",{schema_version:1,observed:afterDownload.observed,target:canvasPoint});
 assert(canvas.page.text.includes("Canvas local 17,11"),JSON.stringify(canvas));
 assert.equal(forbiddenRequests,0);
 windows[0]!.setSize(900,650);await new Promise(resolve=>setTimeout(resolve,100));
 await assert.rejects(perform("browser.click",{schema_version:1,observed:canvas.observed,target:canvasPoint}),/stale_observation|Script failed to execute/);
 assert.equal(await windows[0]!.webContents.executeJavaScript('document.getElementById("chart").dataset.clicks'),"1");
 const resized=await perform("browser.read",{schema_version:1,observed:canvas.observed});assert.equal(resized.viewport.width,900);
 const buy=resized.elements.find((e:any)=>e.name==="Buy");assert.equal(buy.research_action,"human_only");
 const human=await perform("browser.click",{schema_version:1,observed:resized.observed,target:{kind:"element",element_id:buy.element_id}});assert.equal(human.status,"human_required");
 lastStep="persistent canvas network block";await windows[0]!.webContents.executeJavaScript("fetch('/purchase?later=1').catch(()=>null)");assert.equal(forbiddenRequests,0);
 const explicitNext=human.observation.elements.find((e:any)=>e.name==="Next source");
 lastStep="explicit navigation after canvas";const navigated=await perform("browser.follow",{schema_version:1,observed:human.observation.observed,element_id:explicitNext.element_id});assert(navigated.page.text.includes("Next source evidence"));
 assert.equal(writes,0);assert(usage.network_requests>0);assert(usage.bytes>=png.length+committed[0]!.bytes+Buffer.byteLength(html));
 const verifyNestedCanvasCases=async()=>{
 for(const [id,label] of [["link-chart","link"],["expand-chart","expand"],["role-chart","role"]] as const){
  lastStep=`nested canvas ${label}`;
  const opened=await perform("browser.open",{schema_version:1,url:"https://fixture.example/"});
  const active=windows.at(-1)!.webContents;
  const point=await active.executeJavaScript(`(()=>{const r=document.getElementById("${id}").getBoundingClientRect();return {kind:"point",x:Math.round(r.x+17),y:Math.round(r.y+11)}})()`);
  const result=await perform("browser.click",{schema_version:1,observed:opened.observed,target:point});
  assert(result.page.text.includes(`${label} 17,11`),JSON.stringify(result));
  assert.equal(await active.executeJavaScript(`document.getElementById("${id}").dataset.clicks`),"1");
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(forbiddenRequests,0,`${label} canvas made a blocked request`);
  const read=await perform("browser.read",{schema_version:1,observed:result.observed});
  assert(read.page.text.includes(`${label} 17,11`));
  await active.executeJavaScript(`fetch('/purchase?${label}=after-read').catch(()=>null)`);
  assert.equal(forbiddenRequests,0,`${label} canvas network fence lifted after read`);
  const waited=await perform("browser.wait",{schema_version:1,observed:read.observed,milliseconds:1});
  await active.executeJavaScript(`fetch('/purchase?${label}=after-wait').catch(()=>null)`);
  assert.equal(forbiddenRequests,0,`${label} canvas network fence lifted after wait`);
  const next=waited.elements.find((e:any)=>e.name==="Next source");
  assert(next);
  const followed=await perform("browser.follow",{schema_version:1,observed:waited.observed,element_id:next.element_id});
  assert(followed.page.text.includes("Next source evidence"));
 }
 };
 if(process.env.ONEPIX_CANVAS_ONLY==="1"){
  await verifyNestedCanvasCases();
  await writeFile(report,JSON.stringify({schema_version:1,status:"passed",scope:"native_canvas",actual_electron:true,actual_http_fixture:true,forbidden_canvas_requests:forbiddenRequests,actual_coordinate_canvas:true,nested_canvas_cases:["link","expand","role"],canvas_network_remains_blocked_through_read_wait:true,authorized_navigation_after_document_destruction:true,stale_viewport_rejected:true},null,2));
  browser.dispose();for(const window of windows)if(!window.isDestroyed())window.destroy();server.close();app.quit();return;
 }
 lastStep="controls and handoff";
 // Missing action/handoff cases use the same actual page adapter and bounded fixture.
 lastStep="controls open";let control=await perform("browser.open",{schema_version:1,url:"https://fixture.example/"});
 lastStep="controls fill";const field=control.elements.find((e:any)=>e.role==="search");control=await perform("browser.fill",{schema_version:1,observed:control.observed,element_id:field.element_id,value:"blue skies"});assert(control.page.text.includes("Query blue skies"));
 lastStep="controls select";const filter=control.elements.find((e:any)=>e.role==="select");control=await perform("browser.select",{schema_version:1,observed:control.observed,element_id:filter.element_id,value:"recent"});assert(control.page.text.includes("Filter recent"));
 lastStep="controls scroll";control=await perform("browser.scroll",{schema_version:1,observed:control.observed,delta_y:200});assert.equal(await windows[1]!.webContents.executeJavaScript("scrollY"),200);
 lastStep="controls scroll back";control=await perform("browser.scroll",{schema_version:1,observed:control.observed,delta_y:-200});
 lastStep="controls follow";const next=control.elements.find((e:any)=>e.name==="Next source");control=await perform("browser.follow",{schema_version:1,observed:control.observed,element_id:next.element_id});assert(control.page.text.includes("Next source evidence"));
 lastStep="controls back";control=await perform("browser.back",{schema_version:1,observed:control.observed});assert.equal(control.page.canonical_url,"https://fixture.example/");
 lastStep="login";const login=await perform("browser.open",{schema_version:1,url:"https://fixture.example/login"});assert(login.page.text.includes("User completed login"));assert(!JSON.stringify(login).includes("fixture-private-password"));assert.equal(loginShows,1);assert.equal(loginHides,1);
 lastStep="network";let network=await perform("browser.open",{schema_version:1,url:"https://fixture.example/network"});const countBefore=committed.length;
 const refresh=async()=>{try{return await perform("browser.read",{schema_version:1,observed:network.observed});}catch{return await perform("browser.read",{schema_version:1,observed:network.observed});}};
 for(const name of ["Redirected image","Partial image","Large image","Digest image"]){
  lastStep=name;const target=network.elements.find((e:any)=>e.name===name);assert(target);
  if(name==="Large image")byteLimit=usage.bytes+8;
  await assert.rejects(perform("browser.download",{schema_version:1,observed:network.observed,element_id:target.element_id,...(name==="Digest image"?{expected_sha256:"f".repeat(64)}:{})}));
  byteLimit=16*1024*1024;assert.equal(committed.length,countBefore);network=await refresh();
 }
 assert.equal(committed.length,2);assert.equal(forbiddenRequests,0);assert.equal(writes,0);
 await verifyNestedCanvasCases();
 await writeFile(report,JSON.stringify({schema_version:1,status:"passed",actual_electron:true,actual_http_fixture:true,isolated_test_transport:true,external_provider_calls:0,commits_are_test_boundary:true,committed,usage,download_requests:gets,external_writes:writes,forbidden_canvas_requests:forbiddenRequests,actual_coordinate_canvas:true,canvas_network_remains_blocked_until_explicit_navigation:true,stale_viewport_rejected:true,actual_fill_select_scroll_follow_back:true,actual_same_page_login_handoff:{shows:loginShows,hides:loginHides,actor:"controlled native input, not real credentials"},redirect_subresource_private_denied:true,partial_oversized_digest_rejected:true,prior_commits_retained:true},null,2));
 browser.dispose();for(const window of windows)if(!window.isDestroyed())window.destroy();server.close();app.quit();
}
run().catch(async error=>{await writeFile(report,JSON.stringify({status:"failed",lastStep,error:String(error),stack:error?.stack,forbiddenRequests,writes},null,2));browser?.dispose();server.close();app.exit(1);});
