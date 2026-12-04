import {mkdtemp,mkdir,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {expect,it,vi} from "vitest";
import {FfmpegRuntimeResolver} from "@onepix/media/node";
import {createNodeCreationHost} from "../src/host.js";
import {DesktopSystemStylePreparation} from "../src/internal/utility/resources/system-style-preparation.js";
import {prepareOnePixUserDataLayout} from "../src/internal/main/onepix-user-data-bootstrap.js";

it("verifies the startup media runtime once for the two adjacent composition owners",async({signal})=>{
 const base=resolve("test-results/native-evidence");await mkdir(base,{recursive:true});
 const root=await mkdtemp(join(base,"product-entry-host-startup-"));
 await prepareOnePixUserDataLayout(root);
 const resolutions:{start:string;duration_ms?:number}[]=[];
 const original=FfmpegRuntimeResolver.prototype.resolve;
 let verified:Awaited<ReturnType<typeof original>>|undefined;
 const spy=vi.spyOn(FfmpegRuntimeResolver.prototype,"resolve").mockImplementation(async function(this:FfmpegRuntimeResolver,...args){
  const row={start:new Date().toISOString(),duration_ms:0};resolutions.push(row);const started=performance.now();
  try{verified=await original.apply(this,args);return verified;}finally{row.duration_ms=performance.now()-started;}
 });
 const deny=async():Promise<never>=>{throw Error("startup_effect_not_authorized");};
 let host:Awaited<ReturnType<typeof createNodeCreationHost>>|undefined;
 try{
  host=await createNodeCreationHost({startupSignal:signal,deferPackagedKnowledge:true,installation:{onePixRoot:join(root,".onepix"),resourcesRoot:resolve("resources"),nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`),repositoryRoot:resolve("."),documentRuntimeRoot:resolve("apps/desktop/out/document-runtime"),executionMode:"development"},events:{postMessage:()=>{}},adapters:async()=>({render:{render:deny},credentials:{resolve:deny},workspace:{describe:deny,skillGrant:deny,execute:deny,lookup:deny,sourceRefresh:deny,sourceAdmission:deny},browser:{open:deny,read:deny,find:deny,follow:deny,close:deny,creator:deny},search:{search:deny,searchAdmitted:deny,available:async()=>[]}})});
  await writeFile(join(root,"actual-startup-media-resolutions.json"),JSON.stringify({scope:"Actual shared host initialization and original FFmpeg verifier; no task, model, media or effect dispatch",resolutions},null,2));
  expect(resolutions).toHaveLength(1);
  expect(host.creationCompositionHost.fullPipeline.options.runtime).toBe(verified);
  const stylePreparation=host.creationCompositionHost.fullPipeline.options.stylePreparation;
  expect(stylePreparation).toBeInstanceOf(DesktopSystemStylePreparation);
  if(!(stylePreparation instanceof DesktopSystemStylePreparation))throw Error("original_style_preparation_missing");
  expect(stylePreparation.options.runtime).toBe(verified);
  await host.creationCompositionHost.sources.options.runtimeResolver();
  expect(resolutions).toHaveLength(2);
 }finally{await host?.close();spy.mockRestore();}
},90_000);

it("propagates the original startup verification failure before returning any ready host",async({signal})=>{
 const base=resolve("test-results/native-evidence");await mkdir(base,{recursive:true});const root=await mkdtemp(join(base,"product-entry-host-startup-failure-"));await prepareOnePixUserDataLayout(root);
 const failure=Error("original_media_verification_failed"),events=vi.fn(),deny=async():Promise<never>=>{throw Error("startup_effect_not_authorized");};
 const spy=vi.spyOn(FfmpegRuntimeResolver.prototype,"resolve").mockRejectedValue(failure);
 try{
  await expect(createNodeCreationHost({startupSignal:signal,deferPackagedKnowledge:true,installation:{onePixRoot:join(root,".onepix"),resourcesRoot:resolve("resources"),nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`),repositoryRoot:resolve("."),documentRuntimeRoot:resolve("apps/desktop/out/document-runtime"),executionMode:"development"},events:{postMessage:events},adapters:async()=>({render:{render:deny},credentials:{resolve:deny},workspace:{describe:deny,skillGrant:deny,execute:deny,lookup:deny,sourceRefresh:deny,sourceAdmission:deny},browser:{open:deny,read:deny,find:deny,follow:deny,close:deny,creator:deny},search:{search:deny,searchAdmitted:deny,available:async()=>[]}})})).rejects.toBe(failure);
  expect(events).not.toHaveBeenCalled();
 }finally{spy.mockRestore();}
},90_000);
