import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {FsArtifactStore,TaskResourceStore} from "@onepix/persistence";
import {NativeProductionFiles} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {StandardArtifactManifestRegistry} from "../../../../packages/node-engine/src/internal/utility/standard/media-service.js";
import {createNativeProductionVideoImporter} from "../../../../packages/node-engine/src/internal/utility/short-drama/video-import.js";
const signal=new AbortController().signal;
it("materializes large owned video inputs through the held reader with current original authorization and no eager media read",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-production-video-import-")));try{const task_id=`task_${"v".repeat(26)}`,artifacts=new FsArtifactStore(root,{now:()=>new Date("2026-10-21T00:00:00Z")}),resources=new TaskResourceStore(root),manifest=new StandardArtifactManifestRegistry(),files=new NativeProductionFiles({task_id,artifacts,resources,manifest,admit:async()=>{}}),bytes=new Uint8Array(21*1024*1024);bytes.set([0,0,0,24,102,116,121,112,105,115,111,109]);const publication=await files.putArtifact(bytes,"video","mp4",signal);let authorized=true,checks=0;const importer=createNativeProductionVideoImporter({files,artifacts,resources,authorize:async()=>{checks++;if(!authorized)throw Error("original authorization changed");}}),original=artifacts.get.bind(artifacts),verified=artifacts.getVerified.bind(artifacts);artifacts.get=async(task,path)=>{if(path===publication.path)throw Error("eager media read");return original(task,path);};artifacts.getVerified=async record=>{if(record.path===publication.path)throw Error("eager verified media read");return verified(record);};const result=await importer(publication.artifact,signal);expect(result.artifact).toEqual(publication.artifact);expect(result.resource.digest).toBe(publication.artifact.digest);expect(result.resource.task_id).toBe(task_id);expect(result.byte_count).toBe(bytes.length);expect(checks).toBeGreaterThan(1);authorized=false;await expect(importer(publication.artifact,signal)).rejects.toThrow("original authorization changed");
 }finally{await rm(root,{recursive:true,force:true});}
});
