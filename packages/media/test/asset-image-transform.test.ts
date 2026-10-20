import {expect,it,beforeAll,afterAll} from "vitest";
import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {PNG} from "pngjs";
import {assetSourceBindingSchema} from "@onepix/domain";
import {FfmpegRuntimeResolver,type VerifiedFfmpegRuntime} from "../src/node/index.js";
import {AssetImageTransformer} from "../src/node/asset-image-transform.js";
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex"),task_id=`task_${"a".repeat(26)}`,correlation_id=`correlation_${"a".repeat(26)}`;
let root:string,runtime:VerifiedFfmpegRuntime;
beforeAll(async()=>{root=await realpath(await mkdtemp(join(tmpdir(),"onepix-asset-transform-")));runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:resolve(".")});});
afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true});});
function pixels(){const png=new PNG({width:16,height:8});for(let y=0;y<8;y++)for(let x=0;x<16;x++){const i=(y*16+x)*4;png.data[i]=x<8?255:0;png.data[i+1]=0;png.data[i+2]=x<8?0:255;png.data[i+3]=255;}return PNG.sync.write(png);}
function source(bytes:Uint8Array,orientation:number){return assetSourceBindingSchema.parse({schema_version:1,id:"source_cup",asset_id:"cup",source:{schema_version:1,task_id,id:`art_${"a".repeat(26)}`,kind:"image",digest:hash(bytes)},origin:{kind:"workspace",evidence:{schema_version:1,task_id,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)}},image:{width:16,height:8,exif_orientation:orientation},subject:{kind:"region",authority:"user",region:{coordinate_system:"oriented-normalized",x:0,y:0,width:orientation===6?1:0.5,height:orientation===6?0.5:1}},known_view:"front"});}
it.each([false,true])("crops exact oriented subject pixels and preserves original bytes (EXIF=%s)",async oriented=>{
 let bytes=Buffer.from(pixels());if(oriented){const encoded=spawnSync(runtime.ffmpegPath,["-hide_banner","-loglevel","error","-i","pipe:0","-frames:v","1","-c:v","mjpeg","-q:v","2","-f","image2pipe","pipe:1"],{input:bytes,maxBuffer:1024*1024});expect(encoded.status).toBe(0);const exif=Buffer.alloc(32);exif.write("Exif\0\0",0,"binary");exif.write("II",6);exif.writeUInt16LE(42,8);exif.writeUInt32LE(8,10);exif.writeUInt16LE(1,14);exif.writeUInt16LE(0x112,16);exif.writeUInt16LE(3,18);exif.writeUInt32LE(1,20);exif.writeUInt16LE(6,24);bytes=Buffer.concat([encoded.stdout.subarray(0,2),Buffer.from([255,225,0,34]),exif,encoded.stdout.subarray(2)]);}
 const before=hash(bytes),result=await new AssetImageTransformer({resolveRuntime:async()=>runtime,utilityRoot:root}).normalize({source:source(bytes,oriented?6:1),bytes,correlation_id,max_edge:1024},new AbortController().signal),decoded=PNG.sync.read(Buffer.from(result.bytes));
 expect(hash(bytes)).toBe(before);expect(decoded.width).toBe(8);expect(decoded.height).toBe(8);expect(decoded.data[(4*8+4)*4]).toBeGreaterThan(220);expect(decoded.data[(4*8+4)*4+2]).toBeLessThan(35);
 expect(result.evidence).toMatchObject({schema_version:1,algorithm:"asset-image-transform-1",source_digest:before,source_dimensions:{width:16,height:8},exif_orientation:oriented?6:1,output_dimensions:{width:8,height:8},output_digest:hash(result.bytes)});
});
it("rejects ambiguous subjects, fabricated EXIF metadata, foreign bytes and arbitrary mirror parameters",async()=>{
 const bytes=pixels(),transformer=new AssetImageTransformer({resolveRuntime:async()=>runtime,utilityRoot:root}),request={source:source(bytes,1),bytes,correlation_id,max_edge:1024};
 await expect(transformer.normalize({...request,source:{...request.source,subject:{kind:"unresolved"}}},new AbortController().signal)).rejects.toThrow();
 await expect(transformer.normalize({...request,source:{...request.source,image:{...request.source.image,exif_orientation:6}}},new AbortController().signal)).rejects.toThrow("asset_source_exif_mismatch");
 await expect(transformer.normalize({...request,bytes:Uint8Array.of(1,2,3)},new AbortController().signal)).rejects.toThrow("asset_source_digest_mismatch");
 await expect(transformer.normalize({...request,mirror:true},new AbortController().signal)).rejects.toThrow();
});
it("bounds native header dimensions before requesting decoded frame counts",async()=>{
 const bytes=pixels(),captured:string[][]=[];
 const transformer=new AssetImageTransformer({resolveRuntime:async()=>runtime,utilityRoot:root,supervisorFactory:()=>({run:async request=>{captured.push([...request.argv]);return{ok:true,exitCode:0,stderr:"",stdout:JSON.stringify({streams:[{width:32768,height:32768,nb_read_frames:"1"}]})};}})});
 await expect(transformer.normalize({source:source(bytes,1),bytes,correlation_id,max_edge:1024},new AbortController().signal)).rejects.toThrow("asset_source_dimensions_mismatch");expect(captured).toHaveLength(1);expect(captured[0]).not.toContain("-count_frames");
});
it("keeps original deterministic transform evidence portable without foreign task pointers",async()=>{
 const bytes=pixels(),result=await new AssetImageTransformer({resolveRuntime:async()=>runtime,utilityRoot:root}).normalize({source:source(bytes,1),bytes,correlation_id,max_edge:1024},new AbortController().signal);
 expect(JSON.stringify(result.evidence)).not.toContain('"task_id"');expect(result.evidence.source_digest).toBe(hash(bytes));
});
