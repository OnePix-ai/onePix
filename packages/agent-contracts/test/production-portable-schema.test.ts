import {expect,it} from "vitest";
import {z} from "zod";
import {portableJsonSchemaFromZod} from "../src/portable-json-schema.js";
import {portableJsonSchemaSchema} from "../src/json-schema.js";
it("shares closed local schema definitions without increasing existing JSON limits",()=>{
 const view=z.object({kind:z.literal("image"),angle:z.enum(["front","left","back"]),size:z.number().int().min(1)}).strict(),schema=portableJsonSchemaFromZod(z.object({primary:view,reference:view}).strict(),{reuseDefinitions:true});
 expect(schema.$defs).toBeDefined();expect(JSON.stringify(schema)).toContain('#/$defs/');expect(portableJsonSchemaSchema.safeParse(schema).success).toBe(true);expect(view.safeParse({kind:"image",angle:"wrong",size:1}).success).toBe(false);
});
it.each([
 {$ref:"https://example.test/schema"},{$ref:"file:///private/model.json"},{$ref:"#/$defs/missing"},{$defs:{loop:{$ref:"#/$defs/loop"}},$ref:"#/$defs/loop"},{$defs:{a:{$ref:"#/$defs/b"},b:{$ref:"#/$defs/a"}},$ref:"#/$defs/a"},{$defs:{a:{type:"string"}},properties:{x:{$defs:{hidden:{type:"string"}},type:"string"}}},
])("rejects external, missing, recursive or nested definition authority: %j",schema=>{expect(portableJsonSchemaSchema.safeParse(schema).success).toBe(false);});
