import { loadCurrentScriptToVideoSkill } from "../../support/current-planning-skill.js";
import { productEntryNativeFixture } from "../../support/product-entry-native-fixture.js";
import { createDesktopBrowserResearchClient } from "../../../apps/desktop/src/utility/agent/browser-research-assembly.js";
import { ExternalSearchService } from "../../../apps/desktop/src/main/external-search-service.js";
import { app, BrowserWindow, session, MessageChannelMain } from "electron";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { videoCreationDocumentSchema, taskSessionSchema } from "@onepix/domain";
import { creationResearchImportSchema } from "@onepix/agent-contracts";

import { FileTaskSessionStore, FileCreationResearchStore, FsArtifactStore, TaskResourceStore, FsProjectRepository, FsTaskStore, FsTaskWorkspaceStore } from "@onepix/persistence";
import { CreatorResearchBrowser } from "../../../apps/desktop/src/main/creator-research-browser.js";
import { CreatorResearchHost } from "../../../apps/desktop/src/main/creator-research-host.js";
import { CreatorResearchAuthority } from "../../../apps/desktop/src/main/creator-research-authority.js";
import { CreatorResearchImportHost } from "../../../apps/desktop/src/main/creator-research-import.js";
import { ElectronResearchBrowserPageFactory } from "../../../apps/desktop/src/main/electron-browser-research-page.js";
import { BrowserResearchHost } from "../../../apps/desktop/src/main/browser-research-host.js";
import { BrowserResearchBridgeHost } from "../../../apps/desktop/src/main/browser-research-bridge-host.js";
import { ProjectFileService } from "../../../apps/desktop/src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../../../apps/desktop/src/main/project-preview-protocol.js";
import { WorkspaceAuthority } from "../../../apps/desktop/src/main/workspace-authority.js";
import { PreviewAccessRegistry } from "../../../apps/desktop/src/main/protocols/preview-protocol.js";
import { NativeWorkspaceClient } from "../../../apps/desktop/src/native-fs-guard/workspace-client.js";
import { testRecordLeaseResolver } from "../../support/configure-record-lease.js";
import { DesktopCreationEntry } from "../../../apps/desktop/src/utility/task-session/creation-entry.js";
import { DesktopCreationRunnerFactory } from "../../../apps/desktop/src/utility/task-session/creation-runner-factory.js";
import { createCreatorResearchCommands } from "../../../apps/desktop/src/utility/task-session/creation-research-commands.js";
import { resolveCreationResearchArtifact } from "../../../apps/desktop/src/utility/task-session/creation-research-artifacts.js";
import { materializeCreationPreview } from "../../../apps/desktop/src/utility/task-session/creation-preview.js";
import { creationModelFixture } from "../../../apps/desktop/test/utility/creation-model-fixture.js";
import { catalogFixture } from "../../../packages/agent-contracts/test/creation-catalog-fixture.js";
const report=process.env.ONEPIX_RESEARCH_REPORT!;
let browser:CreatorResearchBrowser|undefined,bridge:BrowserResearchBridgeHost|undefined;
let root="",downloadRequests=0,writes=0,modelCalls=0,modelConsumed=false,searchRequests=0,failureSeen=false,replayVerified=false;
const windows:BrowserWindow[]=[];
const html='<!doctype html><title>Original research source</title><h1>Controlled public source</h1><button aria-expanded="false" aria-controls="evidence" onclick="this.setAttribute(\'aria-expanded\',\'true\');document.getElementById(\'evidence\').textContent=\'Verified expanded source: blue skies\'">Expand evidence</button><p id="evidence">Collapsed</p><a href="/asset.png">Download source image</a><form method="post" action="/purchase"><button>Buy</button></form>';
let png:Buffer;
const server=createServer((req,res)=>{if(req.method!=="GET"){writes++;res.writeHead(405).end();return;}if(req.url==="/asset.png"){downloadRequests++;res.writeHead(200,{"content-type":"image/png"});res.end(png);}else{res.writeHead(200,{"content-type":"text/html"});res.end(html);}});
async function run(){
 await app.whenReady();png=await readFile(resolve("packages/media/test/fixtures/composition-style/title-360x640.png"));
 root=await realpath(await mkdtemp(join(tmpdir(),"onepix-research-vertical-")));const tasksRoot=join(root,"tasks"),globalRoot=join(root,"global"),leaseRoot=join(root,"leases");await mkdir(globalRoot);await mkdir(leaseRoot);
 server.listen(0,"127.0.0.1");await once(server,"listening");const address=server.address();assert(address&&typeof address==="object");
 const clock={now:()=>new Date()},id=`task_session_${"a".repeat(26)}`,metadata=new FileTaskSessionStore(root),artifacts=new FsArtifactStore(tasksRoot,clock),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),projects=new FsProjectRepository(join(root,"projects"));
 const entry=new DesktopCreationEntry({root,clock,metadata,workspaces,tasks,artifacts,kernel:{cancel:async()=>{},startWithAcceptance(){throw Error("unexpected paid provider");}},snapshots:{retainForTasks:async()=>{throw Error("unexpected generation snapshot");}}});
 const document=videoCreationDocumentSchema.parse({schema_version:2, work_kind: "video",id:"research-vertical-work",revision:0,brief:{title:"Research fixture",objective:"Use original sources",language:"zh-CN",output:{schema_version:1,width:360,height:640,fps:{numerator:30,denominator:1},duration_frames:30,duration_tolerance_frames:0}},shots:[],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]});
 await entry.controller.create({operation_id:"original-research-vertical",task_session_id:id,kind:"agent",display_title:"Research fixture",output_policy:"global",scope:"global",document,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},research_authorization:{schema_version:1,allowed_actions:["web.search","browser.open","browser.click","browser.read","browser.screenshot","browser.download"],connectors:["exa"],network_policy:"public_only",budget:{max_operations:32,max_network_requests:128,max_bytes:16777216,max_time_ms:300000,cost_policy:{kind:"unknown_allowed"}}}});
 await metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Research fixture",output_policy:"global",agent_session_ids:[],run_task_ids:[]}),null);
 const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,clock,nextPreviewId:()=>`project_preview_${"a".repeat(26)}`}),agentDocuments:{deleteIfOwned:async()=>false,ingest:async()=>{throw Error("not document import");}},shell:{openPath:async()=>""}});
 const authority=new CreatorResearchAuthority(root),store=new FileCreationResearchStore(root,clock),workspaceAuthority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>Date.now()});
 const imports=new CreatorResearchImportHost({root,authority,store,workspaces:workspaceAuthority,files,artifacts,clock,native:new NativeWorkspaceClient({leaseRoot,resolver:testRecordLeaseResolver})});
 const pages=new ElectronResearchBrowserPageFactory({createView:options=>{const w=new BrowserWindow({width:800,height:600,show:false,webPreferences:options.webPreferences as any});windows.push(w);return w as any;},sessionFromPartition:(partition,options)=>session.fromPartition(partition,options) as any,forwardRequest:async(_session,request)=>{const url=new URL(request.url);assert.equal(url.hostname,"fixture.example");return fetch(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`,{method:request.method,redirect:"manual"});}});
 let pageN=0;const pageOptions={clock,ids:{nextPageId:()=>`page_${(++pageN).toString(16).padStart(32,"0")}`,nextPartitionId:()=>`onepix-research-vertical-${pageN}`},pages,resolver:{resolve:async(host:string)=>{assert.equal(host,"fixture.example");return [{address:"93.184.216.34",family:4 as const}];}}};
 browser=new CreatorResearchBrowser({...pageOptions,commit:(context,bytes,source)=>imports.commit(context,bytes,source)});
 const connectorPin={connector_id:"exa" as const,credential_version:"3a6f8ea9-9ec2-4596-a3b9-5740b372c8a0",adapter_version:"1.0.0" as const};
 const search=new ExternalSearchService({clock,settings:{get:async()=>{throw Error("current defaults forbidden");},resolveCredential:async()=>{throw Error("unpinned secret forbidden");},pinConnector:async()=>connectorPin,resolvePinnedCredential:async pin=>{assert.deepEqual(pin,connectorPin);return "fixture-only-secret";}},transport:{request:async(request,_signal,accept)=>{assert.equal(request.url,"https://api.exa.ai/search");assert.equal(request.headers["x-api-key"],"fixture-only-secret");searchRequests++;const body={results:[{title:"Original source",url:"https://fixture.example/",text:"Controlled original research source"}]};await accept!(Buffer.byteLength(JSON.stringify(body)));return {status:200,body};}}});
 const host=new CreatorResearchHost({authority,store,clock,browser,search});
 bridge=new BrowserResearchBridgeHost(new BrowserResearchHost(pageOptions),host);const channel=new MessageChannelMain();bridge.attach(channel.port1 as any);
 const client=createDesktopBrowserResearchClient();client.attach({schema_version:1,type:"browser.research.bridge",request_id:`browser_bridge_${"a".repeat(26)}`,timestamp:clock.now().toISOString()},channel.port2 as any);
 let adopted:ReturnType<typeof creationResearchImportSchema.parse>|undefined,screenshot:ReturnType<typeof creationResearchImportSchema.parse>|undefined;
 const command=(tool:string,input:any)=>({schema_version:2 as const,type:"command" as const,assistant_message:"Use original public research",tool:{id:tool,version:"1.0.0"},input});
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>{
  modelCalls++;const last=turn.observations.at(-1);if(last&&modelCalls!==8)assert.equal(last.status,"succeeded",JSON.stringify(last));const output=last?.output as any;
  if(modelCalls===1)return command("web.search",{schema_version:1,query:"Controlled original source",max_results:1,safe_search:"strict"});
  if(modelCalls===2){assert.equal(output.provider_id,"exa");assert(JSON.stringify(output).includes("https://fixture.example/"));return command("browser.open",{schema_version:1,url:"https://fixture.example/"});}
  if(modelCalls===3){assert(output.page.text.includes("Collapsed"));const element=output.elements.find((e:any)=>e.name==="Expand evidence");return command("browser.click",{schema_version:1,observed:output.observed,target:{kind:"element",element_id:element.element_id}});}
  if(modelCalls===4){assert(output.page.text.includes("Verified expanded source"));return command("browser.screenshot",{schema_version:1,observed:output.observed});}
  if(modelCalls===5){screenshot=creationResearchImportSchema.parse(output.imported);const observation=output.observation,element=observation.elements.find((e:any)=>e.name==="Download source image");return command("browser.download",{schema_version:1,observed:observation.observed,element_id:element.element_id});}
  if(modelCalls===6){adopted=creationResearchImportSchema.parse(output.imported);const citation=`Source: ${adopted.source.source_url}; sha256 ${adopted.source.content_digest}; observed ${adopted.source.observed.snapshot_epoch}; rights unknown. Verified expanded source: blue skies.`;return {schema_version:2,type:"revise_document",assistant_message:"Adopt the source image and citation",document:videoCreationDocumentSchema.parse({...turn.document,revision:turn.document.revision+1,artifacts:[{id:"research-image",revision:0,kind:"image",content:adopted.media!.artifact,digest:adopted.source.content_digest,dependencies:[]},{id:"research-citation",revision:0,kind:"text",content:citation,digest:createHash("sha256").update(citation).digest("hex"),dependencies:[]}]})};}
  assert(adopted);assert.equal(turn.document.id,document.id);assert(turn.document.artifacts.some(a=>a.id==="research-image"&&a.digest===adopted!.source.content_digest));assert(turn.document.artifacts.some(a=>a.kind==="text"&&a.content.includes("Verified expanded source: blue skies")));modelConsumed=true;
  if(modelCalls===7)return command("browser.open",{schema_version:1,url:"http://127.0.0.1/private"});
  if(modelCalls===8){assert.equal(last!.status,"failed");failureSeen=true;return {schema_version:2,type:"revise_document",assistant_message:"Retain completed research and record the missing source",document:videoCreationDocumentSchema.parse({...turn.document,revision:turn.document.revision+1,brief:{...turn.document.brief,objective:"Use retained sources; additional private source unavailable"}})};}
  return {schema_version:2,type:"reply",assistant_message:`I used ${adopted.source.source_url} and its original image to prepare the next creation stage.`,rolling_summary:"Adopted original research source and citation"};
 }});
 const skill=await loadCurrentScriptToVideoSkill();
 entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async()=>catalogFixture(0),commands:async(_state,binding)=>createCreatorResearchCommands(binding,{creator:async(request,phase,signal)=>{const result=await client.creator(request,phase,signal);if(request.command.id==="browser.download"&&phase==="dispatch"){assert.deepEqual(await client.creator(request,phase,signal),result);assert.equal(downloadRequests,1);replayVerified=true;}return result;}}),skills:{resolve:()=>skill},verifyArtifact:async(sessionId,ref)=>{const value=await resolveCreationResearchArtifact({root,sessions:entry.sessions.store,artifacts},sessionId,ref);assert(value?.media);return value.media.artifact;}});
 await entry.controller.send({task_session_id:id,event_id:"original-user",text:"Research this public source, expand it, capture and download the image, then adopt its image and citation in this work."});
 const result=await entry.controller.continue({task_session_id:id,continuation_id:"research-vertical",model_call_limit:12,tool_call_limit:8,signal:AbortSignal.timeout(180000)});assert.equal(result.status,"yielded",JSON.stringify(result));assert(modelConsumed&&failureSeen&&replayVerified);assert.equal(searchRequests,1);assert(adopted?.media&&screenshot?.media);assert.equal(downloadRequests,1);assert.equal(writes,0);
 assert.deepEqual(await readFile(join(globalRoot,adopted.workspace.path)),png);assert.equal(await tasks.loadRun(adopted.task_id),undefined);
 const preview=await materializeCreationPreview({artifacts,clock,verifyOwner:async ref=>{assert(await resolveCreationResearchArtifact({root,sessions:entry.sessions.store,artifacts},id,ref));}},adopted.media.artifact);
 const registry=await PreviewAccessRegistry.create(tasksRoot,{clock}),access=await registry.authorize(preview,adopted.task_id),url=registry.urlFor(access),response=await registry.respond({url,method:"GET",headers:{}} as any);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
 const ledger=await store.get(adopted.grant_id);assert(ledger&&ledger.usage.network_requests>=2&&ledger.usage.bytes>=png.length+Buffer.byteLength(html));
 const state=await entry.sessions.get(id);assert.equal(state!.document.revision,2);assert.equal(state!.session.execution_policy.mode,"direct");
 await writeFile(report,JSON.stringify({schema_version:1,status:"passed",root,actual_electron:true,actual_message_channel:true,actual_native_workspace:true,actual_main_authority:true,actual_creator_runner:true,actual_artifact_source_and_adoption:true,registered_preview_status:response.status,registered_preview_bytes:png.length,next_model_consumed:true,failed_later_source_retained:true,continued_work_revision:2,download_receipt_replayed_without_fetch:true,search_requests:searchRequests,search_transport:"controlled Exa JSON and trusted credential fixture; real adapter/service/Main grant",model_transport:"controlled decision port",network_transport:"isolated HTTP fixture under public origin",external_provider_calls:0,external_writes:writes,download_requests:downloadRequests,model_calls:modelCalls,usage:ledger.usage,adopted,screenshot,work_revision:state!.document.revision},null,2));
 client.dispose();bridge.dispose();for(const w of windows)if(!w.isDestroyed())w.destroy();server.close();app.quit();
}
run().catch(async error=>{await writeFile(report,JSON.stringify({status:"failed",root,error:String(error),stack:error?.stack,download_requests:downloadRequests,model_calls:modelCalls},null,2));bridge?.dispose();browser?.dispose();server.close();app.exit(1);});
