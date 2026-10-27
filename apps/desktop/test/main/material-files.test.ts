import {it,expect} from "vitest";
import {mkdir,writeFile,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {MaterialFileHost} from "../../../../packages/node-engine/src/internal/main/material-files.js";
import {FileMaterialManagementStore,materialSourceOwnerId} from "@onepix/persistence";
it("captures selected text once without exposing source paths and preserves external originals",async()=>{
 const t=await publishedAssetFixture();try{
 const folder=join(t.root,"user-originals");await mkdir(folder);const path=join(folder,"note.txt");await writeFile(path,"Original file");
 const binding={canonical:t.scopeRoot,root_identity:t.native.globalRootIdentity,revision:0};let picks=0;
 const host=new MaterialFileHost({root:t.root,artifacts:t.artifacts,native:t.native.nativeSource,files:{workspaceRoot:async()=>binding},picker:{showOpenDialog:async()=>{picks++;return{canceled:false,filePaths:[path]};}},clock:{now:()=>new Date("2026-10-28T00:00:00Z")},preview:undefined,shell:{openPath:async()=>""}});
 const request={kind:"pick_import" as const,scope:{kind:"global" as const},operation_id:`material_operation_${"1".repeat(32)}`};const result=await host.execute(request);
 expect(result).toMatchObject({kind:"picked",name:"note.txt",media_type:"text/plain"});expect(JSON.stringify(result)).not.toContain(folder);
 if(result.kind!=="picked")throw Error("pick missing");const stored=await new FileMaterialManagementStore(t.root).imported(result.handle);expect(stored?.record.task_id).toBe(materialSourceOwnerId(request.operation_id));expect(new TextDecoder().decode(await t.artifacts.getVerified(stored!.record))).toBe("Original file");
 await writeFile(path,"Changed outside");expect(await host.execute(request)).toEqual(result);expect(picks).toBe(1);expect(await readFile(path,"utf8")).toBe("Changed outside");
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
