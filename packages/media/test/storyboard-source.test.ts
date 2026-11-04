import {expect,it} from "vitest";
import {PNG} from "pngjs";
import {createHash} from "node:crypto";
import * as sources from "../src/node/graphic-source.js";
it("renders bounded deterministic opaque storyboard pixels independently of authored captions",()=>{
 const create=(sources as unknown as {createStoryboardSource:(width:number,height:number)=>Uint8Array}).createStoryboardSource;
 expect(create).toBeTypeOf("function");
 const bytes=create(320,568),png=PNG.sync.read(Buffer.from(bytes));
 expect([png.width,png.height]).toEqual([320,568]);expect(create(320,568)).toEqual(bytes);
 const colors=new Set<string>();for(let i=0;i<png.data.length;i+=4){expect(png.data[i+3]).toBe(255);colors.add(png.data.subarray(i,i+3).toString("hex"));}
 expect(colors.size).toBeGreaterThanOrEqual(3);
 // A visible fixed marker appears in the centre rather than in a subtitle plane.
 const region=new Set<string>();for(let y=270;y<298;y++)for(let x=60;x<260;x++)region.add(png.data.subarray((y*320+x)*4,(y*320+x)*4+3).toString("hex"));expect(region.size).toBeGreaterThan(1);
 expect(()=>create(0,568)).toThrow();expect(()=>create(3840,2160)).toThrow();
 expect(PNG.sync.read(Buffer.from(sources.createGraphicSource(320,568))).data.every(value=>value===0)).toBe(true);
});

it("preserves the full-canvas storyboard-pixels-v1 pixels after generation optimization",()=>{
 const bytes=sources.createStoryboardSource(1920,1920);
 expect(createHash("sha256").update(PNG.sync.read(Buffer.from(bytes)).data).digest("hex")).toBe("0acc4aad6776737970d24b1d57983638c2df9e98bc76b715d608dc4336a85dc9");
});
