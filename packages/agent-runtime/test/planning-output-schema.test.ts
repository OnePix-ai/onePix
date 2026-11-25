import {expect,it} from "vitest";
import {portableJsonSchemaFromZod,portableJsonSchemaSchema,type PortableJsonSchema} from "@onepix/agent-contracts";
import {standardDraftInputSchema} from "@onepix/application";
import {buildCandidateOutputSchema} from "../src/openai-agents-planning-adapter.js";
import {namespaceExecutionSchema} from "../src/planning-context-budget.js";
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
function expand(schema:PortableJsonSchema):unknown {
 const visit=(node:unknown):unknown=>{
  if(!object(node))return node;
  if(typeof node.$ref==="string"){
   let target:unknown=schema;for(const key of node.$ref.slice(2).split('/'))target=(target as Record<string,unknown>)[key.replaceAll('~1','/').replaceAll('~0','~')];
   const {description}=node;
   if(Object.keys(node).some(key=>key!=="$ref"&&key!=="description"))throw Error("Reference siblings require explicit test coverage");
   const expanded=visit(target);
   if(description===undefined)return expanded;
   if(typeof description!=="string"||!object(expanded)||Object.hasOwn(expanded,"description"))throw Error("Reference description must be a separate annotation");
   return {...expanded,description};
  }
  return Object.fromEntries(Object.entries(node).filter(([key])=>!['$defs','$schema'].includes(key)).map(([key,value])=>[key,
   ['properties','$defs'].includes(key)&&object(value)?Object.fromEntries(Object.entries(value).map(([name,child])=>[name,visit(child)])):
   ['oneOf','anyOf'].includes(key)&&Array.isArray(value)?value.map(visit):
   ['items','additionalProperties'].includes(key)&&object(value)?visit(value):value]));
 };return visit(schema);
}
it("keeps the exact standard candidate contract while rebasing reusable execution definitions to its real output root",()=>{
 const full=portableJsonSchemaFromZod(standardDraftInputSchema),compact=portableJsonSchemaFromZod(standardDraftInputSchema,{reuseDefinitions:true});
 const original=buildCandidateOutputSchema('standard',full).schema as PortableJsonSchema;
 const projected=buildCandidateOutputSchema('standard',compact).schema as PortableJsonSchema;
 expect(()=>portableJsonSchemaSchema.parse(projected)).not.toThrow();expect(expand(projected)).toEqual(expand(original));
 expect(new TextEncoder().encode(JSON.stringify(projected)).byteLength).toBeLessThan(new TextEncoder().encode(JSON.stringify(original)).byteLength-20000);
 expect(()=>portableJsonSchemaSchema.parse(compact)).not.toThrow();
});
it("rebases only schema positions, preserving reference-shaped literal JSON and escaped definition names",()=>{
 const literal={$ref:'#/$defs/a~1b~0c',nested:{$ref:'#'}};
 const raw={type:'object',properties:{refValue:{$ref:'#/$defs/a~1b~0c'},literal:{const:literal,enum:[literal],default:literal,examples:[literal]}},$defs:{'a/b~c':{type:'string'}}};
 const before=structuredClone(raw),result=namespaceExecutionSchema(raw).input;
 expect(result).toMatchObject({properties:{refValue:{$ref:'#/$defs/onepix_execution_a~1b~0c'},literal:{const:literal,enum:[literal],default:literal,examples:[literal]}}});expect(raw).toEqual(before);
});
