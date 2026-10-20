import {afterAll,beforeAll,expect,it} from "vitest";
import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createHash} from "node:crypto";
import {PNG} from "pngjs";
import {FfmpegRuntimeResolver,type VerifiedFfmpegRuntime} from "../src/node/index.js";
import {ProductionCanvasNormalizer} from "../src/node/production-canvas.js";
let root:string,runtime:VerifiedFfmpegRuntime;const signal=new AbortController().signal;
beforeAll(async()=>{root=await realpath(await mkdtemp(join(tmpdir(),"onepix-production-canvas-")));runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:resolve(".")});});
afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true});});
it("normalizes the real model canvas to the exact formal canvas and retains portable crop evidence",async()=>{
 const image=new PNG({width:32,height:16});for(let y=0;y<16;y++)for(let x=0;x<32;x++){const i=(y*32+x)*4;image.data[i]=x;image.data[i+3]=255;}
 const bytes=PNG.sync.write(image),digest=createHash("sha256").update(bytes).digest("hex"),normalizer=new ProductionCanvasNormalizer({resolveRuntime:async()=>runtime,utilityRoot:root});
 const result=await normalizer.normalize({task_id:`task_${"a".repeat(26)}`,correlation_id:`correlation_${"a".repeat(26)}`,bytes,source_digest:digest,width:24,height:16},signal),decoded=PNG.sync.read(Buffer.from(result.bytes));
 expect(decoded.width).toBe(24);expect(decoded.height).toBe(16);expect(decoded.data[0]).toBe(4);expect(decoded.data[23*4]).toBe(27);expect(createHash("sha256").update(bytes).digest("hex")).toBe(digest);
 expect(result.evidence).toMatchObject({schema_version:1,algorithm:"production-canvas-1",source_digest:digest,source_dimensions:{width:32,height:16},output_dimensions:{width:24,height:16},crop:{x:4,y:0,width:24,height:16}});expect(JSON.stringify(result.evidence)).not.toContain('"task_id"');
});
it("rejects foreign bytes and unknown controls before any native decode",async()=>{
 const normalizer=new ProductionCanvasNormalizer({resolveRuntime:async()=>{throw Error("must not decode");},utilityRoot:root}),request={task_id:`task_${"a".repeat(26)}`,correlation_id:`correlation_${"a".repeat(26)}`,bytes:Uint8Array.of(1),source_digest:"a".repeat(64),width:24,height:16};
 await expect(normalizer.normalize(request,signal)).rejects.toThrow("production_canvas_digest");await expect(normalizer.normalize({...request,mirror:true},signal)).rejects.toThrow();
});
