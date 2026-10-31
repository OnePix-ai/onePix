import {expect,it} from "vitest";
import {createHash} from "node:crypto";
import {assetPublicationSchema,resourceRefSchema,artifactRefSchema} from "@onepix/domain";
import {AssetPreparationService} from "../src/creation/asset-preparation.js";
import {AssetAdoptionService,assetAdoptionAdmissionSchema,type AssetAdoptionStateV1} from "../src/assets/adoption-service.js";
import {compileAssetPackagePublication,hydrateAdoptedAssetPackage} from "../src/creation/asset-package-transport.js";
import {assetFixture,preparationPorts} from "./asset-preparation-fixture.js";
import {assetAdoptionFixture,assetFixtureHash} from "./asset-adoption-fixture.js";
const signal=new AbortController().signal,enc=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)),sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
async function fixture(){
 const f=preparationPorts(),input=assetFixture(),pkg=await new AssetPreparationService(f.ports).prepare(input,signal),media=new Map(input.asset.sources.map(source=>[source.source.id,enc(source.known_view)]));for(const view of pkg.view_set.views)if(view.origin.kind==="generation")media.set(view.media.id,enc(view.id));
 const read=async(reference:{id:string;digest:string})=>{const value=media.get(reference.id);if(value)return{bytes:value,media_type:"image/png" as const,metadata:{kind:"image" as const,width:100,height:100}};const bytes=enc(f.json.get(reference.id));return{bytes,media_type:"application/json" as const,metadata:{kind:"json" as const}};};
 return{f,input,pkg,read};
}
it("publishes a self-contained portable view-set closure and adopts it through the shared service into a new task",async()=>{
 const f=await fixture(),prepared=await compileAssetPackagePublication(f.pkg,1,{read:f.read,verifyPackage:async()=>{}},signal);
 const original=assetAdoptionFixture(),version={...prepared.manifest.asset,digest:assetFixtureHash(prepared.manifest)},publication=assetPublicationSchema.parse({...original.publication,version}),request={...original.request,version},admission=assetAdoptionAdmissionSchema.parse({schema_version:1,request,request_digest:assetFixtureHash(request),source_authorization_digest:"e".repeat(64),target_admission_digest:"f".repeat(64),source_root:publication.root_binding}),target=new Map<string,Uint8Array>();let state:AssetAdoptionStateV1|undefined;
 const adopter=new AssetAdoptionService({authority:{admit:async()=>admission,revalidate:async()=>{}},source:{open:async()=>({manifest:prepared.manifest,publication}),read:async(_owner,entry)=>prepared.payloads.get(entry.id)!},store:{reject:async()=>{throw Error("unexpected rejection");},load:async()=>state,reserve:async()=>state={schema_version:1,id:request.id,admission,entries:[]},recordEntry:async(_id,expected,entry)=>{if(!state||state.entries.length!==expected)throw Error("entry CAS");state={...state,entries:[...state.entries,entry]};return state;},commit:async(_id,receipt)=>{state={...state!,receipt};return receipt;}},target:{write:async(_owner,entry,bytes)=>{const ref=entry.metadata.kind==="json"?resourceRefSchema.parse({schema_version:1,task_id:request.target_task_id,id:`res_${assetFixtureHash(entry.id).slice(0,26)}`,digest:sha(bytes)}):artifactRefSchema.parse({schema_version:1,task_id:request.target_task_id,id:`art_${assetFixtureHash(entry.id).slice(0,26)}`,kind:"image",digest:sha(bytes)});target.set(ref.id,bytes);return ref;},verify:async(_owner,entry)=>{expect(sha(target.get(entry.target.id)!)).toBe(entry.target.digest);}}});
 const receipt=await adopter.adopt(request,signal),putJson=async(value:unknown)=>{const bytes=enc(value),ref=resourceRefSchema.parse({schema_version:1,task_id:request.target_task_id,id:`res_${sha(bytes).slice(0,26)}`,digest:sha(bytes)});target.set(ref.id,bytes);return ref;},receiptRef=await putJson(receipt);
 const adopted=await hydrateAdoptedAssetPackage({manifest:prepared.manifest,receipt,receipt_ref:receiptRef},{verifyReceipt:async original=>{expect(state?.receipt).toEqual(original);},readJson:async ref=>JSON.parse(new TextDecoder().decode(target.get(ref.id)!)),putJson,materializeImage:async ref=>{if(!("kind"in ref))throw Error("fixture expects real target image artifacts");return{artifact:ref,image:{width:100,height:100,exif_orientation:1}};}},signal);
 expect(adopted.task_id).toBe(request.target_task_id);expect(adopted.view_set.views.map(view=>view.angle)).toEqual(["front","left","top"]);expect(adopted.view_set.views.every(view=>view.media.task_id===request.target_task_id&&view.origin.kind==="source")).toBe(true);expect(adopted.derived_from).toEqual(version);expect(JSON.stringify(adopted)).not.toContain(f.input.task_id);expect(prepared.manifest.entries.every(entry=>entry.required)).toBe(true);
});
it("refuses portable evidence with live foreign refs or private metadata rather than redacting immutable bytes",async()=>{
 const f=await fixture(),evidence=f.pkg.evidence[0]!;const bad={original:artifactRefSchema.parse({schema_version:1,task_id:f.input.task_id,id:`art_${"z".repeat(26)}`,kind:"image",digest:"a".repeat(64)})},badBytes=enc(bad);const badRef=resourceRefSchema.parse({...evidence,id:`res_${"z".repeat(26)}`,digest:sha(badBytes)});f.pkg.evidence[0]=badRef;f.pkg.view_set.views[0]!.origin.evidence=badRef;if(f.pkg.sources[0]!.origin.kind!=="asset-version")f.pkg.sources[0]!.origin.evidence=badRef;
 await expect(compileAssetPackagePublication(f.pkg,1,{read:async ref=>ref.id===badRef.id?{bytes:badBytes,media_type:"application/json",metadata:{kind:"json"}}:f.read(ref),verifyPackage:async()=>{}},signal)).rejects.toThrow("asset_transfer_foreign_reference");
});

