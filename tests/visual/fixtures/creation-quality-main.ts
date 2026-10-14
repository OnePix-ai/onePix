import { productEntryNativeFixture } from "../../support/product-entry-native-fixture.js";
import {configureAgentRecordLeasePort} from "@onepix/persistence";
import {testRecordLeasePort} from "../../support/configure-record-lease.js";
import {readonlyRecordPort} from "../../support/creation-quality-readonly-records.js";
import {captureQualityUi} from "./creation-quality-ui-host.js";
import {pcmFixture} from "./creation-quality-asset-fixture.js";
import "../../support/configure-record-lease.js";
import {qualityObserver} from "../../support/creation-quality-observer.js";
import {app,BrowserWindow,protocol,session,utilityProcess} from "electron";
import {mkdir,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {PNG} from "pngjs";
import {createHash} from "node:crypto";
import {FsProjectRepository,FileWorkspaceOperationStore,TaskResourceStore} from "@onepix/persistence";
import {ProjectFileService} from "../../../apps/desktop/src/main/project-file-service.js";
import {ProjectPreviewProtocol} from "../../../apps/desktop/src/main/project-preview-protocol.js";
import {WorkspaceAuthority} from "../../../apps/desktop/src/main/workspace-authority.js";
import {WorkspaceHost} from "../../../apps/desktop/src/main/workspace-host.js";
import {privilegedProtocolSchemes,RenderGrantRegistry} from "../../../apps/desktop/src/main/protocols/index.js";
import {createFileRenderHost,createRenderWindowExecutor,createVerifiedRenderBootstrapFactory,RenderWindowPool} from "../../../apps/desktop/src/main/render-window/index.js";
import {CompositeTemplateBundleLoader} from "@onepix/resources/node";
import {mediaLimits} from "@onepix/media";
const observer=qualityObserver(),root=process.env.ONEPIX_QUALITY_CHAIN_ROOT!,readRoot=process.env.ONEPIX_QUALITY_READ_ROOT,dataRoot=readRoot??root;
if(!root||!app.commandLine.hasSwitch("force-color-profile"))throw Error("Exact owned chain/color profile required");
if(readRoot)configureAgentRecordLeasePort(readonlyRecordPort(testRecordLeasePort,readRoot,observer));
observer.installUtility(utilityProcess);app.setPath("userData",join(root,"electron-profile"));protocol.registerSchemesAsPrivileged(privilegedProtocolSchemes);
// Retain the original Main until its explicit observer completion and app.exit.
app.on("window-all-closed",()=>observer.record({event:"all-windows-closed"}));
const forbidden=async()=>{throw Error("Not admitted in quality source fixture");};
async function main(){
 await app.whenReady();if(!readRoot)for(const name of ["owners","tasks","global","managed","media"])await mkdir(join(root,name),{recursive:true,mode:0o700});
 const sourceDigests:Record<string,string>={};if(!readRoot)for(const [name,color] of [["candidate-a.png",[25,95,155]],["candidate-b.png",[170,80,35]],...(process.env.ONEPIX_QUALITY_CHAIN_MODE==="long-quality"?[["candidate-c.png",[85,130,45]] as const]:[])] as const){const png=new PNG({width:320,height:568});for(let i=0;i<png.data.length;i+=4){png.data[i]=color[0];png.data[i+1]=color[1];png.data[i+2]=color[2];png.data[i+3]=255;}const bytes=PNG.sync.write(png);await writeFile(join(root,"global",name),bytes);sourceDigests[name]=createHash("sha256").update(bytes).digest("hex");}
 if(!readRoot&&process.env.ONEPIX_QUALITY_CHAIN_MODE==="long-quality"){const bytes=pcmFixture(60,110);await writeFile(join(root,"global/background.wav"),bytes);sourceDigests["background.wav"]=createHash("sha256").update(bytes).digest("hex");}
 const projects=new FsProjectRepository(join(dataRoot,"projects")),resources=new TaskResourceStore(join(dataRoot,"tasks")),globalWorkspaceRoot=join(dataRoot,"global");
 const files=new ProjectFileService({ ...await productEntryNativeFixture(globalWorkspaceRoot, Boolean(readRoot)),globalWorkspaceRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalWorkspaceRoot, Boolean(readRoot)),globalWorkspaceRoot,projects}),agentDocuments:{ingest:forbidden,deleteIfOwned:async()=>false},shell:{openPath:async()=>""}}),authority=new WorkspaceAuthority({root:join(dataRoot,"owners"),tasksRoot:join(dataRoot,"tasks"),files,now:()=>Date.now()});
 const workspace=new WorkspaceHost({files,evidence:new FileWorkspaceOperationStore(join(dataRoot,"owners")),authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),now:()=>Date.now(),native:{mutate:forbidden,lookup:forbidden,digest:forbidden,reconcile:forbidden}});
 const loader=new CompositeTemplateBundleLoader(resolve("resources"),join(dataRoot,"managed")),registry=new RenderGrantRegistry();
 const executor=createRenderWindowExecutor({createBootstrap:createVerifiedRenderBootstrapFactory({loader,registry}),registry,renderHost:createFileRenderHost(join(root,"build/render-host")),templateLoader:loader,sessionFromPartition:(partition,options)=>{
  const actual=session.fromPartition(partition,options),close=actual.closeAllConnections.bind(actual),handle=actual.protocol.handle.bind(actual.protocol);
  actual.closeAllConnections=()=>observer.trackPromise(`session-close:${partition}`,close());
  actual.protocol.handle=(scheme,handler)=>handle(scheme,async request=>{try{const response=await handler(request);observer.record({event:"render-protocol",url:request.url,status:response.status});return response;}catch(error){observer.record({event:"render-protocol-error",url:request.url,error:String(error)});throw error;}});
  return actual as never;
 },createBrowserWindow:options=>{
  const window=new BrowserWindow(options as never),windowId=window.id;if(window.webContents.session!==options.webPreferences.session)throw Error("Original render session identity mismatch");observer.record({event:"render-window-created",id:windowId,os_pid:window.webContents.getOSProcessId()});window.webContents.on("render-process-gone",(_event,details)=>observer.record({event:"render-process-gone",id:windowId,details}));window.once("closed",()=>observer.record({event:"render-window-closed",id:windowId}));return window as never;
 }}),pool=new RenderWindowPool({...executor,execute:(request,grant,signal)=>observer.trackPromise(`executor:${request.request_id}`,executor.execute(request,grant,signal))}),keeper=new BrowserWindow({show:false,width:1,height:1,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 const child=utilityProcess.fork(join(root,"build/utility.cjs"),[],{serviceName:"onePix creation quality original",stdio:"pipe",env:{...process.env,ONEPIX_QUALITY_SOURCE_DIGESTS:JSON.stringify(sourceDigests)}});
 const activeRequests=new Map<number,AbortController>();
 const exit=new Promise<number>(resolve=>child.once("exit",resolve));
 child.on("message",message=>{
  if(message?.kind==="cancel"){activeRequests.get(message.id)?.abort(Error("Original render caller aborted"));return;}
  if(!message||message.kind!=="request")return;
  const controller=new AbortController();activeRequests.set(message.id,controller);const active=AbortSignal.any([observer.signal,controller.signal]);
  void observer.trackPromise(`main-rpc:${message.id}:${message.method}`,(async()=>{
   try{observer.check();if(readRoot&&message.method!=="ui.capture")throw Error("Readonly UI forbids business dispatch");let result:unknown;
    if(message.method==="ui.capture")result=await captureQualityUi(root,message.input,join(dataRoot,"tasks"));
    else if(message.method==="workspace.describe")result=await authority.describe(message.input);
    else if(message.method==="workspace.execute")result=await workspace.execute(message.input,observer.signal);
    else if(message.method==="workspace.lookup")result=await workspace.lookup(message.input,observer.signal);
    else if(message.method==="workspace.sourceAdmission")result=await authority.sourceAdmission(message.input,observer.signal);
    else if(message.method==="render"){
     observer.reserve("render");const payload=message.input,scope=payload.grant_scope,content=(items:typeof scope.media)=>items.map(({media_type,...item}:{media_type:string})=>({...item,mediaType:media_type}));
     const grantScope={bundle:scope.bundle,media:content(scope.media),resources:content(scope.resources),purpose:scope.purpose,taskId:scope.task_id},token=registry.issue(grantScope,mediaLimits.renderTimeoutMs),grant=registry.consume(token,grantScope);if(!grant)throw Error("Original render grant unavailable");
     try{result=await observer.trackPromise(`render:${payload.request.request_id}`,pool.render(payload.request,grant,active));}finally{registry.revoke(grant);}
    }else throw Error("Unknown quality IPC");
    child.postMessage({kind:"response",id:message.id,result});
   }catch(error){observer.record({event:"main-rpc-error",id:message.id,error:error instanceof Error?error.stack:String(error)});child.postMessage({kind:"response",id:message.id,error:error instanceof Error?error.stack:String(error)});}finally{activeRequests.delete(message.id);}
  })());
 });
 const code=await exit;await observer.join();keeper.destroy();observer.record({event:"keeper-closed"});observer.finish();app.exit(code);
}
void main().catch(async error=>{observer.record({event:"main-fatal",error:error instanceof Error?error.stack:String(error)});observer.abort("quality_main_failure");await observer.join();observer.finish();app.exit(1);});
