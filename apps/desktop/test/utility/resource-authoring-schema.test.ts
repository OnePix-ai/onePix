import {expect,it} from "vitest";
import {z} from "zod";
import {AgentCommandRegistry,type AgentCommandExecutionContext} from "@onepix/agent-execution";
import {createCreationContextCommandDefinitions} from "../../../../packages/agent-execution/src/creation-context-commands.js";
import {resourceAuthorInputSchema,resourceAuthorInputJsonSchema} from "../../../../packages/node-engine/src/internal/utility/resources/resource-authoring.js";
const tool={id:"resources.author",version:"1.0.0"};
function setup(){
 let registry:AgentCommandRegistry;
 const commands=createCreationContextCommandDefinitions({task_session_id:`task_session_${"a".repeat(26)}`,journal:{} as never,registry:()=>registry,verify:async()=>{}});
 registry=new AgentCommandRegistry([{...tool,description:"Save resources",approval:"conditional",idempotency:"keyed",sideEffect:"local-write",inputSchema:resourceAuthorInputSchema,inputJsonSchema:resourceAuthorInputJsonSchema,outputSchema:z.unknown(),execute:async()=>{throw Error("No write during schema discovery");},reconcile:async()=>{throw Error("No write during schema discovery");}},{id:"resources.read",version:"1.0.0",description:"Read an exact resource",approval:"never",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({ref:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("No resource read during schema discovery");}},...commands]);
 const context={signal:new AbortController().signal,task:{allowed_commands:[tool,{id:"resources.read",version:"1.0.0"},...commands.map(({id,version})=>({id,version}))]}} as AgentCommandExecutionContext;
 return {registry,context,describe:commands[0]!};
}
it("exposes only the supported reusable resource kinds for authoring", () => {
 const jsonSchema = z.object({ oneOf: z.array(z.object({ properties: z.object({ kind: z.object({ const: z.string() }) }) })) });
 const kinds = jsonSchema.parse(resourceAuthorInputJsonSchema).oneOf.map(branch => branch.properties.kind.const);
 expect(kinds).toEqual(["knowledge", "skill", "style"]);
});
it.each(["knowledge","skill","style"])("loads only the exact %s authoring contract while retaining original dispatch validation",async kind=>{
 const {registry,context,describe}=setup(),full=registry.creationDescriptors([tool])[0]!;
 const result=await describe.execute({tool,resource_kind:kind},context) as {descriptor:{resource_kind:string;input_schema:{oneOf:{properties:{kind:{const:string}}}[]}}};
 expect(result.descriptor.resource_kind).toBe(kind);
 expect(result.descriptor.input_schema.oneOf.map(branch=>branch.properties.kind.const)).toEqual([kind]);
 const resolveRefs=(node:unknown):void=>{if(Array.isArray(node)){node.forEach(resolveRefs);return;}if(!node||typeof node!=="object")return;const row=node as Record<string,unknown>;if(typeof row.$ref==="string"&&row.$ref.startsWith("#/")){const value=row.$ref.slice(2).split("/").map(part=>part.replaceAll("~1","/").replaceAll("~0","~")).reduce<unknown>((value,key)=>value&&typeof value==="object"?(value as Record<string,unknown>)[key]:undefined,result.descriptor.input_schema);expect(value).toBeDefined();}Object.values(row).forEach(resolveRefs);};
 resolveRefs(result.descriptor.input_schema);
 expect(JSON.stringify(result).length).toBeLessThan(JSON.stringify(full).length);
 expect(registry.creationDescriptors([tool])[0]).toEqual(full);
 expect(()=>registry.validateInput(tool,{schema_version:1,kind,fields:{name:"Fixture"}})).toThrow();
});
it("keeps the combined knowledge and skill contracts smaller than the full authoring union",async()=>{
 const {registry,context,describe}=setup();let bytes=0;
 for(const kind of ["knowledge","skill"]){const result=await describe.execute({tool,resource_kind:kind},context) as {descriptor:{input_schema:unknown}};bytes+=JSON.stringify(result.descriptor.input_schema).length;}
 expect(bytes).toBeLessThan(JSON.stringify(registry.creationDescriptors([tool])[0]!.input_schema).length*.75);
});
it("requires an authoring kind and refuses selectors for unrelated commands",async()=>{
 const {describe,context}=setup();
 await expect(describe.execute({tool},context)).rejects.toThrow("resource_kind_required");
 await expect(describe.execute({tool:{id:"creation.history.read",version:"1.0.0"},resource_kind:"skill"},context)).rejects.toThrow("resource_kind_not_applicable");
});
it("accepts a redundant kind hint for an allowed resource read without changing its exact contract or authority",async()=>{
 const {describe,context,registry}=setup(),read={id:"resources.read",version:"1.0.0"};
 const result=await describe.execute({tool:read,resource_kind:"skill"},context) as any;
 expect(result.descriptor).toEqual(registry.creationDescriptors([read])[0]);
 expect(result.descriptor.resource_kind).toBeUndefined();
 await expect(describe.execute({tool:read,resource_kind:"skill"},{...context,task:{...context.task,allowed_commands:[tool]}})).rejects.toThrow("command_schema_not_allowed");
});
it("describes the real required skill manifest fields rather than an opaque transformed value",async()=>{
 const {context,describe}=setup(),result=await describe.execute({tool,resource_kind:"skill"},context) as any,schema=result.descriptor.input_schema;
 const resolve=(value:any):any=>value?.$ref?resolve(value.$ref.slice(2).split("/").reduce((at:any,key:string)=>at?.[key],schema)):value;
 const manifest=resolve(schema.oneOf[0].properties.manifest);
 expect(manifest.type).toBe("object");expect(manifest.required).toEqual(expect.arrayContaining(["schema_version","id","version","description","capabilities","dependencies","permissions","execution"]));
 expect(resolve(manifest.properties.schema_version).const).toBe(2);
 expect(resolve(manifest.properties.execution).required).toEqual(expect.arrayContaining(["worker_role","max_turns","max_retries","completion_artifact_kinds"]));
 expect(resolve(schema.oneOf[0].properties.markdown).description).toContain("name:");
 expect(resolve(schema.oneOf[0].properties.markdown).description).toContain("description:");
 const dependencies=resolve(schema.oneOf[0].properties.resource_dependencies);
 expect(resolve(resolve(dependencies.items).properties.kind).const).toBe("skill");
});
