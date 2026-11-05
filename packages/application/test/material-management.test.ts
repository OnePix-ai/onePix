import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {canonicalCreationValue} from "../src/creation/canonical-value.js";
import {compileMaterialText,compileMaterialMetadataRevision,selectMaterialPage,materialActionSchema,type MaterialRowV1} from "../src/assets/material-management.js";
const scope={kind:"global" as const},hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
it("creates an exact bounded UTF-8 text material in the normal immutable asset format",async()=>{
 const text="小兔子\n参考说明";const result=await compileMaterialText({scope,asset_id:"material_rabbit",name:"兔子说明",description:"拍摄参考",text});
 const entry=result.manifest.entries[0]!;
 expect(result.manifest).toMatchObject({asset:{scope,asset_id:"material_rabbit",revision:1},metadata:{description:"拍摄参考"},content:{kind:"media",entry_id:"media"}});
 expect(entry).toMatchObject({metadata:{kind:"document"},media_type:"text/plain",byte_count:Buffer.byteLength(text),digest:createHash("sha256").update(text).digest("hex")});
 expect(new TextDecoder().decode(result.files.get(entry.id))).toBe(text);
 await expect(compileMaterialText({scope,asset_id:"material_bad",name:"Too big",description:"",text:"a".repeat(262145)})).rejects.toThrow();
});
it("creates a metadata revision while preserving old task-bound manifest bytes",async()=>{
 const first=await compileMaterialText({scope,asset_id:"material_rabbit",name:"Before",description:"original",text:"unchanged source"}),before=structuredClone(first.manifest),version={...first.manifest.asset,digest:hash(first.manifest)};
 const next=await compileMaterialMetadataRevision({source:first.manifest,source_version:version,name:"After",description:"new description",definition_bytes:new Map()});
 expect(first.manifest).toEqual(before);expect(next.manifest.asset.revision).toBe(2);expect(next.manifest.derived_from).toEqual(version);expect(next.manifest.entries).toEqual(before.entries);expect(next.manifest.metadata?.description).toBe("new description");
 await expect(compileMaterialMetadataRevision({source:first.manifest,source_version:{...version,digest:"f".repeat(64)},name:"Bad",description:"",definition_bytes:new Map()})).rejects.toThrow();
});
const row=(asset_id:string,name:string,description:string):MaterialRowV1=>({version:{scope,asset_id,revision:1,digest:"a".repeat(64)},name,description,kind:"image",source:"task",reference_count:0,updated_at:"2026-10-28T00:00:00Z"});
it("paginates filtered material records using their real count and no phantom third page",async()=>{
 const rows=[row("asset_a","Rabbit","grass"),row("asset_b","Other","rabbit reference"),row("asset_c","Unrelated","")],query={query:"rabbit",kind:"all" as const,source:"all" as const,page_size:1};
 const first=await selectMaterialPage(scope,3,rows,query);expect(first.total_count).toBe(2);expect(first.items).toHaveLength(1);expect(first.next_cursor).toBeDefined();
 const second=await selectMaterialPage(scope,3,rows,{...query,cursor:first.next_cursor});expect(second.total_count).toBe(2);expect(second.items).toHaveLength(1);expect(second.next_cursor).toBeUndefined();
 await expect(selectMaterialPage(scope,4,rows,{...query,cursor:first.next_cursor})).rejects.toMatchObject({failure:{code:"cursor_invalid"}});
 await expect(selectMaterialPage(scope,3,rows,{...query,query:"different",cursor:first.next_cursor})).rejects.toThrow("material_cursor_stale");
});
it("does not leak a material from a different scope or accept ambiguous replacement input",async()=>{
 await expect(selectMaterialPage(scope,0,[{...row("private","Private",""),version:{...row("private","","").version,scope:{kind:"project",project_id:`project_${"a".repeat(26)}`}}}],{query:"",kind:"all",source:"all",page_size:24})).rejects.toThrow("material_scope_mismatch");
 expect(materialActionSchema.safeParse({kind:"edit",operation_id:`material_operation_${"a".repeat(32)}`,version:row("asset_a","","").version,name:"Name",description:"",text:"new",replacement_import:`material_import_${"b".repeat(32)}`}).success).toBe(false);
});
