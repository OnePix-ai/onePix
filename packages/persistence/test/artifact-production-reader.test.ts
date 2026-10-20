import {mkdtemp,realpath,rm,rename,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {FsArtifactStore,TaskResourceStore} from "@onepix/persistence";
import type {ProductionMediaReaderV1} from "@onepix/application";
const clock={now:()=>new Date("2026-10-21T00:00:00Z")},taskId=`task_${"s".repeat(26)}`;
it("streams an exact large original artifact into same-task production resources without holding the destination task lock",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-held-artifact-")));try{const artifacts=new FsArtifactStore(root,clock),resources=new TaskResourceStore(root),bytes=new Uint8Array(21*1024*1024);bytes.set([0,0,0,24,102,116,121,112,105,115,111,109]);const record=await artifacts.put({task_id:taskId,path:"provider/large.mp4",kind:"video",bytes});let retained:ProductionMediaReaderV1|undefined;
 // Container-signature bytes exercise storage bounds; actual MP4 decoding is covered by the native video tests.
 const reference=await artifacts.withVerifiedSource(record,async source=>{retained=source;return resources.importProductionMedia({task_id:taskId,kind:"video",media_type:"video/mp4",byte_count:record.size,expected_digest:record.sha256,display_name:"large.mp4",purpose:"storage",source,admit:async()=>{}},new AbortController().signal);});expect(reference.digest).toBe(record.sha256);let count=0;const digest=await resources.withStream(reference,async source=>{const hash=createHash("sha256");for await(const chunk of source.chunks){expect(chunk.length).toBeLessThanOrEqual(65536);count+=chunk.length;hash.update(chunk);}return hash.digest("hex");});expect(count).toBe(bytes.length);expect(digest).toBe(record.sha256);await expect(retained!.verify()).rejects.toThrow();
 }finally{await rm(root,{recursive:true,force:true});}
});
it("rejects a changed exact record and a path replacement during a borrowed source read",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-held-artifact-")));try{const artifacts=new FsArtifactStore(root,clock),record=await artifacts.put({task_id:taskId,path:"provider/source.mp4",kind:"video",bytes:new Uint8Array([1,2,3,4])});let reads=0;await expect(artifacts.withVerifiedSource({...record,sha256:"f".repeat(64)},async()=>{reads++;})).rejects.toThrow();expect(reads).toBe(0);await expect(artifacts.withVerifiedSource(record,async source=>{await rename(join(root,taskId,record.path),join(root,taskId,"provider/original.mp4"));await writeFile(join(root,taskId,record.path),new Uint8Array([1,2,3,4]));await source.verify();})).rejects.toThrow();
 }finally{await rm(root,{recursive:true,force:true});}
});
