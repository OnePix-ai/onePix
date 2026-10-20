import {expect,it,vi} from "vitest";
import {AssetTransferService,canonicalCreationValue,type AssetImportPlanV1} from "../src/index.js";
import {assetAdoptionFixture,assetFixtureByteHash,assetFixtureHash} from "./asset-adoption-fixture.js";
const signal=new AbortController().signal;
function fixture(){
 const source=assetAdoptionFixture();
 const assessment=new TextEncoder().encode('{"human_assessment":{"status":"passed"}}\n');
 const manifest={...source.manifest,entries:[...source.manifest.entries,{id:"assessment",path:"assessment.json",digest:assetFixtureByteHash(assessment),byte_count:assessment.length,media_type:"application/json" as const,role:"evidence" as const,required:true,metadata:{kind:"json" as const}}],evidence:[{kind:"assessment" as const,entry_id:"assessment",trust:"local-verified" as const}]};
 const version={...manifest.asset,digest:assetFixtureHash(manifest)},files=new Map([...Object.entries(source.bytes),["assessment",assessment]]);
 const transfer={schema_version:1 as const,source_version:version,manifest,evidence_claims:[{entry_id:"assessment",kind:"human" as const,digest:assetFixtureByteHash(assessment),trust:"imported-claim" as const}]};
 const publish=vi.fn(async(plan:AssetImportPlanV1)=>({...source.publication,version:{...plan.manifest.asset,digest:assetFixtureHash(plan.manifest)}}));
 const port={source:{open:async()=>({transfer,observations:manifest.entries.map(entry=>({...entry,kind:"file" as const}))}),read:async(_snapshot:unknown,entry:{id:string})=>files.get(entry.id)!},target:{authorize:async()=>undefined,publish},exports:{open:async()=>({publication:{...source.publication,version},manifest,read:async(entry:{id:string})=>files.get(entry.id)!}),write:vi.fn(async()=>undefined)}};
 return{source,manifest,transfer,files,publish,port,service:new AssetTransferService(port)};
}
it("imports without original tasks with new local identity and imported assessment claims",async()=>{
 const t=fixture(),original=canonicalCreationValue(t.transfer);
 const result=await t.service.import({schema_version:1,snapshot_id:"import_snapshot",target_asset_id:"local_cup",target_scope:{kind:"global"}},signal);
 const plan=t.publish.mock.calls[0]![0];
 expect(result.version.asset_id).toBe("local_cup");expect(plan.manifest.evidence[0]?.trust).toBe("imported-claim");
 expect(t.files.get("definition")).toEqual(t.source.bytes.definition);
 expect(canonicalCreationValue(t.transfer)).toBe(original);
});
it.each(["missing","link","traversal","overflow","private"])("rejects unsafe %s packages before publishing",async fault=>{
 const t=fixture();
 if(fault==="missing")t.port.source.open=async()=>({transfer:t.transfer,observations:[]});
 if(fault==="link")t.port.source.open=async()=>({transfer:t.transfer,observations:t.manifest.entries.map(entry=>({...entry,kind:"symlink" as "file"}))});
 if(fault==="traversal")t.transfer.manifest.entries[0]!.path="../front.png";
 if(fault==="overflow")t.transfer.manifest.entries=Array.from({length:129},()=>t.manifest.entries[0]!);
 if(fault==="private")t.files.set("assessment",new TextEncoder().encode('{"access_token":"private"}'));
 await expect(t.service.import({schema_version:1,snapshot_id:"import_snapshot",target_asset_id:"local_cup",target_scope:{kind:"global"}},signal)).rejects.toThrow();
 expect(t.publish).not.toHaveBeenCalled();
});
it("exports complete canonical bytes without transferring local assessment authority",async()=>{
 const t=fixture();const exported=await t.service.export({schema_version:1,version:t.transfer.source_version,destination_id:"selected_directory"},signal);
 expect(exported.evidence_claims[0]?.trust).toBe("imported-claim");expect(t.port.exports.write).toHaveBeenCalledOnce();
});
