import { expect,it } from "vitest";
import { z } from "zod";
import { portableJsonSchemaFromZod } from "../src/portable-json-schema.js";
import { creationDecisionSchema } from "../src/creation.js";
import { portableJsonSchemaSchema } from "../src/json-schema.js";
it("keeps typed recipe parameter maps in the actual creation decision schema",()=>{
 expect(()=>portableJsonSchemaFromZod(creationDecisionSchema)).not.toThrow();
 const schema=portableJsonSchemaFromZod(z.object({parameters:z.record(z.string(),z.string())}).strict());
 expect(schema).toMatchObject({properties:{parameters:{type:"object",additionalProperties:{type:"string"}}}});
 expect(portableJsonSchemaSchema.safeParse({type:"object",additionalProperties:{$ref:"file:///private"}}).success).toBe(false);
});
it("rejects non-string recipe parameters through the runtime creation decision parser",()=>{
 const document={schema_version:2, work_kind: "video",id:"work",revision:0,brief:{title:"Film",objective:"Film",language:"zh-CN",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:30,duration_tolerance_frames:0}},shots:[{id:"shot",intent:"Scene",duration_frames:30,candidates:[],locked:{visual:false,duration:false,caption:false},recipe:{schema_version:1,bundle:{id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)},parameters:{title:"Readable"},policy:"caption-recipe-v1",layout:{id:"caption",description:"Caption",regions:{caption:{x:0,y:0,width:1,height:1}},layers:["caption"]},overrides:{}}}],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]};
 const decision={schema_version:2,type:"revise_document",assistant_message:"Updated",document};
 expect(creationDecisionSchema.safeParse(decision).success).toBe(true);
 const invalid=structuredClone(decision);
 Object.assign(invalid.document.shots[0]!.recipe.parameters,{title:42});
 expect(creationDecisionSchema.safeParse(invalid).success).toBe(false);
});
it("describes native JSON data fields without introducing a recursive tool contract",()=>{
 const schema=portableJsonSchemaFromZod(z.object({value:z.json()}).strict());expect(schema).toMatchObject({type:"object",properties:{value:{}},additionalProperties:false});expect(JSON.stringify(schema)).not.toContain("$ref");
});
it("still rejects actual recursive contracts and caller-provided cyclic definitions",()=>{
 const node:z.ZodType=z.lazy(()=>z.object({children:z.array(node)}));expect(()=>portableJsonSchemaFromZod(node)).toThrow();expect(portableJsonSchemaSchema.safeParse({$defs:{node:{type:"object",properties:{child:{$ref:"#/$defs/node"}}}},$ref:"#/$defs/node"}).success).toBe(false);
});
