import {createNodeCreationHost} from "@onepix/node-engine/host";
import {createUtilityRuntime,type UtilityPort} from "./runtime.js";
import {UtilityTaskSessionHost,type TaskSessionReadFailureDiagnostic} from "./task-session/host.js";
import {UtilityRenderBridgeClient,type UtilityBridgeMessagePort} from "./media/preview-service.js";
import {ProviderCredentialBridgeClient} from "./provider/index.js";
import {WorkspaceBridgeClient} from "./agent/workspace-client.js";
import {createDesktopBrowserResearchClient} from "./agent/browser-research-assembly.js";
import {ExternalSearchBridgeClient} from "./agent/external-search-client.js";
import {parseUtilityExecutionMode} from "../utility-execution-mode.js";
import {utilityEventSchema} from "@onepix/contracts";
import {workspaceBridgeCommandSchema} from "../shared/workspace-bridge.js";
import {randomBytes} from "node:crypto";
import {join,normalize} from "node:path";
interface ParentPortMessage{data:unknown;ports?:readonly UtilityBridgeMessagePort[]}
interface ElectronParentPort{off(event:"message",listener:(event:ParentPortMessage)=>void):void;on(event:"message",listener:(event:ParentPortMessage)=>void):void;postMessage(message:unknown):void}
const parentPort=(process as NodeJS.Process&{parentPort?:ElectronParentPort}).parentPort;
if(!parentPort)throw Error("Utility process started without a parent message port");
const utilityPort:UtilityPort={onMessage(listener){const handler=(event:ParentPortMessage)=>listener(event.data,event.ports??[]);parentPort.on("message",handler);return()=>parentPort.off("message",handler);},postMessage(message){parentPort.postMessage(message);}};
const onePixRoot=process.argv[2]!,resourcesRoot=process.argv[3]!,nativeFsGuardResourcesRoot=process.argv[4]!;
const executionMode=parseUtilityExecutionMode(process.argv[5]);
const repositoryRoot=normalize(join(resourcesRoot,".."));
const timer={clearTimeout:(handle:unknown)=>clearTimeout(handle as NodeJS.Timeout),setTimeout:(callback:()=>void,ms:number)=>setTimeout(callback,ms)};
const creatorWorkspace=new WorkspaceBridgeClient(),browserResearch=createDesktopBrowserResearchClient();
const externalSearch=new ExternalSearchBridgeClient({nextRequestId:()=>`search_${randomBytes(16).toString("hex")}`,timer});
const renderBridge=new UtilityRenderBridgeClient({clock:{now:()=>new Date()},publish:event=>utilityPort.postMessage(utilityEventSchema.parse(event)),timer});
let credentialBridge:ProviderCredentialBridgeClient|undefined;
const host=await createNodeCreationHost({installation:{onePixRoot,resourcesRoot,nativeFsGuardResourcesRoot,executionMode,repositoryRoot,documentRuntimeRoot:executionMode==="packaged"?join(resourcesRoot,"document-runtime"):join(repositoryRoot,"apps/desktop/out/document-runtime")},events:utilityPort,
 deferPackagedKnowledge:true,
 async adapters({providerRemovals}){credentialBridge=new ProviderCredentialBridgeClient({nextRequestId:()=>`credential_request_${randomBytes(13).toString("hex")}`,removalReservations:providerRemovals,requestTimeoutMs:5000,timer});return{render:renderBridge,credentials:credentialBridge,workspace:creatorWorkspace,browser:browserResearch,search:externalSearch};}});
createUtilityRuntime(utilityPort,host.clock,{...host.runtimeOptions,browserResearch,credentialBridge:credentialBridge!,externalSearch,renderBridge,
 workspace:{attach(command,port){const parsed=workspaceBridgeCommandSchema.parse(command);creatorWorkspace.attach(parsed.request_id,port);},dispose(){creatorWorkspace.dispose();}},
 taskSessionService:new UtilityTaskSessionHost({...(executionMode==="development"?{recordReadFailure:(record:TaskSessionReadFailureDiagnostic)=>console.error(JSON.stringify({event:"task-session.read_failed",...record}))}:{}),clock:host.clock,post:event=>utilityPort.postMessage(utilityEventSchema.parse(event)),service:host.taskSessionService}),
 onShutdown(originalDrain){void host.close(originalDrain).then(()=>process.exit(0),()=>process.exit(1));},
});