it("derives a new scoped view package without nested stale asset identities or altered view payloads",async()=>{
 const f=await fixture(),prepared=await compileAssetPackagePublication(f.pkg,1,{read:f.read,verifyPackage:async()=>{}},signal);
 const {compileAssetScopeTransform}=await import("../src/assets/scope-transform.js");
 const transformed=await compileAssetScopeTransform({source:prepared.manifest,source_version:{...prepared.manifest.asset,digest:assetFixtureHash(prepared.manifest)},target_scope:{kind:"global"},target_asset_id:"global_cup",definition_bytes:prepared.payloads});
 const root=JSON.parse(new TextDecoder().decode(transformed.definition_overrides.get("definition")));
 expect(root.asset_id).toBe("global_cup");expect(root.scope).toEqual({kind:"global"});expect(JSON.stringify(root).match(/"asset_id"/gu)).toHaveLength(1);
 expect(root.view_set.views.map((view:{angle:string})=>view.angle)).toEqual(["front","left","top"]);
 expect(transformed.manifest.entries.filter(entry=>entry.role!=="definition")).toEqual(prepared.manifest.entries.filter(entry=>entry.role!=="definition"));
});
it("rejects private metadata in portable evidence with its original digest intact",async()=>{
 const f=await fixture(),bytes=enc({api_key:"fixture-private-value"}),ref=resourceRefSchema.parse({...f.pkg.evidence[0],id:`res_${"y".repeat(26)}`,digest:sha(bytes)});f.pkg.evidence.push(ref);
 await expect(compileAssetPackagePublication(f.pkg,1,{read:async original=>original.id===ref.id?{bytes,media_type:"application/json",metadata:{kind:"json"}}:f.read(original),verifyPackage:async()=>{}},signal)).rejects.toThrow("asset_export_private_metadata");
});
