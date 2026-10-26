import { expect, it } from "vitest";
import { z } from "zod";
import { AgentCommandRegistry } from "../src/command-registry.js";
import { createPipelineCommandDefinition } from "../src/pipeline-command.js";
const tool = { id: "test.read", version: "1.0.0" };
const definition = { ...tool, approval: "never" as const, description: "Read scoped evidence", idempotency: "safe" as const, sideEffect: "local-read" as const, inputSchema: z.object({ query: z.string().min(3) }).strict(), outputSchema: z.string(), execute: async () => "evidence" };
it("projects only allowed schemas and detaches them from future descriptors and registration", () => {
  const registry = new AgentCommandRegistry([definition]);
  expect(registry.creationDescriptors([])).toEqual([]);
  const projected = registry.creationDescriptors([tool]);
  expect(projected[0]).toMatchObject({ tool, input_schema: { required: ["query"], properties: { query: { type: "string", minLength: 3 } } } });
  try { (projected[0]!.input_schema as { required: string[] }).required.length = 0; } catch { /* frozen */ }
  expect(registry.creationDescriptors([tool])[0]!.input_schema).toMatchObject({ required: ["query"] });
  expect(() => registry.validateInput(tool, { query: "x" })).toThrow();
  expect(registry.snapshot()[0]).not.toHaveProperty("input_schema");
});

