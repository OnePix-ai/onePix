import { expect, it } from "vitest";
import * as contracts from "../src/index.js";
const policy = () => ({schema_version:1, resource_mutations:[{id:"resources.knowledge.mutate",version:"1.0.0"}],max_tool_calls:8,max_time_ms:300000});
it("grants only the typed native caption restore alongside existing source mutations",()=>{
 expect(contracts.defaultCreationLocalToolPolicy.source_mutations).toContainEqual({id:"creation.caption.restore",version:"1.0.0"});
 expect(contracts.creationLocalToolPolicySchema.safeParse({...policy(),source_mutations:[{id:"creation.caption.restore",version:"1.0.0"}]}).success).toBe(true);
 expect(contracts.creationLocalToolPolicySchema.safeParse({...policy(),source_mutations:[{id:"creation.caption.restore",version:"2.0.0"}]}).success).toBe(false);
});
it("parses an explicit narrow creator resource policy without inventing an absent grant", () => {
 expect(contracts.creationLocalToolPolicySchema?.safeParse(policy()).success).toBe(true);
 expect(contracts.creationLocalToolPolicySchema.safeParse(undefined).success).toBe(false);
 expect(contracts.defaultCreationLocalToolPolicy.resource_mutations.map(ref=>ref.id)).toEqual(["resources.style.mutate","resources.knowledge.mutate","resources.skill.mutate","resources.skill.trial","resources.skill.prove","resources.author"]);
});
it("rejects unsafe commands, duplicate refs, unsupported versions and unbounded grants", () => {
 for(const value of [
  {...policy(),resource_mutations:[{id:"files.write",version:"1.0.0"}]},
  {...policy(),resource_mutations:[{id:"resources.knowledge.mutate",version:"2.0.0"}]},
  {...policy(),resource_mutations:[...policy().resource_mutations,...policy().resource_mutations]},
  {...policy(),max_tool_calls:0},{...policy(),max_tool_calls:65},
  {...policy(),max_time_ms:0},{...policy(),max_time_ms:600001},
  {...policy(),max_cost_microunits:1},
 ]) expect(contracts.creationLocalToolPolicySchema.safeParse(value).success).toBe(false);
 expect(contracts.creationLocalToolPolicySchema.parse({...policy(),resource_mutations:[]})).toMatchObject({resource_mutations:[]});
});
it("rejects accessors without invoking them and detaches parsed grants", () => {
 let reads=0;const unsafe={...policy()};Object.defineProperty(unsafe,"max_tool_calls",{get(){reads++;return 64;},enumerable:true});
 expect(contracts.creationLocalToolPolicySchema.safeParse(unsafe).success).toBe(false);expect(reads).toBe(0);
 const source=policy(),parsed=contracts.creationLocalToolPolicySchema.parse(source);source.resource_mutations.length=0;
 expect(parsed.resource_mutations).toHaveLength(1);
});

it("grants only the finite quality repair command without filling absent historical policy",()=>{
 expect(contracts.defaultCreationLocalToolPolicy.quality_mutations).toEqual([{id:"creation.quality.repair",version:"1.0.0"}]);
 expect(contracts.creationLocalToolPolicySchema.parse(policy())).not.toHaveProperty("quality_mutations");
 expect(contracts.creationLocalToolPolicySchema.safeParse({...policy(),quality_mutations:[{id:"creation.quality.repair",version:"1.0.0"}]}).success).toBe(true);
 expect(contracts.creationLocalToolPolicySchema.safeParse({...policy(),quality_mutations:[{id:"creation.anything",version:"1.0.0"}]}).success).toBe(false);
});

it("keeps new host conversations unrestricted cumulatively with bounded dispatches and explicit finite authorities",()=>{
 expect(contracts.creationLocalToolPolicySchema.parse({...contracts.defaultCreationLocalToolPolicy,max_time_ms:1_830_000}).max_time_ms).toBe(1_830_000);
 expect(contracts.defaultCreationLocalToolPolicy).toMatchObject({schema_version:2,max_model_calls:null,max_tool_calls:null,max_time_ms:1_830_000,active_time:{schema_version:1,max_active_ms:null,max_dispatch_ms:1_830_000}});
 expect(contracts.creationLocalToolPolicySchema.parse({...contracts.defaultCreationLocalToolPolicy,max_time_ms:300_000}).max_time_ms).toBe(300_000);
 expect(contracts.creationLocalToolPolicySchema.parse(policy())).toEqual(policy());
 for(const changed of [{max_model_calls:129},{max_tool_calls:129},{max_time_ms:1_830_001},{active_time:{schema_version:1,max_active_ms:1830001,max_dispatch_ms:300000}},{active_time:{schema_version:1,max_active_ms:1800000,max_dispatch_ms:1830001}},{active_time:{schema_version:1,max_active_ms:300000,max_dispatch_ms:1830000}}])expect(contracts.creationLocalToolPolicySchema.safeParse({...contracts.defaultCreationLocalToolPolicy,...changed}).success).toBe(false);
 expect(contracts.creationLocalToolPolicySchema.parse({...contracts.defaultCreationLocalToolPolicy,active_time:{schema_version:1,max_active_ms:300000,max_dispatch_ms:300000}})).toMatchObject({active_time:{max_active_ms:300000,max_dispatch_ms:300000}});
});

it("parses the full explicit host resource and asset maintenance grants within bounded preflight",()=>{
 const parsed=contracts.creationLocalToolPolicySchema.parse(contracts.defaultCreationLocalToolPolicy);
 expect(parsed.resource_mutations.some(ref=>ref.id==="resources.author")).toBe(true);
 expect(parsed.asset_mutations?.map(ref=>ref.id)).toEqual(expect.arrayContaining(["assets.copy","assets.edit","assets.restore"]));
 const retired={id:"assets.rebind",version:"1.0.0"};
 expect(parsed.asset_mutations).not.toContainEqual(retired);
 const retained={...parsed,asset_mutations:[...(parsed.asset_mutations??[]),retired]};
 expect(contracts.creationLocalToolPolicySchema.parse(retained)).toEqual(retained);
 expect(contracts.creationLocalToolPolicySchema.safeParse({...parsed,asset_mutations:[...(parsed.asset_mutations??[]),{id:"assets.unrestricted",version:"1.0.0"}]}).success).toBe(false);
});
