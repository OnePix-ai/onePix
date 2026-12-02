import {randomUUID} from "node:crypto";
import {mkdir,realpath,writeFile,cp,rm} from "node:fs/promises";
import {join,resolve} from "node:path";
import {PNG} from "pngjs";
import {expect,it} from "vitest";
import {unwrapResource} from "@onepix/application";
import {styleSourceBodySchema,type StylePreviewCase,type StyleRevisionRef} from "@onepix/domain";
import {StyleResourceOwner,styleRepresentativeManifestSchema} from "@onepix/library-management";
import {FsTaskStore,FsTaskWorkspaceStore,FsCheckpointStore,FsArtifactStore,TaskResourceStore} from "@onepix/persistence";
import {harness} from "../../../../packages/media/test/composition-fixture.js";
import {createDesktopCreationResourceSources} from "../../src/utility/resources/sources.js";
import {DesktopSystemStylePreparation} from "../../src/utility/resources/system-style-preparation.js";
import {nativeStyleRenderBridge} from "./native-style-render-bridge.js";

// The full matrix runs 21 native preview publications plus verification.
const styleAcceptanceDeadlineMs = 1_800_000;
it("renders three layout studies with owned Logos and measured long text across three aspects without model calls",async()=>{
 const h=await harness(),controller=new AbortController(),deadline=setTimeout(()=>controller.abort(Error("style_acceptance_deadline")),styleAcceptanceDeadlineMs);
 let native:Awaited<ReturnType<typeof nativeStyleRenderBridge>>|undefined,host:DesktopSystemStylePreparation|undefined,passed=false;
 const evidence=resolve("test-results/style-system-redesign",randomUUID());
 try{
  const root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date("2026-10-16T00:00:00Z")},resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock);
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:controller.signal,deferredKnowledgeSignal:controller.signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
  await mkdir(join(h.root,"planes"));const managedPlaneRoot=await realpath(join(h.root,"planes"));native=await nativeStyleRenderBridge({managedPlaneRoot,artifacts,resources});
  let tasks=0,renders=0;
  host=new DesktopSystemStylePreparation({root,tasksRoot,sources,resourcesRoot:resolve("resources"),managedPlaneRoot,resources,artifacts,tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),projects:{get:async()=>undefined},clock,runtime:h.runtime,utilityRoot:h.root,bridge:native.bridge,ids:{nextTaskId:()=>`task_${String(++tasks).padStart(26,"s")}`,nextRenderRequestId:()=>`render_${String(++renders).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(renders).padStart(26,"0")}`}});
  const owner=new StyleResourceOwner({...sources.ownerDependencies.style,files:sources.files,bytesDigest:sources.bytesDigest,validation:{validate:async()=>({state:"passed",issues:[]})}});
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_acceptance",timestamp:clock.now().toISOString()},check=async()=>controller.signal.throwIfAborted();
  const logo=new PNG({width:80,height:40});for(let y=0;y<40;y++)for(let x=0;x<80;x++){const at=(y*80+x)*4;logo.data.set(x<40?[225,35,65,255]:[35,225,85,255],at);}const logoBytes=new Uint8Array(PNG.sync.write(logo));
  const headers=await sources.inventory.headers(),roots:StyleRevisionRef[]=[],originals=[];
  for(const suffix of ["full-bleed","stacked","split"]){
   const ref=headers.find(value=>value.metadata.ref.id===`onepix.000.${suffix}`)!.metadata.ref,original=(await sources.inventory.read(ref))!;originals.push(original);
   const preset=styleSourceBodySchema.parse(original.content.body);if(preset.schema_version!==2||preset.style_type!=="preset"||!preset.spec.brand)throw Error("curated preset");
   const savedBrand=unwrapResource(await sources.repositories.style.readRevision(context,preset.spec.brand))!,brand=styleSourceBodySchema.parse(savedBrand.body);if(brand.schema_version!==2||brand.style_type!=="brand")throw Error("brand");
   const identity={kind:"style" as const,id:`acceptance.${suffix}.brand`,scope:context.task_scope},file=unwrapResource(await sources.files.put(context,identity,{media_type:"image/png",bytes:logoBytes}));
   const fields={name:suffix,summary:"Owned Logo acceptance",applicability:{stages:[],tags:[],languages:[],condition:""}};
   const createdBrand=unwrapResource(await owner.mutate({...context,operation_id:`resource_operation_acceptance_${suffix}_brand`},{schema_version:1,action:"create",identity,fields,body:{...brand,spec:{...brand.spec,logo:file}},reason:"Test exact owned Logo through the production scene compiler"}));
   const created=unwrapResource(await owner.mutate({...context,operation_id:`resource_operation_acceptance_${suffix}_preset`},{schema_version:1,action:"create",identity:{...identity,id:`acceptance.${suffix}`},fields,body:{...preset,spec:{...preset.spec,brand:createdBrand.receipt.resource_ref}},reason:"Test curated geometry with a controlled brand attachment"}));
   roots.push({...created.receipt.resource_ref!,kind:"style"});
  }
  await mkdir(evidence,{recursive:true});const snapshots:unknown[]=[],humanPixels:number[][]=[];
  for(const [index,ref] of roots.entries())for(const id of ["human-short","scene-long-zh","english-numeric"] as const)for(const aspect of ["9:16","16:9","1:1"] as const){
   // Every layout gets both long-text cases in all three aspects, plus a common portrait input.
   if(id==="human-short"&&aspect!=="9:16")continue;
   const sample:StylePreviewCase={schema_version:1,id,aspect},original={...context,operation_id:`resource_operation_acceptance_case_${index}_${id}_${aspect.replace(":","_")}`};
   expect(await host.previewCases.prepare(original,ref,sample,controller.signal,check)).toEqual({state:"ready",issues:[]});
   const manifest=styleRepresentativeManifestSchema.parse(await host.previewCases.read(original,ref,sample,controller.signal,check));
   const sceneResource=await resources.resolve(manifest.scene_manifest,controller.signal),scene=JSON.parse(new TextDecoder().decode(sceneResource.bytes));
   expect(scene.images).toHaveLength(1);expect(scene.scene.layers.filter((layer:{kind:string})=>layer.kind==="image")).toHaveLength(1);expect(scene.planes).toHaveLength(2);
   const thumbnail=await artifacts.get(manifest.admission.task_id,manifest.thumbnail.record.path);if(!thumbnail)throw Error("native thumbnail");
   const png=PNG.sync.read(Buffer.from(thumbnail)),pixel=(x:number,y:number)=>[...png.data.subarray((y*png.width+x)*4,(y*png.width+x)*4+3)];
   if(id==="human-short"){
    const path=join(evidence,`${index}-${ref.id}.png`);await writeFile(path,thumbnail);humanPixels.push(pixel(4,4));
    const x=Math.floor(0.865*png.width),y=Math.floor(0.055*png.height);expect(pixel(x,y)[0]).toBeGreaterThan(150);expect(pixel(Math.floor(0.915*png.width),y)[1]).toBeGreaterThan(150);
   }
   snapshots.push({ref,sample,source:scene.media_source,scene:scene.scene,video:manifest.video,thumbnail:manifest.thumbnail,planes:scene.planes});
   const count=renders;await host.previewCases.read(original,ref,sample,controller.signal,check);expect(renders).toBe(count);
   console.log(`style-acceptance ${index+1}/3 ${id} ${aspect} ready`);
  }
  expect(tasks).toBe(21);expect(native.captures()).toBe(42);expect(new Set(humanPixels.map(pixel=>pixel.join(","))).size).toBe(3);
  expect(humanPixels[1]![0]).toBeGreaterThan(225);expect(humanPixels[2]![0]).toBeLessThan(35);expect(humanPixels[2]![1]).toBeLessThan(80);
  for(const original of originals)expect(await sources.inventory.read(original.content.metadata.ref)).toEqual(original);
  await writeFile(join(evidence,"manifest.json"),JSON.stringify({schema_version:1,models_called:0,native_captures:native.captures(),cases:snapshots},null,2));
  console.log(`Style redesign native evidence: ${evidence}`);passed=true;
 }finally{
  clearTimeout(deadline);controller.abort();await host?.close();await native?.close();
  if(!passed){await mkdir(evidence,{recursive:true});await cp(h.root,join(evidence,"failed-original"),{recursive:true});console.log(`Preserved style acceptance evidence: ${evidence}`);}
  await rm(h.root,{recursive:true,force:true});
 }
},styleAcceptanceDeadlineMs+30_000);