it("publishes every typed pipeline kind and its required input while keeping unsafe inputs guarded", () => {
  const command = createPipelineCommandDefinition({ start: async () => { throw Error("Descriptor inspection cannot execute"); } });
  const registry = new AgentCommandRegistry([command]);
  const schema = registry.creationDescriptors([{ id: "pipeline.execute", version: "1.0.0" }])[0]!.input_schema;
  expect(schema).toMatchObject({ oneOf: expect.any(Array) });
  const branches = schema.oneOf as { properties: { kind: { const: string }; input: Record<string, unknown> }; required: string[]; additionalProperties: boolean }[];
  expect(branches.map(branch => branch.properties.kind.const)).toEqual([
    "standard", "asset-based", "digital-human", "image-to-video", "action-transfer", "audio-transcription", "batch",
    "asset-preparation", "short-drama", "series-production",
  ]);
  for (const branch of branches) {
    expect(branch.required).toEqual(expect.arrayContaining(["kind", "input"]));
    expect(branch.additionalProperties).toBe(false);
    expect(Object.keys(branch.properties.input).length).toBeGreaterThan(0);
  }
  const standardInputs = branches[0]!.properties.input.oneOf as Record<string, unknown>[];
  const resolvedInputs = standardInputs.map(input => {
    if (typeof input.$ref !== "string") return input;
    expect(input.$ref).toMatch(/^#\/\$defs\//u);
    return input.$ref.slice(2).split("/").reduce<unknown>((node, segment) =>
      (node as Record<string, unknown>)[segment.replaceAll("~1", "/").replaceAll("~0", "~")], schema);
  });
  expect(resolvedInputs).toEqual(expect.arrayContaining([
    expect.objectContaining({ required: expect.arrayContaining(["text", "template", "visual", "speech", "mode"]) }),
  ]));
  let reads = 0;
  const unsafe = Object.defineProperty({}, "kind", { enumerable: true, get() { reads++; return "standard"; } });
  expect(() => registry.validateInput({ id: "pipeline.execute", version: "1.0.0" }, unsafe)).toThrow();
  expect(reads).toBe(0);
  expect(() => registry.validateInput({ id: "pipeline.execute", version: "1.0.0" }, { kind: "video" })).toThrow();
});

const schemaBytes=(schema:unknown)=>new TextEncoder().encode(JSON.stringify(schema)).byteLength;
function descriptorPressureFixture(){
 const commands=Array.from({length:24},(_,index)=>({...definition,id:`test.small${String(index).padStart(2,"0")}`,inputJsonSchema:{type:"object",description:"Exact bounded input ".repeat(65),properties:{query:{type:"string"}},required:["query"],additionalProperties:false}}));
 const bootstrap={...definition,id:"creation.tools.describe",inputJsonSchema:{type:"object",description:"Bootstrap exact selector ".repeat(60),properties:{tool:{type:"object"}},required:["tool"],additionalProperties:false}};
 return [...commands,bootstrap];
}
it("bounds cumulative small schemas after reserving a last-registered describe contract independently of registration order",()=>{
 const definitions=descriptorPressureFixture(),allowed=definitions.map(({id,version})=>({id,version})),registry=new AgentCommandRegistry(definitions);
 const full=registry.creationDescriptors(allowed),projected=registry.creationDescriptors(allowed,{defer_large_schemas:true});
 expect(full.every(row=>schemaBytes(row.input_schema)<2048)).toBe(true);expect(full.reduce((sum,row)=>sum+schemaBytes(row.input_schema),0)).toBeGreaterThan(32768);
 expect(projected.some(row=>row.schema_state==="deferred")).toBe(true);
 expect(projected.filter(row=>row.schema_state!=="deferred").reduce((sum,row)=>sum+schemaBytes(row.input_schema),0)).toBeLessThanOrEqual(16*1024);
 expect(projected.at(-1)).toEqual(full.at(-1));
 expect(projected.map(({input_schema:_schema,schema_state:_state,...metadata})=>metadata)).toEqual(full.map(({input_schema:_schema,...metadata})=>metadata));
 const reordered=new AgentCommandRegistry([...definitions].reverse()).creationDescriptors([...allowed].reverse(),{defer_large_schemas:true});
 const byId=(rows:typeof projected)=>Object.fromEntries(rows.map(row=>[row.tool.id,row]));expect(byId(reordered)).toEqual(byId(projected));
 expect(registry.creationDescriptors(allowed)).toEqual(full);expect(registry.validateInput(allowed[0]!,{query:"valid"})).toEqual({query:"valid"});
 expect(()=>registry.validateInput(allowed[0]!,{wrong:true})).toThrow();
});
it("allows bootstrap-only projection without poisoning full schemas or expanding the exact allowed references",()=>{
 const definitions=descriptorPressureFixture(),registry=new AgentCommandRegistry(definitions),allowed=definitions.map(({id,version})=>({id,version}));
 const full=registry.creationDescriptors(allowed),bootstrap=registry.creationDescriptors(allowed,{defer_large_schemas:true,inline_schema_budget_bytes:0});
 expect(bootstrap.filter(row=>row.schema_state!=="deferred")).toEqual([full.at(-1)]);expect(registry.creationDescriptors(allowed)).toEqual(full);
 const subset=registry.creationDescriptors([allowed[0]!,allowed.at(-1)!],{defer_large_schemas:true,inline_schema_budget_bytes:0});
 expect(subset.map(row=>row.tool)).toEqual([allowed[0],allowed.at(-1)]);
 expect(registry.creationDescriptors([{...allowed[0]!,version:"2.0.0"},allowed.at(-1)!],{defer_large_schemas:true,inline_schema_budget_bytes:0}).map(row=>row.tool)).toEqual([allowed.at(-1)]);
});
it("retains complete contracts without an allowed registered describe bootstrap and rejects invalid progressive budgets",()=>{
 const definitions=descriptorPressureFixture(),registry=new AgentCommandRegistry(definitions),allowed=definitions.slice(0,-1).map(({id,version})=>({id,version}));
 const full=registry.creationDescriptors(allowed);
 expect(registry.creationDescriptors(allowed,{defer_large_schemas:true,inline_schema_budget_bytes:0})).toEqual(full);
 expect(registry.creationDescriptors([...allowed,{id:"creation.tools.describe",version:"2.0.0"}],{defer_large_schemas:true,inline_schema_budget_bytes:0})).toEqual(full);
 for(const inline_schema_budget_bytes of [-1,NaN,Infinity,1.5,16385])expect(()=>registry.creationDescriptors([...allowed,{id:"creation.tools.describe",version:"1.0.0"}],{defer_large_schemas:true,inline_schema_budget_bytes})).toThrow();
});
