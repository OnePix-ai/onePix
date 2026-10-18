import { expect, it } from "vitest";
import { creationResearchAuthorizationSchema } from "../src/index.js";
const grant={schema_version:1,allowed_actions:["browser.open"],connectors:[],network_policy:"public_only",budget:{max_operations:32,max_network_requests:128,max_bytes:16777216,max_time_ms:300000,cost_policy:{kind:"bounded",max_cost_microunits:0}}};
it("accepts explicit unrestricted research dimensions without weakening action or network authority",()=>{
 const unlimited={...grant,budget:{max_operations:null,max_network_requests:null,max_bytes:null,max_time_ms:null,cost_policy:{kind:"unknown_allowed"}}};
 expect(creationResearchAuthorizationSchema.parse(unlimited)).toEqual(unlimited);
 expect(creationResearchAuthorizationSchema.safeParse({...unlimited,network_policy:"private_allowed"}).success).toBe(false);
});
it("keeps a strict independent bounded research choice and never invents absent authorization",()=>{
 expect(creationResearchAuthorizationSchema.parse(grant)).toEqual(grant);
 expect(creationResearchAuthorizationSchema.safeParse(undefined).success).toBe(false);
 for(const bad of [{...grant,allowed_actions:["browser.evaluate"]},{...grant,network_policy:"private_allowed"},{...grant,allowed_actions:["web.search"]},{...grant,connectors:["exa"]},{...grant,allowed_actions:["browser.open","browser.open"]},{...grant,budget:{...grant.budget,max_bytes:0}},{...grant,budget:{...grant.budget,cost_policy:{kind:"free"}}},{...grant,credentials:"secret"}])expect(creationResearchAuthorizationSchema.safeParse(bad).success).toBe(false);
 expect(creationResearchAuthorizationSchema.parse({...grant,allowed_actions:["web.search"],connectors:["exa"],budget:{...grant.budget,cost_policy:{kind:"unknown_allowed"}}}).connectors).toEqual(["exa"]);
});
