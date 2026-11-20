import {expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,realpath} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {assertAssetMediaRoute,assetMediaLimits} from "@onepix/application";
import {FsArtifactStore,TaskResourceStore,FsTaskStore,FsTaskWorkspaceStore} from "../src/index.js";
it.each(["json","image","audio","video","document","package"] as const)("accepts %s boundary and refuses one byte over without allocating media",kind=>{
 const media_type={json:"application/json",image:"image/png",audio:"audio/wav",video:"video/mp4",document:"application/pdf",package:"application/onepix-asset-package"}[kind],limit=assetMediaLimits[kind];
 for(const byte_count of [limit-1,limit])expect(()=>assertAssetMediaRoute({kind,media_type,byte_count,purpose:"storage",consumers:[]})).not.toThrow();
 expect(()=>assertAssetMediaRoute({kind,media_type,byte_count:limit+1,purpose:"storage",consumers:[]})).toThrow();
 const submit=vi.fn();expect(()=>{assertAssetMediaRoute({kind,media_type,byte_count:limit,purpose:"provider",consumers:[{id:"smaller_consumer",max_bytes:limit-1,media_types:[media_type],streaming:true}]});submit();}).toThrow();expect(submit).not.toHaveBeenCalled();
});
it("imports admitted audio above the generic limit in bounded chunks and keeps generic import restricted",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-production-media-"))),tasks=join(root,"tasks"),task_id="task_production_media",at="2026-10-20T00:00:00.000Z";
 await new FsTaskWorkspaceStore(tasks).create({schema_version:1,task_id,display_title:"Media",output_policy:"global",created_at:at,updated_at:at});
 await new FsTaskStore(tasks).saveMetadata(task_id,{task_id,status:"pending",created_at:at,input:{}});
 const store=new TaskResourceStore(tasks),size=16*1024*1024+1,hash=createHash("sha256");let maximum=0;
 for(let position=0;position<size;position+=65536)hash.update(new Uint8Array(Math.min(65536,size-position)));
 const digest=hash.digest("hex"),source={read:async(buffer:Uint8Array,offset:number,length:number,position:number)=>{maximum=Math.max(maximum,length);const count=Math.min(length,size-position);buffer.fill(0,offset,offset+count);return{bytesRead:count};},stat:async()=>({identity:`nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`,nlink:1 as const,size,isFile:()=>true as const}),verify:async()=>undefined};
 const admit=vi.fn(async()=>undefined),request={task_id,kind:"audio" as const,media_type:"audio/wav",byte_count:size,expected_digest:digest,display_name:"speech.wav",purpose:"adoption" as const,source,admit};
 const ref=await store.importProductionMedia(request);
 expect(ref.task_id).toBe(task_id);expect(ref.digest).toBe(digest);expect(maximum).toBeLessThanOrEqual(65536);
 let actual=0;await store.withStream(ref,async stream=>{for await(const chunk of stream.chunks)actual+=chunk.length;});expect(actual).toBe(size);expect(admit).toHaveBeenCalled();
 await expect(store.import(task_id,{mediaType:"audio/wav",displayName:"generic.wav",handle:source,assertIdentity:source.verify,admit})).rejects.toThrow();
 const concat=vi.spyOn(Buffer,"concat");
 try {
  expect(await store.importProductionMedia(request)).toEqual(ref);
  expect(concat.mock.calls.some(([parts]) => parts.reduce((sum,part) => sum + part.length, 0) >= size)).toBe(false);
 } finally { concat.mockRestore(); }
});

it("streams immutable publication payloads without buffering and recovers the same committed output",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-asset-stream-"))),store=new FsArtifactStore(join(root,"tasks"),{now:()=>new Date("2026-10-20T00:00:00.000Z")});
 const size=16*1024*1024+1,hash=createHash("sha256");for(let p=0;p<size;p+=65536)hash.update(new Uint8Array(Math.min(65536,size-p)));
 let reads=0;async function* chunks(){for(let p=0;p<size;p+=65536){reads++;yield new Uint8Array(Math.min(65536,size-p));}}
 const request={task_id:"task_streamed_publication",path:"audio.wav",kind:"audio",size,sha256:hash.digest("hex"),chunks:chunks(),admit:vi.fn(async()=>{})};
 const first=await store.putStream(request);expect(first.size).toBe(size);expect(reads).toBeGreaterThan(1);
 // Admission may revalidate the entire external source and must scale with publications, not chunks.
 expect(request.admit.mock.calls.length).toBeLessThan(25);
 let allowed=true;
 const interrupted={...request,path:"revoked.wav",chunks:(async function*(){for await(const chunk of chunks()){yield chunk;allowed=false;}})(),admit:async()=>{if(!allowed)throw Error("revoked");}};
 await expect(store.putStream(interrupted)).rejects.toThrow();
 expect((await store.list(request.task_id)).map(record=>record.path)).toEqual(["audio.wav"]);
 const pendingFile=join(root,"tasks",request.task_id,"artifact-pending.json"), pending=await readFile(pendingFile);
 const second=await store.putStream({...request,chunks:(async function*(){throw Error("must_not_recopy");})()});expect(second).toEqual(first);
 expect(await readFile(pendingFile)).toEqual(pending);
 const recovered=await store.putStream({...request,path:"revoked.wav",chunks:chunks()});
 expect(recovered.sha256).toBe(first.sha256);
});

it("preserves original UTF-8 screenplay text bytes through admitted import and rejects malformed text",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-original-text-"))),tasks=join(root,"tasks"),task_id="task_original_text",at="2026-10-21T00:00:00Z";await new FsTaskWorkspaceStore(tasks).create({schema_version:1,task_id,display_title:"Original text",output_policy:"global",created_at:at,updated_at:at});await new FsTaskStore(tasks).saveMetadata(task_id,{task_id,status:"pending",created_at:at,input:{}});const store=new TaskResourceStore(tasks),bytes=new TextEncoder().encode("甲：明天九点见。\r\n乙：好。\r\n"),request={task_id,kind:"document" as const,media_type:"text/plain",byte_count:bytes.length,expected_digest:createHash("sha256").update(bytes).digest("hex"),display_name:"episode.txt",purpose:"storage" as const,admit:async()=>{}};const ref=await store.putProductionBytes({...request,bytes});expect((await store.resolve(ref)).bytes).toEqual(bytes);const invalid=new Uint8Array([255]);await expect(store.putProductionBytes({...request,bytes:invalid,byte_count:1,expected_digest:createHash("sha256").update(invalid).digest("hex")})).rejects.toThrow();
});
