import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it} from "vitest";
import {FsArtifactStore} from "../src/artifact-store.js";
import {FileMaterialManagementStore,materialSourceOwnerId} from "../src/material-management-store.js";
const roots:string[]=[],at="2026-10-28T00:00:00.000Z",scope={kind:"global" as const};
const rootBinding={scope,root_id:"root_global",identity:`nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`,revision:0};
const operation_id=`material_operation_${"a".repeat(32)}`;
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
async function fixture(){const root=await mkdtemp(join(tmpdir(),"material-store-"));roots.push(root);return{root,store:new FileMaterialManagementStore(root)};}
it("retains the exact original manual mutation and refuses nonce reuse with another payload or scope",async()=>{
 const f=await fixture(),input={id:operation_id,scope,root_binding:rootBinding,user_operation_id:"resource_original",created_at:at,action:{kind:"create" as const,operation_id,name:"Material",description:"",text:"original"}};
 const saved=await f.store.reserve(input,async()=>{});
 expect(await new FileMaterialManagementStore(f.root).operation(operation_id)).toEqual(saved);
 expect(await f.store.reserve(input,async()=>{})).toEqual(saved);
 await expect(f.store.reserve({...input,action:{...input.action,text:"changed"}},async()=>{})).rejects.toThrow("material_operation_conflict");
 const projectScope={kind:"project" as const,project_id:`project_${"a".repeat(26)}`};
 await expect(f.store.reserve({...input,scope:projectScope,root_binding:{...rootBinding,scope:projectScope}},async()=>{})).rejects.toThrow("material_operation_conflict");
 await expect(f.store.complete(operation_id,{kind:"saved",operation_id,version:{scope,asset_id:"asset",revision:1,digest:"a".repeat(64)}},async()=>{})).rejects.toThrow("material_publication_receipt_required");
});
it("binds a picked immutable snapshot to one manual operation and its target scope",async()=>{
 const f=await fixture(),record=await new FsArtifactStore(join(f.root,"tasks"),{now:()=>new Date(at)}).put({task_id:materialSourceOwnerId(operation_id),path:"source.txt",kind:"document",bytes:new TextEncoder().encode("abc")});
 const source={schema_version:1 as const,id:`material_import_${"b".repeat(32)}`,operation_id,scope,root_binding:rootBinding,record,media_type:"text/plain" as const,display_name:"Original.txt",created_at:at};
 await f.store.capture(source,async()=>{});expect(await new FileMaterialManagementStore(f.root).imported(source.id)).toEqual(source);
 await expect(f.store.capture({...source,operation_id:`material_operation_${"c".repeat(32)}`},async()=>{})).rejects.toThrow();
 await expect(f.store.capture({...source,scope:{kind:"project",project_id:`project_${"a".repeat(26)}`}},async()=>{})).rejects.toThrow();
});
