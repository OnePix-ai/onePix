import {assertDirectMediaInputRoute} from "../../../../packages/provider-adapters/src/direct-media/materialization.js";
import {expect,it,vi} from "vitest";
import {assertAssetMediaRoute} from "@onepix/application";
import {NativeAssetAdoptionMaterializer} from "../../../../packages/node-engine/src/internal/utility/assets/adoption-owner.js";
import {assetAdoptionFixture} from "../../../../packages/application/test/asset-adoption-fixture.js";
it("rejects a large media route before source reads or Provider dispatch when a consumer cannot stream it",()=>{
 const submit=vi.fn(),read=vi.fn();
 expect(()=>{assertAssetMediaRoute({kind:"video",media_type:"video/mp4",byte_count:100*1024*1024,purpose:"provider",consumers:[{id:"provider",max_bytes:64*1024*1024,media_types:["video/mp4"],streaming:true}]});read();submit();}).toThrow();
 expect(read).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();
});
it("materializer has an admitted streaming path and refuses revoked authority before storage",async()=>{
 const fixture=assetAdoptionFixture(),write=vi.fn(),resources={putJson:vi.fn(),resolve:vi.fn(),importProductionMedia:write},artifacts={put:vi.fn(),get:vi.fn(),list:vi.fn()};
 const materializer=new NativeAssetAdoptionMaterializer({resources,artifacts,revalidate:async()=>{throw Error("revoked");}});
 const admission={schema_version:1 as const,request:fixture.request,request_digest:"d".repeat(64),source_authorization_digest:"e".repeat(64),target_admission_digest:"f".repeat(64),source_root:fixture.publication.root_binding};
 await expect(materializer.writeStream(admission,fixture.manifest.entries[0]!,{size:3,sha256:fixture.manifest.entries[0]!.digest,read:vi.fn(),stat:vi.fn(),verify:vi.fn()},new AbortController().signal)).rejects.toThrow("revoked");
 expect(write).not.toHaveBeenCalled();expect(artifacts.put).not.toHaveBeenCalled();
});

it("the actual direct-media resolver capability refuses larger sources before transport",()=>{
 expect(()=>assertDirectMediaInputRoute({expected_kind:"video",content_type:"video/mp4",size:16*1024*1024})).not.toThrow();
 expect(()=>assertDirectMediaInputRoute({expected_kind:"video",content_type:"video/mp4",size:16*1024*1024+1})).toThrow();
});
