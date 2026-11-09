import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {PNG} from "pngjs";
import {AssetAdoptionService,AssetPreparationService,assetAdoptionAdmissionSchema,canonicalCreationValue,compileAssetPackagePublication,type ArtifactStore} from "@onepix/application";
import {resourceRefSchema,type ArtifactRecord} from "@onepix/domain";
import {FileAssetAdoptionStore,type TaskResourceStore} from "@onepix/persistence";
import {assetFixture,preparationPorts,resource} from "../../../../packages/application/test/asset-preparation-fixture.js";
import {assetAdoptionFixture} from "../../../../packages/application/test/asset-adoption-fixture.js";
import {NativeAssetAdoptionMaterializer} from "../../../../packages/node-engine/src/internal/utility/assets/adoption-owner.js";
import {NativeAssetPackageHydration} from "../../../../packages/node-engine/src/internal/utility/assets/hydration-owner.js";
import {readAdoptedPackageImages} from "../../../../packages/node-engine/src/internal/utility/assets/adopted-package-images.js";
const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex"),encode=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)),hash=(value:unknown)=>sha(new TextEncoder().encode(canonicalCreationValue(value)));

it.each([false,true,"mixed"] as const)("preserves distinct view bindings with equal pixels without writes (streamed=%s)",async streamed=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-equal-view-images-")),signal=new AbortController().signal;
 try{
  const png=PNG.sync.write(new PNG({width:32,height:32})),pixels=sha(png),p=preparationPorts(),input=assetFixture("object",["front","left","top"],[]);
  input.width=32;input.height=32;
  const pkg=await new AssetPreparationService({...p.ports,generate:async request=>{
   const view=await p.ports.generate(request),proof={...(p.json.get(view.origin.evidence.id) as Record<string,unknown>),output_digest:pixels,width:32,height:32},evidence=resource(proof);
   p.json.set(evidence.id,proof);return {...view,media:{...view.media,digest:pixels},origin:{...view.origin,evidence}};
  }}).prepare(input,signal);
  const compiled=await compileAssetPackagePublication(pkg,1,{verifyPackage:async()=>{},read:async ref=>"kind"in ref?{bytes:png,media_type:"image/png",metadata:{kind:"image",width:32,height:32}}:{bytes:encode(p.json.get(ref.id)),media_type:"application/json",metadata:{kind:"json"}}},signal);
  const f=assetAdoptionFixture(),version={...compiled.manifest.asset,digest:hash(compiled.manifest)},publication={...f.publication,version},request={...f.request,version},admission=assetAdoptionAdmissionSchema.parse({schema_version:1,request,request_digest:hash(request),source_authorization_digest:"e".repeat(64),target_admission_digest:"f".repeat(64),source_root:publication.root_binding});
  const data=new Map<string,Awaited<ReturnType<TaskResourceStore["resolve"]>>>(),records=new Map<string,ArtifactRecord>(),contents=new Map<string,Uint8Array>();
  const putResource=async(task:string,bytes:Uint8Array,mediaType:string)=>{
   const digest=sha(bytes),reference=resourceRefSchema.parse({schema_version:1,task_id:task,id:`res_${digest.slice(0,26)}`,digest});
   data.set(reference.id,{bytes,mediaType,reference,size:bytes.length,displayName:"fixture"});return reference;
  };
  const resources:Pick<TaskResourceStore,"resolve"|"putJson">={putJson:async(task,value)=>putResource(task,new TextEncoder().encode(canonicalCreationValue(value)+"\n"),"application/json"),resolve:async ref=>{const value=data.get(ref.id);if(!value)throw Error("fixture_resource_missing");return value;}};
  const artifacts:ArtifactStore={put:async value=>{
   await value.admit?.();const row:ArtifactRecord={schema_version:1,task_id:value.task_id,path:value.path,kind:value.kind,size:value.bytes.length,sha256:sha(value.bytes),created_at:"2026-10-21T00:00:00Z"};records.set(value.path,row);contents.set(value.path,value.bytes);return row;
  },get:async(_task,path)=>contents.get(path),list:async task=>[...records.values()].filter(row=>row.task_id===task)};
  const adoptions=new FileAssetAdoptionStore(root),target=new NativeAssetAdoptionMaterializer({resources,artifacts,revalidate:async()=>{}}),write=target.write.bind(target);
  let imageWrites=0;
  if(streamed)vi.spyOn(target,"write").mockImplementation((owner,entry,bytes,active)=>entry.metadata.kind==="image"&&(streamed===true||imageWrites++===0)?putResource(owner.request.target_task_id,bytes,entry.media_type):write(owner,entry,bytes,active));
  const receipt=await new AssetAdoptionService({store:adoptions,target,authority:{admit:async()=>admission,revalidate:async()=>{}},source:{open:async()=>({publication,manifest:compiled.manifest}),read:async(_owner,entry)=>compiled.payloads.get(entry.id)!}}).adopt(request,signal);
  const hydration=new NativeAssetPackageHydration({adoptions,resources,artifacts,manifest:async()=>compiled.manifest,authorize:async()=>{}});
  expect(await hydration.prepare(receipt.id,signal)).toBeDefined();
  const resourceWrites=vi.spyOn(resources,"putJson"),artifactWrites=vi.spyOn(artifacts,"put");
  const images=await readAdoptedPackageImages({root,resources,artifacts,authorize:async()=>{}},receipt,compiled.manifest,signal);
  expect(images).toHaveLength(3);
  expect(images).toMatchObject(["front","left","top"].map(known_view=>({artifact:{digest:pixels},binding:{known_view,subject:{kind:"unresolved"},origin:{kind:"asset-version",version}}})));
  expect(resourceWrites).not.toHaveBeenCalled();expect(artifactWrites).not.toHaveBeenCalled();
  const record=images[0]!.record;contents.set(record.path,new Uint8Array([1,2,3]));
  await expect(readAdoptedPackageImages({root,resources,artifacts,authorize:async()=>{}},receipt,compiled.manifest,signal)).rejects.toThrow(/asset_(hydration_image|adoption_target)_changed/u);
 }finally{vi.restoreAllMocks();await rm(root,{recursive:true,force:true});}
},120000);
